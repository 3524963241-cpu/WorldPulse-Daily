#!/usr/bin/env python3
"""论文全文合并脚本（B 侧编排，不代写 A 的第 3/4 章）。

用法：
  python3 scripts/dev/merge_thesis.py
  python3 scripts/dev/merge_thesis.py --a-draft docs/论文第3-4章A侧.md

A 侧稿件到位后自动嵌入第 3/4 章；未到位时保留明确占位与所需材料清单，
绝不编造界面改造内容、图表编号或实验结果。
"""
from __future__ import annotations

import argparse
import json
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
B_DRAFT = os.path.join(ROOT, "docs", "论文第5章与附录B侧初稿.md")
DEFAULT_A_DRAFT = os.path.join(ROOT, "docs", "论文第3-4章A侧.md")
OUT = os.path.join(ROOT, "docs", "论文全文合并稿.md")


def load_metrics(date: str) -> dict:
    d = json.load(open(os.path.join(ROOT, "data", "lens", f"{date}.json"), encoding="utf-8"))
    return d["metrics"]


def strip_title(md: str) -> str:
    lines = md.splitlines()
    while lines and (lines[0].startswith("# ") or lines[0].startswith("> ") or not lines[0].strip()):
        lines.pop(0)
    return "\n".join(lines).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--a-draft", default=DEFAULT_A_DRAFT)
    ap.add_argument("--out", default=OUT)
    args = ap.parse_args()

    b_body = strip_title(open(B_DRAFT, encoding="utf-8").read())
    cut = b_body.find("## 附录 A")
    if cut < 0:
        raise SystemExit("B 侧初稿缺少 '## 附录 A' 标记，无法拆分正文与附录")
    b_ch5, b_appendix = b_body[:cut].strip(), b_body[cut:].strip()

    m_cur = load_metrics("2027-01-01")
    stab = m_cur["stability"]
    has_a = os.path.exists(args.a_draft)

    parts = []
    parts.append(f"""# WorldPulse Daily：新闻摘要、原文与读者评论的三信号对照设计

> 课程论文合并稿。第 3、4 章与图表由 A 侧撰写，第 5 章与附录由 B 侧撰写；
> 本文件由 `scripts/dev/merge_thesis.py` 按表 33 文件所有权合并，未到位的章节显式占位，不代写。

## 摘要（B 侧工程口径，全文合并后须由两人共同复核）

摘要正在成为新闻信息中介，但生成式摘要与原文事实、读者评论之间可能出现极性差、
关键事实遗漏与无依据补充。本项目以自建新闻工作台 WorldPulse Daily 为研究载体，
构建「加工信息 S — 原始事实 F — 原始舆情 O」三信号对照结构：以 6 个公开 RSS 源
生成当期 20 条新闻，按 `sha1(normalize_url(url))[:12]` 稳定 id 关联原文关键句、
公开评论与 S0—S3 证据绑定摘要，并以 8 项指标量化信号一致性，
在无依据率超过 5% 时自动降档、拒绝上线。两期真实数据（2026-10-20 与 2027-01-01，
各 17 篇可抽取原文）显示：程序校验无依据率 0.0，关键事实覆盖率约 0.876，
冲突标签以极性差 P 与遗漏 M 为主；B 侧对全部 34 篇按原文证据逐条核验，
初检一致率 82.4%，修订 6 条后复核 100%（该值为证据核对口径，非真人主观评价）。
S3 三次采样（温度 0.2）整期稳定性为 {stab['value']}（目标 ≥ {stab['target']}，
已采样 {stab.get('s3_sampled', 0)}/{stab.get('s3_total', 0)} 条），明显低于 S0 确定性抽取基线，
说明证据绑定与发布门禁的必要性与边界。对话解释网关部署在国内可直连服务，
回答强制带 `[q#]` 引用并保留静态问答降级路径；密钥不进前端、评论不含用户名。
问卷实验已由小组决定取消，论文不报告任何组间差异或显著性结论。

**关键词**：新闻摘要；证据绑定；信号一致性；原文对照；读者评论；AIGC 标识

## 目录

- 第 1 章 引言
- 第 2 章 文献与理论（待 A/B 共同补入：信号理论、双过程、算法厌恶与欣赏、H1—H6）
- 第 3 章 技术分析（A 侧：摘要生成管线、四档策略、为何会失真）
- 第 4 章 工作台改造（A 侧：对照抽屉、对话面板、AIGC 徽标、降级与无障碍）
- 第 5 章 实证：指标结果、冲突分布与稳定性采样（B 侧）
- 第 6 章 讨论（待 A/B 共同补入：为何读者不核对原文、证据与对话的作用边界）
- 第 7 章 结论与局限（B 侧工程视角）
- 附录 A 数据口径与复现命令
- 附录 B 发布门禁与对话评测

## 第 1 章 引言

摘要已成为读者接触新闻的第一入口，但它是加工信息，并不等价于原文事实，
更不等价于读者对同一事件的评价。当摘要改写极性、遗漏关键数字或补充原文没有的
判断时，读者若只看摘要便可能形成偏差。本项目把「摘要—原文—读者评论」并排呈现，
使三类信号可互相核验，并用可复算的指标替代主观印象。

改造前的工作台（2026-10-21 期本地基线）共 20 条新闻，来自 4 个来源，
`summary` 20/20 均为一句模板式短句，无原文摘录、无评论数据、无生成元信息；
`digest.json` 有 6 段规则拼接综述、3 个 sections、top3 与 geo，缺少段落出处。
改造后按表 33 由 A 负责前端页面与交互、B 负责数据与自动流水线，
唯一接口是静态 JSON 契约；本论文对应提出三问：摘要与原文在事实与极性上如何偏离、
读者评论与新闻摘要的舆情如何背离、证据绑定与对话解释能在多大程度上缓解误判。

## 第 2 章 文献与理论（待补）

> **需 A/B 共同提供**：信号理论、双过程理论、算法厌恶与算法欣赏的文献综述，
> 以及 H1—H6 假设与表 8—表 11。分工文档仅给理论线索，不替代正式参考文献，
> 引用须按课程格式核对原文。

## 第 3 章 技术分析（A 侧，待 A 提供）

> **需 A 提供**：摘要生成管线的技术分析、S0—S3 四档策略与降档条件、
> 为何会失真（表 18、表 19 与 S0/S3 输出对照示例）。
> B 侧可提供的证据：`docs/论文第5章与附录B侧初稿.md` 第 5.2 节、
> `data/lens/reviews/review-<date>.json` 中 6 条修订前后对照。

## 第 4 章 工作台改造（A 侧，待 A 提供）

> **需 A 提供**：对照抽屉、对话面板、AIGC 徽标、降级与无障碍的界面与交互说明，
> 表 15、表 31、表 32 与界面截图 6 张；页脚隐私说明与五步演示脚本。
> B 侧契约参考：`docs/lens契约v3.0说明.md`、`docs/五平台外部案例摘录与审核清单.md`。

""")

    if has_a:
        a_md = strip_title(open(args.a_draft, encoding="utf-8").read())
        parts.append("<!-- 以下第 3/4 章正文来自 A 侧稿件 -->\n" + a_md + "\n\n")
    else:
        parts.append("> **合并状态**：A 侧稿件 `docs/论文第3-4章A侧.md` 尚未到位，"
                     "第 3/4 章保留占位；A 交付后运行 "
                     "`python3 scripts/dev/merge_thesis.py --a-draft <路径>` 即自动嵌入。\n\n")

    parts.append(b_ch5 + "\n\n")
    parts.append("""## 第 6 章 讨论（待 A/B 共同补入）

> **需 A/B 共同提供**：为什么读者不核对原文、证据与对话的作用边界、
> 对话记录对照与 H1—H6 检验结果。问卷实验已取消，不写组间显著性结论；
> B 侧证据见第 5.3 节冲突分布与第 5.5 节对话网关可用性。

""")
    parts.append(f"""## 第 7 章 结论与局限（B 侧工程视角）

基于两期真实数据与发布门禁，可得到三点工程结论：
第一，证据绑定（每条 claim 绑定 `[q#]`、数字须在被引句出现）与自动降档能把程序可检的
无依据率压到 0.0，但无法自动识别主体归因错误与单位换算错误——两期 34 篇逐条证据核对
初检仅 82.4%，6 条问题均为「数字有出处、语义却错位」，说明程序校验只是必要非充分条件。
第二，S3 三次采样（温度 0.2）的整期稳定性均值为 {stab['value']}（目标 ≥ {stab['target']}，
已采样 {stab.get('s3_sampled', 0)}/{stab.get('s3_total', 0)} 条），明显低于 S0 确定性抽取的 1.0；
在免费模型并发波动下，单次生成结果的可复现性有限，这构成「不显示绝对结论、强制附引用」
的设计理由。第三，公开评论与欧美财经/政治报道的重合度低，
`opinion_gap` 仅少数条目可计算，评论信号覆盖不足限制了对舆情背离的推广。

研究局限须如实写明：① 本项目是自建研究载体，未复现电商或内容平台内部算法，
外部案例仅作逐条摘录对照；② 摘要一致性一致率为 B 侧证据核对结果，
不代替真人主观评价；③ 小组决定取消问卷实验，因此不报告读者信任度、转发意愿的
组间差异与统计显著性；④ 模型版本、提示词版本与免费模型并发状态会影响复现，
已用 `config_hash` 与三次采样留痕固定口径。未来工作包括多源报道对比、
时效漂移与更大规模的真实评论集。

""")
    parts.append(b_appendix + "\n\n")
    parts.append("""## 参考文献（待补）

> 按分工文档 13.2 第五条，理论线索须由两人按课程格式核对原文后补入正式参考文献。

""")

    text = "\n".join(parts).strip() + "\n"
    with open(args.out, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"合并稿已生成：{args.out}（{len(text)} 字符）")
    print("A 侧第 3/4 章：" + ("已嵌入 " + args.a_draft if has_a else "未到位，已保留占位"))
    print(f"B 侧指标引用：2027-01-01 stability={stab['value']} ({stab.get('s3_sampled')}/{stab.get('s3_total')} S3 采样)")


if __name__ == "__main__":
    main()
