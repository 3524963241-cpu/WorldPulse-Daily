#!/usr/bin/env python3
"""WP4 S3 生成稳定性三次采样（B 侧，温度固定 0.2，同输入 3 次）。

对每条 mode_effective="S3" 的新闻，用与 build_s3 完全相同的提示词输入采样 3 次；
每次响应须通过 validate_s3 结构化与数字校验，随后按字符 bigram 余弦计算两两相似度均值。
结果写入 summary_meta.stability 与 summary_meta.stability_samples，供 compute_metrics.py
与 verify_lens.py 离线复算（门禁不重复调用模型）。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import ROOT, utc_now, write_json_atomic  # noqa: E402
from llm import call_llm  # noqa: E402
from similarity import METHOD, pairwise_similarities, stability_score  # noqa: E402
from summarize_news import build_s3_messages, parse_json_object, validate_s3  # noqa: E402


def sample_one(article: dict, cfg: dict, title: str = "") -> tuple[list[str] | None, str, list[str]]:
    """返回 (3 份有效摘要文本, 主模型, 错误列表)；任一采样失败即返回 None，不伪造数值。"""
    quotes_by_qid = {q["qid"]: q for q in article.get("source_quotes", [])}
    messages = build_s3_messages(article, cfg, title)
    samples: list[str] = []
    used_model = ""
    errors: list[str] = []
    for idx in range(3):
        ok = False
        for attempt in range(3):
            content, model, err = call_llm(
                messages, cfg,
                max_tokens=cfg["summary"]["max_tokens"],
                temperature=cfg["summary"]["temperature"],
            )
            if not content:
                errors.append(f"sample{idx + 1}:{err or 'empty'}")
                time.sleep(0.8 * (attempt + 1))
                continue
            valid, text, reason = validate_s3(parse_json_object(content) or {}, quotes_by_qid)
            if not valid:
                errors.append(f"sample{idx + 1}:{reason}")
                time.sleep(0.5)
                continue
            samples.append(text)
            used_model = model or used_model
            ok = True
            break
        if not ok:
            return None, used_model, errors
    return samples, used_model, errors


def sync_news_meta(lens_path: str, by_id: dict[str, dict]) -> None:
    """把稳定性留痕同步到 news.json 与当期归档，保持前端读到的 summary_meta 一致。"""
    date = os.path.basename(lens_path).replace(".json", "")
    targets = [os.path.join(ROOT, "data", "news.json"),
               os.path.join(ROOT, "data", "archive", f"{date}.json")]
    for path in targets:
        if not os.path.exists(path):
            continue
        data = json.load(open(path, encoding="utf-8"))
        changed = False
        for it in data.get("news", []):
            meta = by_id.get(it["id"])
            if not meta or it.get("summary_meta", {}).get("mode_effective") != "S3":
                continue
            old = it.get("summary_meta") or {}
            if old.get("stability") != meta.get("stability") or \
                    old.get("stability_samples") != meta.get("stability_samples"):
                old["stability"] = meta.get("stability")
                if meta.get("stability_samples") is not None:
                    old["stability_samples"] = meta["stability_samples"]
                else:
                    old.pop("stability_samples", None)
                it["summary_meta"] = old
                changed = True
        if changed:
            write_json_atomic(path, data)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lens", required=True)
    ap.add_argument("--cfg", default="data/lens/config.json")
    ap.add_argument("--news", default="data/news.json", help="中文标题来源")
    ap.add_argument("--out", help="写回路径，默认原地更新 --lens")
    ap.add_argument("--force", action="store_true", help="重采已有 stability_samples 的条目")
    ap.add_argument("--limit", type=int, default=0, help="最多处理条数（0=全部）")
    ap.add_argument("--only-ids", nargs="*", default=[], help="仅重采指定新闻 id")
    args = ap.parse_args()

    cfg = json.load(open(os.path.join(ROOT, args.cfg), encoding="utf-8"))
    lens = json.load(open(args.lens, encoding="utf-8"))
    titles = {it["id"]: it.get("title", "")
              for it in json.load(open(os.path.join(ROOT, args.news), encoding="utf-8"))["news"]}

    s3 = [a for a in lens["articles"]
          if (a.get("summary_meta") or {}).get("mode_effective") == "S3"]
    todo = [a for a in s3 if args.force or not (a.get("summary_meta") or {}).get("stability_samples")]
    if args.only_ids:
        todo = [a for a in s3 if a["id"] in set(args.only_ids)]
    if args.limit:
        todo = todo[:args.limit]
    print(f"S3 共 {len(s3)} 条，本轮待采样 {len(todo)} 条，温度 {cfg['summary']['temperature']}", flush=True)

    by_id = {}
    ok_cnt = fail_cnt = 0
    scores = []
    for i, a in enumerate(todo, 1):
        meta = a["summary_meta"]
        samples, model, errors = sample_one(a, cfg, titles.get(a["id"], ""))
        t = utc_now()
        if samples:
            pw = pairwise_similarities(samples)
            score = stability_score(pw)
            scores.append(score)
            meta["stability"] = score
            meta["stability_samples"] = {
                "method": METHOD,
                "temperature": cfg["summary"]["temperature"],
                "model": model,
                "prompt_version": cfg["summary"]["prompt_version"],
                "sampled_at": t,
                "samples": samples,
                "pairwise": pw,
                "valid": 3,
            }
            ok_cnt += 1
            print(f"[{i:02d}/{len(todo)}] {a['id']} stability={score:.4f} pairwise={pw} model={model}",
                  flush=True)
        else:
            meta["stability"] = None
            meta["stability_samples"] = {
                "method": METHOD,
                "temperature": cfg["summary"]["temperature"],
                "sampled_at": t,
                "valid": 0,
                "errors": errors[:6],
            }
            fail_cnt += 1
            print(f"[{i:02d}/{len(todo)}] {a['id']} FAILED: {errors[:3]}", flush=True)
        by_id[a["id"]] = meta

    out_path = args.out or args.lens
    write_json_atomic(out_path, lens)
    if by_id:
        sync_news_meta(args.lens, by_id)
    print(f"完成：成功 {ok_cnt} / 失败 {fail_cnt}" +
          (f" / S3 均值 {round(sum(scores) / len(scores), 4)} / ≥0.85 {sum(1 for s in scores if s >= 0.85)} 条"
           if scores else "") +
          f" -> {out_path}")


if __name__ == "__main__":
    main()
