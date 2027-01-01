# WorldPulse Daily lens 契约 v3.0（B 侧一页说明）

> 对应 v3.1 文档第 6 章。旧字段不动、新字段可选、缺失可降级。生成时间：2027-01-01T09:03:59Z

## 1. 文件清单

| 文件 | 内容 | 缺失时 |
| --- | --- | --- |
| `data/news.json` | 原字段不变，新增可选 `summary_v2`、`summary_meta` | 退回 `summary`，不显示 AIGC 徽标 |
| `data/digest.json` | 原字段不变，新增可选 `mode`（`llm`/`template`）、`aigc`（`mode=llm` 时必填）、`paragraph_refs`（与 `paragraphs` 一一对应的新闻 id 数组） | 按模板展示，不标 AI |
| `data/lens/<date>.json` | 当期原文摘录、评论、摘要扩展、指标、冲突标签 | 隐藏“对照”入口，主列表正常 |
| `data/lens/index.json` | `periods[]`：`date / articles / with_lens / generated_at` | 仅当前期尝试加载 |
| `data/lens/cases.json` | `cases[]`：自建冲突案例与五平台逐条摘录并复核的外部案例 | 显示“暂无案例” |
| `data/lens/config.json` | 模型链、提示词版本、阈值、限流、`ai_chat.enabled/endpoint`；**不含密钥** | 禁用对话或网关不可用时降级静态问答 |
| `data/lens/qa/<date>.json` | `items[]`：`q / a / citations` 静态预生成问答 | 不显示静态问答区 |
| `data/lens/samples/` | 两份合成联调样例（非真实抓取） | 仅 A 本地开发使用，不发布到当期入口 |
| `data/archive/index.json` | 每期增加 `has_lens` 布尔值 | 按无对照处理 |

## 2. 关键不变量

1. `lens/<date>.json` 的 `articles[].id` 与 `news.json` 的新闻 id **全等比较**，不依赖数组下标。
2. `source_quotes[]` 每项为 `{qid, text, para_index, offset}`，单句 ≤ 80 字，每篇摘录总长 ≤ 300 字。
3. `key_facts[]` 每项为 `{type, value, qid}`，`type` 取 `who/what/when/where/number`；没有出处的不得写入。
4. `claims[]` 每项为 `{text, qids[]}`；S3 摘要 `summary_v2` 中的 `[q#]` 角标必须在 `source_quotes` 中存在。
5. `summary_meta` 必填：`mode / mode_effective / model / prompt_version / temperature / max_tokens / generated_at / input_chars / output_tokens / validation / review_status / config_hash`。
6. `opinion_summary` 在 `comment_status != "ok"` 时必须为 `null`；`stances[].support_cids` 至少 2 条评论或 1 条点赞 ≥ 10。
7. `metrics` 每项为 `{value, target, pass}`；`conflict_rate` 的 `target` 与 `pass` 为 `null`。
8. `conflict_flags[]` 取 `P / M / U / O / X`，事实冲突与评价分歧分开标注。
9. `digest.paragraphs` 保持字符串数组，`digest.paragraph_refs[i]` 为第 `i` 段引用的新闻 id 数组（与 `paragraphs` 等长、id 属于当期 `news.json`）；`mode="template"` 时不写 `aigc`、不显示 AI 徽标。

> **待 A 确认的契约差异（v3.1 表 28）**：文档原文写 `digest.paragraphs[].refs`（对象数组），用户 2027-01-01 指定默认方案为保留 `paragraphs` 字符串数组、新增 `paragraph_refs` 平行数组以免破坏 A 现有渲染。按表 35「契约先行」，A 确认后写入第 6 章与 `check_contract.mjs`；若 A 已按 `paragraphs[].refs` 实现，请告知，B 侧可改为双写兼容。

## 3. 提示词版本

| 用途 | 版本 |
| --- | --- |
| 问新闻对话 | `news_qa.v1-96e054f8` |
| S1—S3 摘要 | `news_summary.v1-ae7f80f6` |
| 评论摘要 | `opinion_summary.v1-238af961` |

## 4. 联调与降级

- A 侧用 `data/lens/samples/sample-01.json`（S3 完整、评论充足）与 `sample-02.json`（S0 降级、评论不足）开发，不等真实数据。
- 真实当期数据只在原文抽取成功时进入 `articles[]`；MarketWatch 等 401/反爬页面如实不产出，不虚构摘录。
- 当前 `config.json` 的 `ai_chat.enabled=true`，`endpoint` 指向国内可直连网关；网关 503 或未配置 Key 时前端降级为 `data/lens/qa/<date>.json` 静态问答或禁用输入；**禁止前端直连模型**。
- 密钥扫描与 PII 扫描在发布门禁中执行；任一失败中止发布，保留上一期线上版本。
