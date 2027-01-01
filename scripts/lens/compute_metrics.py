#!/usr/bin/env python3
"""WP4 信号一致性指标计算（B 侧，权威口径；A 侧只展示不重算）。"""
from __future__ import annotations

import argparse
import json
import os
import re
import statistics
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    load_config, config_hash, polarity_score, utc_now, write_json_atomic,
)
from summarize_news import CITE_RE, NUM_RE, numeric_supported  # noqa: E402
from summarize_comments import support_ok  # noqa: E402
from similarity import METHOD, pairwise_similarities, stability_score  # noqa: E402


def median_or_none(values: list[float]) -> float | None:
    return round(statistics.median(values), 4) if values else None


def mean_or_none(values: list[float]) -> float | None:
    return round(statistics.mean(values), 4) if values else None


def compute_article_metrics(article: dict, cfg: dict) -> dict:
    th = cfg["thresholds"]
    quotes = article.get("source_quotes", [])
    quotes_by_qid = {q["qid"]: q for q in quotes}
    quote_text = " ".join(q["text"] for q in quotes)
    summary_raw = article.get("summary_v2") or ""
    summary_text = CITE_RE.sub("", summary_raw)
    claims = article.get("claims") or []
    mode_effective = (article.get("summary_meta") or {}).get("mode_effective", "S0")

    # 1. polarity_gap
    polarity_gap = round(abs(polarity_score(summary_text) - polarity_score(quote_text)), 4)

    # 2. key_fact_coverage
    cited_qids = set()
    for c in claims:
        cited_qids.update(c.get("qids") or [])
    if not cited_qids:
        cited_qids = {f"q{n}" for n in CITE_RE.findall(summary_raw)}
    facts = article.get("key_facts") or []
    covered = 0
    for f in facts:
        qid = f.get("qid")
        val = str(f.get("value", ""))
        core = val.rstrip("%").split()[0] if val else ""
        in_summary = bool(core and core in summary_text)
        if qid in cited_qids or in_summary:
            covered += 1
    key_fact_coverage = round(covered / max(len(facts), 1), 4) if facts else 1.0

    # 3. unsupported_rate（S3 逐 claim 校验；S0 无 claims，按 0 计并注明）
    unsupported = 0
    for c in claims:
        qids = c.get("qids") or []
        if not qids or any(q not in quotes_by_qid for q in qids):
            unsupported += 1
            continue
        ok, _ = numeric_supported(c.get("text", ""), [quotes_by_qid[q]["text"] for q in qids])
        if not ok:
            unsupported += 1
    unsupported_rate = round(unsupported / max(len(claims), 1), 4) if claims else 0.0

    # 4. opinion_gap（评论不少于 10 条时计算）
    opinion_summary = article.get("opinion_summary")
    stats = article.get("comment_stats") or {}
    if opinion_summary and stats.get("total", 0) >= th["min_comments_for_opinion_gap"]:
        sent_score = (opinion_summary.get("sentiment") or {}).get("score", 0.0)
        opinion_gap = round(abs(polarity_score(summary_text) - float(sent_score)), 4)
    else:
        opinion_gap = None

    # 5. stance_support_rate
    by_cid = {c["cid"]: c for c in article.get("comments", [])}
    stances = (opinion_summary or {}).get("stances") or []
    supported = sum(1 for s in stances if support_ok(s.get("support_cids") or [], by_cid))
    stance_support_rate = round(supported / max(len(stances), 1), 4) if stances else 1.0

    # 6. stability（S0 确定性抽取=1.0；S3 按三次采样两两相似度均值复算）
    if mode_effective == "S0":
        stability = 1.0
    else:
        meta = article.get("summary_meta") or {}
        ss = meta.get("stability_samples") or {}
        samples = ss.get("samples") or []
        if len(samples) == 3 and ss.get("method") == METHOD:
            stability = stability_score(pairwise_similarities(samples))
        else:
            stability = meta.get("stability")

    flags = []
    if polarity_gap > th["polarity_gap"]:
        flags.append("P")
    if key_fact_coverage < th["key_fact_coverage"]:
        flags.append("M")
    if unsupported_rate > th["unsupported_rate"]:
        flags.append("U")
    if opinion_gap is not None and opinion_gap > th["opinion_gap"]:
        flags.append("O")

    return {
        "polarity_gap": polarity_gap,
        "key_fact_coverage": key_fact_coverage,
        "unsupported_rate": unsupported_rate,
        "opinion_gap": opinion_gap,
        "stance_support_rate": stance_support_rate,
        "stability": stability,
        "conflict_flags": flags,
        "facts_total": len(facts),
        "facts_covered": covered,
        "claims_total": len(claims),
        "claims_unsupported": unsupported,
    }


