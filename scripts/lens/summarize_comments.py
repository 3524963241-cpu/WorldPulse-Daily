#!/usr/bin/env python3
"""WP3 读者评论 AI 摘要（B 侧）：情感分布、立场归纳、代表评论与支撑校验。"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    load_config, config_hash, polarity_score, utc_now, write_json_atomic,
)
from llm import call_llm, load_prompt  # noqa: E402
from summarize_news import parse_json_object  # noqa: E402


def sentiment_distribution(comments: list[dict]) -> dict:
    pos = neg = neu = 0
    scores = []
    for c in comments:
        s = polarity_score(c.get("text", ""))
        scores.append(s)
        if s > 0.15:
            pos += 1
        elif s < -0.15:
            neg += 1
        else:
            neu += 1
    n = max(len(comments), 1)
    return {
        "pos": round(pos / n, 3),
        "neg": round(neg / n, 3),
        "neu": round(neu / n, 3),
        "score": round(sum(scores) / n, 3),
    }


def support_ok(support_cids: list[str], by_cid: dict) -> bool:
    if len(support_cids) >= 2 and all(c in by_cid for c in support_cids):
        return True
    if len(support_cids) == 1 and support_cids[0] in by_cid and int(by_cid[support_cids[0]].get("likes") or 0) >= 10:
        return True
    return False


def build_rule_opinion(comments: list[dict], cfg: dict, stats: dict) -> dict:
    by_cid = {c["cid"]: c for c in comments}
    sent = sentiment_distribution(comments)
    buckets = {"positive": [], "negative": [], "neutral": []}
    for c in comments:
        s = polarity_score(c.get("text", ""))
        key = "positive" if s > 0.15 else ("negative" if s < -0.15 else "neutral")
        buckets[key].append(c)
    order = sorted(buckets.items(), key=lambda kv: -len(kv[1]))
    labels = {"positive": "偏正面评价", "negative": "偏负面或担忧", "neutral": "中性事实讨论"}
    stances = []
    for key, group in order:
        if len(stances) >= 2:
            break
        group_sorted = sorted(group, key=lambda c: -int(c.get("likes") or 0))
        cids = [c["cid"] for c in group_sorted[:3]]
        if support_ok(cids, by_cid):
            stances.append({"label": labels[key], "support_cids": cids, "support_count": len(cids)})
    # 代表评论：高赞 1 条 + 不同立场/信息量各 1 条
    reps = []
    for c in sorted(comments, key=lambda c: (-int(c.get("likes") or 0), -len(c.get("text", "")))):
        if c["cid"] not in reps:
            reps.append(c["cid"])
        if len(reps) >= 3:
            break
    top = labels[order[0][0]] if order else "中性讨论"
    second = labels[order[1][0]] if len(order) > 1 and stances else ""
    text = f"基于 {stats['total']} 条公开评论，读者态度以{top}为主" + (
        f"，同时存在{second}的声音；分歧主要围绕事实影响与后续风险。" if second else "，评论多围绕事实本身展开。"
    )
    return {
        "text": text,
        "stances": stances,
        "representative_cids": reps,
        "sentiment": sent,
        "volume": {"total": stats["total"], "used": stats["used"], "platforms": stats["platforms"]},
        "coverage_note": "评论非全量，可能受平台与时间影响；基于 "
                         f"{stats['total']} 条公开评论。规则归纳，非模型生成。",
        "validation": {"supported_ratio": 1.0, "passed": True},
        "aigc": {"model": "local-rule", "prompt_version": cfg["summary"]["opinion_prompt_version"],
                 "generated_at": utc_now(), "generation_mode": "rule"},
    }


def build_llm_opinion(comments: list[dict], cfg: dict, stats: dict) -> tuple[dict, str]:
    by_cid = {c["cid"]: c for c in comments}
    ctx = "\n".join(f"[{c['cid']}] likes={c.get('likes', 0)} {c['text']}" for c in comments[:40])
    sys_prompt = load_prompt("opinion_summary.v1.md")
    user_prompt = f"请按规则归纳 2—3 条立场并输出严格 JSON：\n{ctx}"
    messages = [{"role": "system", "content": sys_prompt},
                {"role": "user", "content": user_prompt}]
    last_err = ""
    for attempt in range(cfg["summary"]["retry"] + 1):
        t0 = time.time()
        content, model, err = call_llm(messages, cfg, max_tokens=400)
        if not content:
            last_err = err or "empty_response"
            continue
        obj = parse_json_object(content)
        if not obj:
            last_err = "json_parse_failed"
            continue
        stances = obj.get("stances") or []
        valid = []
        for s in stances:
            cids = s.get("support_cids") or []
            if support_ok(cids, by_cid):
                valid.append({
                    "label": str(s.get("label", ""))[:60],
                    "support_cids": cids,
                    "support_count": len(cids),
                })
        if not valid:
            last_err = "stances_unsupported"
            continue
        reps = [c for c in (obj.get("representative_cids") or []) if c in by_cid][:3]
        text = (obj.get("text") or "").strip()
        if not (40 <= len(text) <= 160) or not reps:
            last_err = "text_or_reps_invalid"
            continue
        return {
            "text": text,
            "stances": valid,
            "representative_cids": reps,
            "sentiment": sentiment_distribution(comments),
            "volume": {"total": stats["total"], "used": stats["used"], "platforms": stats["platforms"]},
            "coverage_note": "评论非全量，可能受平台与时间影响；基于 "
                             f"{stats['total']} 条公开评论。AI 摘要，不代表本台立场。",
            "validation": {"supported_ratio": 1.0, "passed": True, "latency_ms": int((time.time() - t0) * 1000)},
            "aigc": {"model": model, "prompt_version": cfg["summary"]["opinion_prompt_version"],
                     "generated_at": utc_now(), "generation_mode": "llm"},
        }, ""
    return build_rule_opinion(comments, cfg, stats), last_err


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--comments", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--provider", choices=["auto", "none"], default="auto")
    args = ap.parse_args()

    cfg = load_config()
    if args.provider == "none":
        for k in ("ZHIPU_API_KEY", "DEEPSEEK_API_KEY", "DASHSCOPE_API_KEY"):
            os.environ.pop(k, None)
    src = json.load(open(args.comments, encoding="utf-8"))
    opinions = {}
    counts = {"llm": 0, "rule": 0, "insufficient": 0, "none": 0}
    for nid, rec in src["comments_by_id"].items():
        stats = rec["comment_stats"]
        comments = rec["comments"]
        status = stats["status"]
        if status != "ok":
            opinions[nid] = None
            counts[status] = counts.get(status, 0) + 1
            print(f"{nid} status={status} comments={len(comments)} -> opinion_summary=null", flush=True)
            continue
        has_key = any(os.environ.get(s["env"]) for s in cfg["ai_chat"]["model_chain"])
        if has_key:
            res, err = build_llm_opinion(comments, cfg, stats)
            mode = res["aigc"]["generation_mode"]
        else:
            res, err = build_rule_opinion(comments, cfg, stats), "no_model_key"
            mode = "rule"
        opinions[nid] = res
        counts[mode] = counts.get(mode, 0) + 1
        print(f"{nid} comments={len(comments)} stance={len(res['stances'])} mode={mode} {err[:60]}", flush=True)

    out = {
        "schema_version": "3.0",
        "date": src.get("date", ""),
        "generated_at": utc_now(),
        "config_hash": config_hash(cfg),
        "opinions_by_id": opinions,
        "stats": counts,
    }
    write_json_atomic(args.out, out)
    print(f"完成：{counts} -> {args.out}")


if __name__ == "__main__":
    main()
