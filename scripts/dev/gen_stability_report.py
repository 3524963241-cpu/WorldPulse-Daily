#!/usr/bin/env python3
"""生成 S3 三次采样可读报告并同步指标 CSV 的 stability 行（B 侧）。"""
from __future__ import annotations

import csv
import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts", "lens"))
from similarity import pairwise_similarities, stability_score  # noqa: E402

DATES = ["2027-01-02", "2027-01-01", "2026-10-20"]


def ensure_metrics_csv(date: str, lens: dict, csv_path: str):
    """CSV 缺失时按当期 lens 生成整期与逐篇指标行，与既有列格式保持一致。"""
    if os.path.exists(csv_path):
        return
    m = lens["metrics"]
    rows = [["scope", "id", "metric", "value", "target", "pass", "note"]]
    for key in ("polarity_gap", "key_fact_coverage", "unsupported_rate",
                "opinion_gap", "stance_support_rate", "stability",
                "conflict_rate", "latency_cost", "review_sample"):
        item = m.get(key, {})
        val = item.get("value")
        if key == "review_sample":
            val = item.get("agreement")
        if isinstance(val, (dict, list)):
            val = json.dumps(val, ensure_ascii=False)
        target = item.get("target")
        if isinstance(target, dict):
            target = str(target)
        passed = item.get("pass")
        if key == "review_sample":
            passed = None if item.get("agreement") is None else (item.get("agreement") == 1.0)
        note = item.get("note", "")
        if key == "review_sample" and item.get("reviewed"):
            note = (f"全量逐条核验 {item['reviewed']}/{round(item['reviewed'] / item['ratio'])}="
                    f"{int((item.get('agreement') or 0) * 100)}%；按用户授权证据核对，非真人主观评价")
        rows.append(["period", date, key, "" if val is None else str(val),
                     "" if target is None else str(target),
                     "" if passed is None else str(passed), note])
    for a in lens["articles"]:
        title = (a.get("article_meta") or {}).get("title", "")
        for key, val in (a.get("summary_metrics") or {}).items():
            rows.append(["article", a["id"], key, "" if val is None else str(val), "", "", title])
    with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
        csv.writer(f).writerows(rows)


def main():
    for date in DATES:
        lens = json.load(open(os.path.join(ROOT, "data", "lens", f"{date}.json"), encoding="utf-8"))
        stab = lens["metrics"]["stability"]
        s3 = [a for a in lens["articles"]
              if (a.get("summary_meta") or {}).get("mode_effective") == "S3"]
        s0 = [a for a in lens["articles"]
              if (a.get("summary_meta") or {}).get("mode_effective") != "S3"]
        lines = [
            f"S3 生成稳定性三次采样报告 · {date}",
            "=" * 70,
            f"口径：同输入、温度 0.2、3 次采样；字符 bigram 余弦（char_bigram_cosine_v1）",
            f"      两两相似度均值，目标 ≥ {stab['target']}；S0 确定性抽取固定 1.0。",
            f"整期均值：{stab['value']}（S3 已采样 {stab.get('s3_sampled')}/{stab.get('s3_total')}，"
            f"S0 {len(s0)} 条按 1.0 计入）",
            "",
        ]
        ok = fail = 0
        for a in s3:
            m = a["summary_meta"]
            ss = m.get("stability_samples") or {}
            samples = ss.get("samples") or []
            if len(samples) == 3:
                pw = pairwise_similarities(samples)
                sc = stability_score(pw)
                ok += 1
                lines += [
                    f"[PASS] {a['id']} stability={sc:.4f} pairwise={pw} model={ss.get('model')} "
                    f"sampled_at={ss.get('sampled_at')}",
                ]
                for i, s in enumerate(samples, 1):
                    lines.append(f"       采样{i}: {s}")
            else:
                fail += 1
                lines += [
                    f"[FAIL] {a['id']} stability=null（三次采样未全部通过 S3 校验，不伪造数值）",
                    f"       原因：{'; '.join((ss.get('errors') or [])[:4])}",
                ]
            lines.append("")
        lines.insert(5, f"结果：S3 成功采样 {ok}/{len(s3)} 条，未通过 {fail} 条；"
                        f"达标（≥{stab['target']}）{sum(1 for a in s3 if (a['summary_meta'].get('stability') or 0) >= stab['target'])} 条。\n")
        rep = os.path.join(ROOT, "data", "lens", "reports", f"stability-{date}.txt")
        with open(rep, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")

        csv_path = os.path.join(ROOT, "data", "lens", "metrics", f"{date}.csv")
        ensure_metrics_csv(date, lens, csv_path)
        with open(csv_path, encoding="utf-8-sig", newline="") as f:
            rows = list(csv.reader(f))
        note = (f"S0 确定性抽取为 1.0；S3 同输入温度 0.2 三次采样、字符 bigram 余弦两两相似度均值；"
                f"S3 已采样 {stab.get('s3_sampled')}/{stab.get('s3_total')}，"
                f"均值 {round(sum((a['summary_meta'].get('stability') or 0) for a in s3) / max(ok, 1), 4) if ok else 'null'}，"
                f"目标 ≥ {stab['target']}")
        for row in rows:
            if len(row) >= 6 and row[0] == "period" and row[2] == "stability":
                row[3] = "" if stab["value"] is None else str(stab["value"])
                row[4] = str(stab["target"])
                row[5] = "" if stab["pass"] is None else str(stab["pass"])
                row[6] = note if len(row) > 6 else ""
        with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
            csv.writer(f).writerows(rows)
        print(f"{date}: 报告 {rep}；CSV stability={stab['value']} S3 {ok}/{len(s3)}")


if __name__ == "__main__":
    main()
