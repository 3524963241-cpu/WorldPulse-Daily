#!/usr/bin/env python3
"""发布门禁：密钥扫描、评论 PII 扫描、无依据率上限（B 侧）。"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SECRET_RE = re.compile(
    r"ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|"
    r"sk-[A-Za-z0-9]{20,}|"
    r"(?:ZHIPU_API_KEY|DEEPSEEK_API_KEY|DASHSCOPE_API_KEY|TRANSLATE_API_KEY)\s*=\s*['\"][A-Za-z0-9._-]{12,}['\"]",
    re.I,
)
PII_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+|(?<!\d)1[3-9]\d{9}(?!\d)|https?://")
SKIP_DIRS = {".git", "node_modules", ".raw", "__pycache__", ".workbuddy"}
TEXT_EXT = {".py", ".js", ".mjs", ".json", ".yml", ".yaml", ".md", ".html", ".css", ".txt", ".sh"}


def scan_secrets(root: str) -> list[str]:
    hits = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for fn in filenames:
            ext = os.path.splitext(fn)[1].lower()
            if ext not in TEXT_EXT:
                continue
            p = os.path.join(dirpath, fn)
            try:
                text = open(p, encoding="utf-8").read()
            except Exception:
                continue
            for m in SECRET_RE.finditer(text):
                # 排除 workflow 里的 ${{ secrets.XXX }} 引用与文档占位符
                line = text.count("\n", 0, m.start())
                hits.append(f"{os.path.relpath(p, root)}:{line + 1} 命中疑似密钥")
    return hits


def scan_pii(lens: dict) -> list[str]:
    hits = []
    allowed = {"cid", "text", "created_at", "platform", "likes", "lang"}
    for a in lens.get("articles", []):
        nid = a.get("id", "?")
        for c in a.get("comments", []):
            extra = set(c.keys()) - allowed
            if extra:
                hits.append(f"{nid}: 评论含禁止字段 {sorted(extra)}")
            if PII_RE.search(c.get("text", "")):
                hits.append(f"{nid}:{c.get('cid')} 评论疑似含 PII 或链接")
    return hits


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lens", required=True)
    ap.add_argument("--root", default=ROOT)
    args = ap.parse_args()

    lens = json.load(open(args.lens, encoding="utf-8"))
    errors = scan_secrets(args.root) + scan_pii(lens)
    unsupported = ((lens.get("metrics") or {}).get("unsupported_rate") or {}).get("value")
    if unsupported is None or float(unsupported) > 0.05:
        errors.append(f"无依据率 {unsupported} 超过 0.05 门禁")
    if errors:
        print(f"FAIL：发布门禁 {len(errors)} 项未通过")
        for e in errors[:30]:
            print("  -", e)
        sys.exit(1)
    print(f"PASS：密钥扫描 0 命中、评论 PII 0 命中、unsupported_rate={unsupported} ≤ 0.05")


if __name__ == "__main__":
    main()
