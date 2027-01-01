#!/usr/bin/env python3
"""WP1—WP4 合并为当期 lens 文件并更新索引（B 侧）。"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    ROOT, load_config, config_hash, utc_now, write_json_atomic,
)
from compute_metrics import compute_article_metrics, compute_period_metrics  # noqa: E402


def build_static_qa(news: dict, articles: list[dict], date: str) -> dict:
    """无网关时的静态预生成问答（6 组，基于真实原文摘录与指标，非实时模型回答）。"""
    by_id = {a["id"]: a for a in articles}
    items = []
    for it in news["news"][:6]:
        a = by_id.get(it["id"])
        if not a:
            continue
        q1 = a["source_quotes"][0] if a["source_quotes"] else None
        cites = [{"type": "quote", "ref": q1["qid"]}] if q1 else []
        items.append({
            "news_id": it["id"],
            "q": "这条摘要的依据是什么？",
            "a": (f"本条当前提供的是原文短摘录基线，依据来自 {a['article_meta']['site']} 原文关键句："
                  f"{q1['text'] if q1 else '未抽到可用原文'}。") if q1 else
                 "材料不足以判断：本条原文未能合规抽取，请点击原文链接核对。",
            "citations": cites,
        })
        nums = [f["value"] for f in a["key_facts"] if f["type"] == "number"][:3]
        items.append({
            "news_id": it["id"],
            "q": "原文里有哪些关键数字？",
            "a": ("已抽取的关键数字包括：" + "、".join(nums) + "。") if nums
                 else "材料不足以判断：原文摘录中未识别到明确数字。",
            "citations": [{"type": "quote", "ref": f["qid"]} for f in a["key_facts"]
                          if f["type"] == "number"][:3],
        })
        if len(items) >= 8:
            break
    return {
        "schema_version": "3.0",
        "date": date,
        "generated_at": utc_now(),
        "notice": "静态预生成问答，非实时 AI 对话；网关未配置时用于降级展示。",
        "items": items[:8],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--articles", required=True)
    ap.add_argument("--comments", required=True)
    ap.add_argument("--summaries", required=True)
    ap.add_argument("--opinions", required=True)
    ap.add_argument("--news", default="data/news.json")
    ap.add_argument("--out", required=True)
    ap.add_argument("--update-news", action="store_true", help="仅把 S3 摘要与留痕注入 news.json")
    args = ap.parse_args()

    cfg = load_config()
    news = json.load(open(os.path.join(ROOT, args.news), encoding="utf-8"))
    date = news.get("date_beijing", "")
    art_src = json.load(open(args.articles, encoding="utf-8"))
    com_src = json.load(open(args.comments, encoding="utf-8"))
    sum_src = json.load(open(args.summaries, encoding="utf-8"))
    opi_src = json.load(open(args.opinions, encoding="utf-8"))

    by_id_news = {it["id"]: it for it in news["news"]}
    articles = []
    for a in art_src["articles"]:
        if a.get("fetch_status") != "ok":
            continue
        nid = a["id"]
        if nid not in by_id_news:
            continue
        com = com_src["comments_by_id"].get(nid, {"comments": [], "comment_stats": {
            "total": 0, "used": 0, "platforms": [], "status": "none"}})
        summ = sum_src["summaries_by_id"].get(nid, {})
        opi = opi_src["opinions_by_id"].get(nid)
        rec = {
            "id": nid,
            "source_quotes": a["source_quotes"],
            "key_facts": a["key_facts"],
            "article_meta": a["article_meta"],
            "comments": com["comments"],
            "comment_stats": com["comment_stats"],
            "claims": summ.get("claims", []),
            "summary_mode": summ.get("summary_mode", "S0"),
            "summary_v2": summ.get("summary_v2", ""),
            "summary_meta": summ.get("summary_meta", {}),
            "summary_metrics": {},
            "opinion_summary": opi,
            "conflict_flags": [],
        }
        articles.append(rec)

    metrics = compute_period_metrics(articles, cfg)
    for a in articles:
        m = compute_article_metrics(a, cfg)
        a["summary_metrics"] = {
            "polarity_gap": m["polarity_gap"],
            "key_fact_coverage": m["key_fact_coverage"],
            "unsupported_rate": m["unsupported_rate"],
            "opinion_gap": m["opinion_gap"],
            "stance_support_rate": m["stance_support_rate"],
        }
        a["conflict_flags"] = m["conflict_flags"]

    lens = {
        "schema_version": "3.0",
        "date": date,
        "generated_at": utc_now(),
        "config_hash": config_hash(cfg),
        "metrics": metrics,
        "articles": articles,
    }
    write_json_atomic(args.out, lens)

    # 索引
    idx_path = os.path.join(ROOT, "data", "lens", "index.json")
    idx = json.load(open(idx_path, encoding="utf-8")) if os.path.exists(idx_path) else {"schema_version": "3.0", "periods": []}
    periods = [p for p in idx.get("periods", []) if p.get("date") != date]
    periods.append({"date": date, "articles": len(articles), "with_lens": len(articles),
                    "generated_at": lens["generated_at"]})
    periods.sort(key=lambda p: p["date"], reverse=True)
    idx["schema_version"] = "3.0"
    idx["generated_at"] = lens["generated_at"]
    idx["periods"] = periods
    write_json_atomic(idx_path, idx)

    # 归档索引 has_lens
    arch_path = os.path.join(ROOT, "data", "archive", "index.json")
    if os.path.exists(arch_path):
        arch = json.load(open(arch_path, encoding="utf-8"))
        for entry in arch.get("dates", []):
            if entry.get("date") == date:
                entry["has_lens"] = True
        write_json_atomic(arch_path, arch)

    # 静态问答兜底
    qa_path = os.path.join(ROOT, "data", "lens", "qa", f"{date}.json")
    qa = build_static_qa(news, articles, date)
    write_json_atomic(qa_path, qa)

    # 仅把 S3 摘要注入 news.json（S0 英文抽取基线不覆盖中文卡片摘要）
    if args.update_news:
        by_id_lens = {a["id"]: a for a in articles}
        injected = 0
        for it in news["news"]:
            a = by_id_lens.get(it["id"])
            if a and a["summary_meta"].get("mode_effective") == "S3":
                it["summary_v2"] = a["summary_v2"]
                it["summary_meta"] = a["summary_meta"]
                injected += 1
            else:
                # 本轮降档或缺失的条目必须清除上一轮残留，避免 news.json 与 lens 口径分叉
                it.pop("summary_v2", None)
                it.pop("summary_meta", None)
        if injected:
            write_json_atomic(os.path.join(ROOT, args.news), news)
            # 同步当期归档，保持 check_contract 的同日一致性（与 update_news.py 行为一致）
            arch_today = os.path.join(ROOT, "data", "archive", f"{date}.json")
            if os.path.exists(arch_today):
                write_json_atomic(arch_today, news)
        print(f"news.json 注入 S3 摘要 {injected} 条")

    print(f"完成：{date} lens {len(articles)} 条，静态问答 {len(qa['items'])} 组 -> {args.out}")
    print("冲突标签分布：", {f: sum(1 for a in articles if f in a["conflict_flags"])
                         for f in "PMUOX"})


if __name__ == "__main__":
    main()
