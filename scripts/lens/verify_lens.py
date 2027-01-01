#!/usr/bin/env python3
"""只读复算指标并做结构/PII/引用校验（B 侧发布门禁，差异非零即失败）。"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import load_config  # noqa: E402
from compute_metrics import compute_article_metrics, compute_period_metrics  # noqa: E402
from similarity import METHOD, pairwise_similarities, stability_score  # noqa: E402

META_REQUIRED = [
    "mode", "mode_effective", "model", "prompt_version", "temperature", "max_tokens",
    "generated_at", "input_chars", "output_tokens", "validation", "review_status", "config_hash",
]
COMMENT_KEYS = {"cid", "text", "created_at", "platform", "likes", "lang"}
PII_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+|(?<!\d)1[3-9]\d{9}(?!\d)|https?://")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lens", required=True)
    ap.add_argument("--news", default="data/news.json")
    ap.add_argument("--cfg", default="data/lens/config.json")
    args = ap.parse_args()

    cfg = json.load(open(args.cfg, encoding="utf-8"))
    lens = json.load(open(args.lens, encoding="utf-8"))
    news = json.load(open(args.news, encoding="utf-8"))
    news_ids = {it["id"] for it in news["news"]}
    errors = []

    if lens.get("schema_version") != "3.0":
        errors.append("schema_version 不是 3.0")
    articles = lens.get("articles") or []
    if not articles:
        errors.append("articles 为空")

    for a in articles:
        nid = a.get("id")
        if nid not in news_ids:
            errors.append(f"{nid}: id 不在 news.json 中")
        quotes = {q["qid"]: q for q in a.get("source_quotes", [])}
        if not quotes:
            errors.append(f"{nid}: source_quotes 为空")
        for q in a.get("source_quotes", []):
            if len(q.get("text", "")) > 80:
                errors.append(f"{nid}: {q['qid']} 超过 80 字")
        if sum(len(q["text"]) for q in a["source_quotes"]) > 300:
            errors.append(f"{nid}: 摘录总长超过 300 字")
        for f in a.get("key_facts", []):
            if f.get("qid") not in quotes:
                errors.append(f"{nid}: key_fact 绑定无效 qid {f.get('qid')}")
        meta = a.get("summary_meta") or {}
        for k in META_REQUIRED:
            if k not in meta:
                errors.append(f"{nid}: summary_meta 缺少 {k}")
        for c in a.get("claims", []):
            for qid in c.get("qids", []):
                if qid not in quotes:
                    errors.append(f"{nid}: claim 引用无效 qid {qid}")
        for c in a.get("comments", []):
            extra = set(c.keys()) - COMMENT_KEYS
            if extra:
                errors.append(f"{nid}: 评论含禁止字段 {sorted(extra)}")
            if PII_RE.search(c.get("text", "")):
                errors.append(f"{nid}: 评论疑似含 PII 或链接 {c.get('cid')}")
        stats = a.get("comment_stats") or {}
        if stats.get("status") != "ok" and a.get("opinion_summary") is not None:
            errors.append(f"{nid}: 评论不足但 opinion_summary 非 null")
        op = a.get("opinion_summary")
        if op:
            by_cid = {c["cid"]: c for c in a.get("comments", [])}
            for s in op.get("stances", []):
                cids = s.get("support_cids") or []
                if not (len(cids) >= 2 or (len(cids) == 1 and by_cid.get(cids[0], {}).get("likes", 0) >= 10)):
                    errors.append(f"{nid}: stance 支撑不足 {s.get('label')}")
            if op.get("validation", {}).get("supported_ratio") != 1.0:
                errors.append(f"{nid}: opinion_summary.supported_ratio 不是 1.00")
        # S3 三次采样留痕复算（与 sample_stability.py / compute_metrics.py 同口径）
        ss = meta.get("stability_samples")
        if meta.get("mode_effective") == "S3" and ss:
            if ss.get("method") != METHOD:
                errors.append(f"{nid}: stability_samples.method 不是 {METHOD}")
            if ss.get("temperature") != cfg["summary"]["temperature"]:
                errors.append(f"{nid}: stability_samples.temperature 与配置不一致")
            samples = ss.get("samples") or []
            valid = ss.get("valid")
            if valid == 0:
                # 三次采样未全部通过 S3 校验：如实留空 stability，门禁核对留痕自洽
                if samples or meta.get("stability") is not None or not ss.get("errors"):
                    errors.append(f"{nid}: 采样失败留痕不自洽（须 samples 空、stability=null、errors 非空）")
            elif len(samples) != 3 or valid != 3:
                errors.append(f"{nid}: stability_samples 不是有效 3 份")
            else:
                pw = pairwise_similarities(samples)
                recomputed = stability_score(pw)
                if ss.get("pairwise") != pw:
                    errors.append(f"{nid}: stability_samples.pairwise 复算差异 cached={ss.get('pairwise')} recomputed={pw}")
                cached = meta.get("stability")
                if cached is None or abs(float(cached) - recomputed) > 1e-4:
                    errors.append(f"{nid}: stability 复算差异 cached={cached} recomputed={recomputed}")

    # 指标复算
    for a in articles:
        m = compute_article_metrics(a, cfg)
        cached = a.get("summary_metrics") or {}
        for key in ("polarity_gap", "key_fact_coverage", "unsupported_rate",
                    "opinion_gap", "stance_support_rate"):
            cv, rv = cached.get(key), m[key]
            if cv is None and rv is None:
                continue
            if cv is None or rv is None or abs(float(cv) - float(rv)) > 1e-4:
                errors.append(f"{a['id']}: {key} 复算差异 cached={cv} recomputed={rv}")
        if set(a.get("conflict_flags") or []) != set(m["conflict_flags"]):
            errors.append(f"{a['id']}: conflict_flags 复算不一致")

    period = compute_period_metrics(articles, cfg)
    cached_period = lens.get("metrics") or {}
    for key in ("polarity_gap", "key_fact_coverage", "unsupported_rate",
                "opinion_gap", "stance_support_rate", "stability", "conflict_rate"):
        cv = (cached_period.get(key) or {}).get("value")
        rv = period[key]["value"]
        if cv is None and rv is None:
            continue
        if cv is None or rv is None or abs(float(cv) - float(rv)) > 1e-4:
            errors.append(f"整期 {key} 复算差异 cached={cv} recomputed={rv}")

    if errors:
        print(f"FAIL：{len(errors)} 项问题")
        for e in errors[:40]:
            print("  -", e)
        sys.exit(1)
    print(f"PASS：{len(articles)} 篇结构与指标复算差异为 0，无 PII 字段命中")


if __name__ == "__main__":
    main()