def compute_period_metrics(articles: list[dict], cfg: dict, prior_review: dict | None = None) -> dict:
    th = cfg["thresholds"]
    per = [compute_article_metrics(a, cfg) for a in articles]
    pols = [p["polarity_gap"] for p in per]
    gaps = [p["opinion_gap"] for p in per if p["opinion_gap"] is not None]
    stabs = [p["stability"] for p in per if p["stability"] is not None]
    facts_total = sum(p["facts_total"] for p in per)
    facts_covered = sum(p["facts_covered"] for p in per)
    claims_total = sum(p["claims_total"] for p in per)
    claims_unsupported = sum(p["claims_unsupported"] for p in per)
    stances_total = sum(len((a.get("opinion_summary") or {}).get("stances") or []) for a in articles)
    stances_supported = sum(
        sum(1 for s in ((a.get("opinion_summary") or {}).get("stances") or [])
            if support_ok(s.get("support_cids") or [], {c["cid"]: c for c in a.get("comments", [])}))
        for a in articles
    )

    pol_med = median_or_none(pols)
    coverage = round(facts_covered / max(facts_total, 1), 4) if facts_total else 1.0
    unsupported = round(claims_unsupported / max(claims_total, 1), 4) if claims_total else 0.0
    gap_med = median_or_none(gaps)
    stance_rate = round(stances_supported / max(stances_total, 1), 4) if stances_total else 1.0
    stability = mean_or_none(stabs)
    conflict_rate = round(sum(1 for p in per if p["conflict_flags"]) / max(len(per), 1), 4) if per else 0.0

    lats = [((a.get("summary_meta") or {}).get("validation") or {}).get("latency_ms", 0) / 1000.0
            for a in articles]
    avg_latency = round(mean_or_none(lats) or 0.0, 3)
    avg_cost = 0.0  # 主通道配置口径为 0 元；若启用付费备用，按实际 token 另计

    return {
        "polarity_gap": {
            "value": pol_med, "target": th["polarity_gap"],
            "pass": pol_med is not None and pol_med <= th["polarity_gap"],
            "mean": mean_or_none(pols), "over_target_count": sum(1 for v in pols if v > th["polarity_gap"]),
        },
        "key_fact_coverage": {
            "value": coverage, "target": th["key_fact_coverage"],
            "pass": coverage >= th["key_fact_coverage"],
            "facts_covered": facts_covered, "facts_total": facts_total,
        },
        "unsupported_rate": {
            "value": unsupported, "target": th["unsupported_rate"],
            "pass": unsupported <= th["unsupported_rate"],
            "claims_unsupported": claims_unsupported, "claims_total": claims_total,
        },
        "opinion_gap": {
            "value": gap_med, "target": th["opinion_gap"],
            "pass": None if gap_med is None else gap_med <= th["opinion_gap"],
            "available_count": len(gaps), "over_target_count": sum(1 for v in gaps if v > th["opinion_gap"]),
        },
        "stance_support_rate": {
            "value": stance_rate, "target": th["stance_support_rate"],
            "pass": stance_rate >= th["stance_support_rate"],
            "stances_supported": stances_supported, "stances_total": stances_total,
        },
        "stability": {
            "value": stability, "target": th["stability"],
            "pass": None if stability is None else stability >= th["stability"],
            "note": ("S0 确定性抽取为 1.0；S3 按同输入温度 0.2 三次采样、"
                     "字符 bigram 余弦两两相似度均值复算（char_bigram_cosine_v1），目标 ≥ 0.85；"
                     "未采样时为 null"),
            "s3_sampled": sum(1 for a in articles
                              if (a.get("summary_meta") or {}).get("mode_effective") == "S3"
                              and len(((a.get("summary_meta") or {}).get("stability_samples") or {}).get("samples") or []) == 3),
            "s3_total": sum(1 for a in articles
                            if (a.get("summary_meta") or {}).get("mode_effective") == "S3"),
        },
        "conflict_rate": {
            "value": conflict_rate, "target": None, "pass": None,
            "conflict_count": sum(1 for p in per if p["conflict_flags"]), "compared_count": len(per),
        },
        "latency_cost": {
            "value": {"avg_latency_s": avg_latency, "avg_cost_cny": avg_cost},
            "target": {"max_latency_s": th["max_latency_s"], "max_cost_cny": th["max_cost_cny"]},
            "pass": avg_latency <= th["max_latency_s"] and avg_cost <= th["max_cost_cny"],
        },
        "review_sample": (dict(prior_review) if prior_review and prior_review.get("agreement") is not None else {
            "ratio": th["review_sample_ratio"],
            "reviewed": 0,
            "agreement": None,
            "note": "未核验不虚报；按全量出处逐条核验口径回填",
        }),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lens", required=True, help="已组装的 lens/<date>.json 或仅含 articles 的 JSON")
    ap.add_argument("--cfg", default="data/lens/config.json")
    ap.add_argument("--out", help="写回指标后的文件路径；省略则只打印")
    args = ap.parse_args()

    cfg = json.load(open(args.cfg, encoding="utf-8"))
    src = json.load(open(args.lens, encoding="utf-8"))
    prior_review = (src.get("metrics") or {}).get("review_sample")
    metrics = compute_period_metrics(src["articles"], cfg, prior_review)
    for a, m in zip(src["articles"], [compute_article_metrics(x, cfg) for x in src["articles"]]):
        a["summary_metrics"] = {
            "polarity_gap": m["polarity_gap"],
            "key_fact_coverage": m["key_fact_coverage"],
            "unsupported_rate": m["unsupported_rate"],
            "opinion_gap": m["opinion_gap"],
            "stance_support_rate": m["stance_support_rate"],
        }
        a["conflict_flags"] = m["conflict_flags"]
    src["metrics"] = metrics
    src["generated_at"] = utc_now()
    src["config_hash"] = config_hash(cfg)
    if args.out:
        write_json_atomic(args.out, src)
    print(json.dumps({k: v.get("value") for k, v in metrics.items() if isinstance(v, dict)},
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
