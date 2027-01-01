#!/usr/bin/env python3
"""提交前一键预检（B 侧，对应 v3.1 表 35 与 9.6）。

检查项：两期 lens 复算门禁、密钥/PII 扫描、契约校验、地名测试、
digest 段落引用对齐、问卷残留、敏感文件、改动边界清单。
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import subprocess
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts", "lens"))
from common import load_config  # noqa: E402

B_OWNED = ("scripts/", "data/", ".github/workflows/update.yml", ".github/workflows/deploy-only.yml",
           "gateway/", "api/", "tools/dev/", "tools/gateway-test.html", "tools/review-", "requirements.txt",
           "docs/lens契约v3.0说明.md", "docs/v3.1-B侧实施与交接报告.md", "docs/B同学操作手册.md", "docs/B侧任务完成报告V3.0.md",
           "docs/论文第5章与附录B侧初稿.md", "docs/论文全文合并稿.md",
           "docs/协作约定与每日同步.md", "docs/五平台外部案例摘录与审核清单.md",
           "docs/摘要出处逐条核验表.md", "docs/网关评测与接口示例.md", "docs/冲突案例库填报模板.md")


def run(cmd: list[str]) -> tuple[int, str]:
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).rstrip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--boundary", action="store_true", help="打印当前未提交的 B 侧改动清单")
    args = ap.parse_args()

    checks = []
    # 每期 lens 必须与该期归档 news 对照，不能拿当期 data/news.json 校验历史期次
    for date in ("2027-01-02", "2027-01-01", "2026-10-20"):
        lens = f"data/lens/{date}.json"
        news = f"data/archive/{date}.json"
        rc, out = run([sys.executable, "scripts/lens/verify_lens.py", "--lens", lens, "--news", news])
        checks.append((f"verify_lens {date}", rc == 0, out.splitlines()[-1] if out else ""))
        rc, out = run([sys.executable, "scripts/lens/scan_gate.py", "--lens", lens])
        checks.append((f"scan_gate {date}", rc == 0, out.splitlines()[-1] if out else ""))

    rc, out = run([sys.executable, "scripts/check_contract.py"])
    fatal = [l for l in out.splitlines() if "FATAL" in l and "FATAL: 无" not in l]
    checks.append(("check_contract", not fatal, fatal[0] if fatal else "FATAL 无 ✓"))
    rc, out = run([sys.executable, "scripts/test_locate.py"])
    checks.append(("test_locate", rc == 0, out.splitlines()[-1] if out else ""))

    # digest 段落引用对齐
    bad_digest = []
    for p in ["data/digest.json"] + sorted(glob.glob("data/archive/*-digest.json")):
        d = json.load(open(os.path.join(ROOT, p), encoding="utf-8"))
        paras, refs = d.get("paragraphs"), d.get("paragraph_refs")
        if d.get("mode") != "template" or not isinstance(paras, list) or not isinstance(refs, list) \
                or len(paras) != len(refs):
            bad_digest.append(p)
    checks.append(("digest mode/paragraph_refs", not bad_digest,
                   f"{1 + len(glob.glob(os.path.join(ROOT, 'data/archive/*-digest.json')))} 份对齐"
                   if not bad_digest else f"异常 {len(bad_digest)}: {bad_digest[:3]}"))

    # 问卷取消残留（不误伤"已取消问卷"的说明文字，只查题目/量表/结构文件/样本量旧口径）
    rc, out = run(["grep", "-rln", "--exclude-dir=__pycache__", "--exclude=*.pyc", "--exclude=preflight_check.py",
                   "WP7\\|每组不少于 30\\|每组 ≥30\\|知情同意页",
                   "docs", "data/lens", "scripts", "tools", "api", "gateway", ".github"])
    gone = not os.path.exists(os.path.join(ROOT, "data", "lens", "survey_schema.json"))
    checks.append(("问卷结构与旧口径清零", rc != 0 and gone,
                   "无残留且 survey_schema.json 已删除" if rc != 0 and gone else out.replace("\n", ", ")[:160]))

    # CORS 白名单与 Retry-After 暴露头
    rc, out = run(["node", "--input-type=module", "-e",
                   "import {corsHeaders,ALLOWED_ORIGINS} from './gateway/news-qa/cors.mjs';"
                   "const h=corsHeaders('https://3524963241-cpu.github.io');"
                   "if(ALLOWED_ORIGINS.length!==3||h['access-control-allow-methods']!=='POST, OPTIONS'"
                   "||!h['access-control-expose-headers'].includes('Retry-After')"
                   "||!h['access-control-allow-headers'].includes('content-type')) process.exit(1);"
                   "console.log('CORS OK');"])
    checks.append(("CORS 白名单与 Retry-After", rc == 0, out.splitlines()[-1] if out else ""))

    # 翻译备用链与退出码 3 受控降级（防止配额耗尽再次触发失败邮件）
    upd = open(os.path.join(ROOT, "scripts", "update_news.py"), encoding="utf-8").read()
    yml = open(os.path.join(ROOT, ".github", "workflows", "update.yml"), encoding="utf-8").read()
    tr_ok = ('"zhipu,gtx"' in upd and 'provider == "zhipu"' in upd
             and 'if [ "$code" -eq 3 ]' in yml and 'degraded=true' in yml
             and "ZHIPU_API_KEY: ${{ secrets.ZHIPU_API_KEY }}" in yml)
    checks.append(("翻译备用链与退出码3降级", tr_ok,
                   "zhipu 备用 + 退出码 3 warning 降级" if tr_ok else "备用链或降级逻辑缺失"))

    # 敏感文件
    secrets = [p for p in (".env", ".env.local", ".env.production")
               if os.path.exists(os.path.join(ROOT, p))]
    rc, out = run(["git", "status", "--porcelain"])
    staged_secrets = [l for l in out.splitlines() if ".env" in l]
    checks.append(("密钥文件未入版本库", not staged_secrets,
                   f"本地存在 {secrets}（已忽略）且未入暂存" if secrets and not staged_secrets else "无"))

    print("提交前预检（B 侧）\n" + "=" * 60)
    for name, ok, msg in checks:
        print(f"{'PASS' if ok else 'FAIL'}  {name:<28} {msg}")
    print("=" * 60)

    if args.boundary:
        rc, out = run(["git", "-c", "core.quotePath=false", "status", "--porcelain"])
        lines = [l for l in out.splitlines() if l.strip()]
        b_lines = [l for l in lines if any(l[3:].startswith(p) for p in B_OWNED)]
        other = [l for l in lines if l not in b_lines]
        print(f"改动边界清单：B 侧 {len(b_lines)} 项 / 其他 {len(other)} 项")
        for l in other:
            print("  [非 B 侧，合并前请互看]", l)

    failed = [name for name, ok, _ in checks if not ok]
    print(f"结果：{'全部通过' if not failed else '失败 ' + ', '.join(failed)}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
