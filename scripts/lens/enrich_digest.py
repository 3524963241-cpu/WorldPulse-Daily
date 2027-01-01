#!/usr/bin/env python3
"""为 digest.json 与归档 digest 幂等补齐 v3.1 契约字段（B 侧）。

按用户默认方案（2027-01-01）：保留 paragraphs 字符串数组，不破坏 A 侧现有渲染；
新增 mode:"template" 与 paragraph_refs（与 paragraphs 一一对应的新闻 id 数组）。
mode 为 llm 时才写 aigc 留痕；模板模式不标 AI 生成徽标。
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import sys
from datetime import datetime

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import update_news as un  # noqa: E402

from common import write_json_atomic  # noqa: E402


def target_pairs(include_archive: bool = True) -> list[tuple[str, str]]:
    pairs = [(os.path.join(ROOT, "data", "digest.json"),
              os.path.join(ROOT, "data", "news.json"))]
    if include_archive:
        for dp in sorted(glob.glob(os.path.join(ROOT, "data", "archive", "*-digest.json"))):
            np = dp.replace("-digest.json", ".json")
            if os.path.exists(np):
                pairs.append((dp, np))
    return pairs


def enrich_one(digest_path: str, news_path: str) -> tuple[bool, str]:
    dg = json.load(open(digest_path, encoding="utf-8"))
    news = json.load(open(news_path, encoding="utf-8"))
    ids = {it["id"] for it in news["news"]}
    now = datetime.strptime(dg["date"], "%Y-%m-%d").replace(tzinfo=un.BEIJING_TZ)
    rebuilt = un.step9_build_digest({"news": news["news"], "updated_at": dg["updated_at"]}, now)

    changed = False
    if "paragraphs" not in dg:
        dg["paragraphs"] = rebuilt["paragraphs"]
        changed = True
    elif dg["paragraphs"] != rebuilt["paragraphs"]:
        # 历史段落文本与当前模板不一致时保留原文，不覆盖 A 侧已有展示内容
        pass

    if dg.get("mode") != "template":
        dg["mode"] = "template"
        changed = True
    # 段落一一对应；若段落文本与当前模板一致则直接复用精确引用，否则回退到按标题匹配
    if dg["paragraphs"] == rebuilt["paragraphs"]:
        refs = rebuilt["paragraph_refs"]
    else:
        titles = {(it["title"][5:] if it["title"].startswith("[EN] ") else it["title"]): it["id"]
                  for it in news["news"]}
        refs = []
        for text in dg["paragraphs"]:
            hits = [nid for title, nid in titles.items() if title and title in text]
            refs.append(sorted(set(hits)) if hits else sorted(ids))
    refs = [[nid for nid in group if nid in ids] for group in refs]
    if dg.get("paragraph_refs") != refs:
        dg["paragraph_refs"] = refs
        changed = True
    if changed:
        write_json_atomic(digest_path, dg)
    rel = os.path.relpath(digest_path, ROOT)
    return changed, f"{rel}: paragraphs={len(dg['paragraphs'])} refs={[len(r) for r in refs]}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-archive", action="store_true")
    args = ap.parse_args()
    changed_cnt = 0
    for dp, np in target_pairs(not args.no_archive):
        changed, msg = enrich_one(dp, np)
        changed_cnt += int(changed)
        print(("UPDATED " if changed else "OK      ") + msg)
    print(f"完成：{changed_cnt} 个 digest 更新")


if __name__ == "__main__":
    main()
