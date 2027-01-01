#!/usr/bin/env python3
"""WP2 新闻 S0—S3 摘要生成、校验、重试、降档与留痕（B 侧）。

无模型 Key 时只产出 S0 抽取式基线（英文原文短句拼装，非 AI 生成，不冒充 S3）；
配置 ZHIPU_API_KEY / DEEPSEEK_API_KEY / DASHSCOPE_API_KEY 后默认走 S3 证据绑定。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    load_config, config_hash, utc_now, write_json_atomic, numbers_in, clean_text,
)
from llm import call_llm, load_prompt  # noqa: E402

CITE_RE = re.compile(r"\[q(\d+)\]")
NUM_RE = re.compile(r"\d+(?:\.\d+)?%?")


def build_s0(article: dict, cfg: dict, retries: int = 0, downgraded: bool = False,
             error: str = "") -> dict:
    quotes = article.get("source_quotes", [])
    picked = sorted(quotes, key=lambda q: -len(numbers_in(q["text"])))[:3]
    picked = sorted(picked, key=lambda q: int(q["qid"][1:]) if q["qid"].startswith("q") else 99)
    text = " ".join(q["text"] for q in picked)
    input_chars = sum(len(q["text"]) for q in quotes)
    return {
        "claims": [],
        "summary_mode": "S0",
        "summary_v2": text,
        "summary_meta": {
            "mode": "S3",
            "mode_effective": "S0",
            "model": "local-extractive",
            "prompt_version": cfg["summary"]["prompt_version"],
            "temperature": cfg["summary"]["temperature"],
            "max_tokens": cfg["summary"]["max_tokens"],
            "generated_at": utc_now(),
            "input_chars": input_chars,
            "output_tokens": len(text.split()),
            "validation": {
                "passed": False,
                "retries": retries,
                "downgraded": downgraded,
                "reason": error or "no_model_key_or_validation_failed",
            },
            "review_status": "auto",
            "config_hash": config_hash(cfg),
        },
    }


def parse_json_object(text: str) -> dict | None:
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", (text or "").strip(), flags=re.I)
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        obj = json.loads(text[start:end + 1])
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


def numeric_supported(claim_text: str, quote_texts: list[str]) -> tuple[bool, str]:
    """摘要中的数字必须在被引句中找到（百分比数字严格匹配，跨语言单位换算不硬判）。"""
    joined = " ".join(quote_texts)
    for num in NUM_RE.findall(claim_text or ""):
        core = num.rstrip("%")
        if "." in core and core.endswith(".0"):
            core = core[:-2]
        if core not in joined:
            return False, f"数字 {num} 未在被引句中出现"
    return True, ""


def validate_s3(obj: dict, quotes_by_qid: dict) -> tuple[bool, str, str]:
    claims = obj.get("claims") if isinstance(obj, dict) else None
    if not isinstance(claims, list) or not claims:
        return False, "", "claims 为空或非数组"
    parts = []
    for c in claims:
        if not isinstance(c, dict) or not clean_text(c.get("text", "")):
            return False, "", "claim.text 为空"
        qids = c.get("qids") or []
        if not isinstance(qids, list) or not qids:
            return False, "", "claim 缺少 qids"
        for qid in qids:
            if qid not in quotes_by_qid:
                return False, "", f"qid 不存在：{qid}"
        ok, reason = numeric_supported(c["text"], [quotes_by_qid[q]["text"] for q in qids])
        if not ok:
            return False, "", reason
        suffix = "".join(f"[{q}]" for q in qids)
        parts.append(c["text"].rstrip("。；; ") + suffix + "。")
    text = "".join(parts)
    cited = [f"q{n}" for n in CITE_RE.findall(text)]
    if not cited or any(q not in quotes_by_qid for q in cited):
        return False, "", "summary_v2 引用角标无效"
    if not (80 <= len(text) <= 160):
        return False, "", f"summary_v2 长度 {len(text)} 不在 80—160 字范围"
    return True, text, ""


def build_s3_messages(article: dict, cfg: dict, title: str = "") -> list[dict]:
    """构造 S3 输入；build_s3 与三次稳定性采样共用，保证同输入口径。"""
    quotes = article.get("source_quotes", [])
    ctx = "\n".join(f"[{q['qid']}] {q['text']}" for q in quotes)
    sys_prompt = load_prompt("news_summary.v1.md")
    user_prompt = (
        f"请按 S3 证据绑定模式输出严格 JSON。\n"
        f"新闻标题：{title}\n"
        f"原文关键句：\n{ctx}\n"
        f"只使用上述关键句，不得引用 [q#] 之外的信息。"
    )
    return [
        {"role": "system", "content": sys_prompt},
        {"role": "user", "content": user_prompt},
    ]


def build_s3(article: dict, cfg: dict, title: str = "") -> tuple[dict, str]:
    quotes = article.get("source_quotes", [])
    quotes_by_qid = {q["qid"]: q for q in quotes}
    messages = build_s3_messages(article, cfg, title)
    sys_prompt, user_prompt = messages[0]["content"], messages[1]["content"]
    last_err = ""
    for attempt in range(cfg["summary"]["retry"] + 1):
        t0 = time.time()
        content, model, err = call_llm(messages, cfg, max_tokens=cfg["summary"]["max_tokens"])
        if not content:
            last_err = err or "empty_response"
            continue
        obj = parse_json_object(content)
        ok, text, reason = validate_s3(obj or {}, quotes_by_qid)
        if ok:
            meta = {
                "mode": "S3",
                "mode_effective": "S3",
                "model": model,
                "prompt_version": cfg["summary"]["prompt_version"],
                "temperature": cfg["summary"]["temperature"],
                "max_tokens": cfg["summary"]["max_tokens"],
                "generated_at": utc_now(),
                "input_chars": len(sys_prompt) + len(user_prompt),
                "output_tokens": len(content.split()),
                "validation": {"passed": True, "retries": attempt, "latency_ms": int((time.time() - t0) * 1000)},
                "review_status": "auto",
                "config_hash": config_hash(cfg),
            }
            return {"claims": obj["claims"], "summary_mode": "S3", "summary_v2": text, "summary_meta": meta}, ""
        last_err = reason
    return build_s0(article, cfg, retries=cfg["summary"]["retry"], downgraded=True,
                    error=last_err), last_err


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--articles", required=True)
    ap.add_argument("--news", help="news.json，用于提供中文标题")
    ap.add_argument("--out", required=True)
    ap.add_argument("--provider", choices=["auto", "none"], default="auto")
    args = ap.parse_args()

    cfg = load_config()
    if args.provider == "none":
        os.environ.pop("ZHIPU_API_KEY", None)
        os.environ.pop("DEEPSEEK_API_KEY", None)
        os.environ.pop("DASHSCOPE_API_KEY", None)
    titles = {}
    if args.news:
        for it in json.load(open(args.news, encoding="utf-8"))["news"]:
            titles[it["id"]] = it.get("title", "")

    src = json.load(open(args.articles, encoding="utf-8"))
    summaries = {}
    counts = {"S3": 0, "S0": 0}
    for i, a in enumerate(src["articles"], 1):
        if a.get("fetch_status") != "ok":
            continue
        has_key = any(os.environ.get(s["env"]) for s in cfg["ai_chat"]["model_chain"])
        if has_key:
            res, err = build_s3(a, cfg, titles.get(a["id"], ""))
        else:
            res, err = build_s0(a, cfg), "no_model_key"
        mode = res["summary_meta"]["mode_effective"]
        counts[mode] = counts.get(mode, 0) + 1
        summaries[a["id"]] = res
        print(f"[{i:02d}] {a['id']} {mode} chars={len(res['summary_v2'])} {err[:80]}", flush=True)

    out = {
        "schema_version": "3.0",
        "date": src.get("date", ""),
        "generated_at": utc_now(),
        "config_hash": config_hash(cfg),
        "summaries_by_id": summaries,
        "stats": counts,
    }
    write_json_atomic(args.out, out)
    print(f"完成：{counts} -> {args.out}")


if __name__ == "__main__":
    main()
