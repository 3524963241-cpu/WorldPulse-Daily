# WorldPulse Daily

全球脉搏日报 —— 静态新闻工作台（选题方向一：AI 摘要的「加工信息」与原文、读者评论的「原始信息」如何共同影响判断）。

A 侧负责页面与交互（前端资源），B 侧负责新闻采集、数据与自动发布；两侧只通过 `data/` 下的 JSON 契约交互，主站无后端、无数据库、无账号体系。

## 1. 本地运行

```bash
python3 -m http.server 8099 --bind 127.0.0.1
# 打开 http://127.0.0.1:8099/index.html
```

数据以线上 <https://3524963241-cpu.github.io/WorldPulse-Daily/> 为准。主站由 GitHub Actions 更新；直接向 `main` 提交代码不会刷新 Pages，需要触发 `.github/workflows/deploy-only.yml`（仅刷新 Pages，不重抓新闻）或 `update.yml`（完整抓取 + lens 批次 + 门禁 + 发布）。

## 2. B 侧数据管线与数据来源

### 2.1 基础新闻流水线（`scripts/update_news.py`）

- **来源**：6 个公开 RSS —— NPR World、NPR Politics、NPR Business、MarketWatch Top、MarketWatch Markets、CNBC World News；BBC / Al Jazeera 在当前采集环境不可达，未纳入。
- **流程**：RSS 抓取 → URL 规范化去重 → 48 小时时间窗 → 三领域分类（geopolitics / politics / markets）→ 两级地名词典定位（88 个国家/地区 + 121 个城市，城市优先）→ 热度评分 → 软配额 5/7/8 取 20 条 → 标题与摘要翻译（MyMemory 主源 + gtx 备用）→ 封面图（`media:content` 或 `og:image`）→ 原子写盘。
- **稳定 id**：`sha1(normalize_url(url)).hexdigest()[:12]`，同期唯一、跨期稳定。
- **翻译保护（B3）**：翻译失败率 > 30% 时以退出码 `3` 中止，不覆盖线上中文数据。
- **产出**：`data/news.json`、`data/digest.json`、`data/archive/YYYY-MM-DD*.json`、`data/archive/index.json`、`data/logs/*.json`；`updated_at`/`generated_at` 为 UTC，归档文件名与 `date_beijing` / `shift` 按北京时间切日。

### 2.2 三信号 lens 流水线（`scripts/lens/`）

| 脚本 | 职责 |
| --- | --- |
| `fetch_article.py` | 请求原文页，遵守 robots 与 30s 超时；抽取 3—5 条关键句（单句 ≤ 80 字、每篇 ≤ 300 字）与绑定 qid 的 `key_facts` |
| `fetch_comments.py` | 通过 Hacker News Algolia 公开 API 采集公开评论，去链接/去标识/截断 280 字，不含用户名；单篇少于 5 条标 `insufficient`，无评论标 `none` |
| `llm.py` | OpenAI 兼容模型链调用（智谱 → DeepSeek → 阿里云百炼），密钥只从环境变量读取 |
| `summarize_news.py` | S0 抽取式基线、S1—S3 生成式；S3 输出 `claims[]` 并程序校验 qid 与数字，失败重试一次后降为 S0；写 `summary_meta` 全字段 |
| `summarize_comments.py` | 情感分布与立场归纳，每条理由须 ≥ 2 条评论或 1 条点赞 ≥ 10 的评论支撑 |
| `sample_stability.py` | 对 S3 同输入温度 0.2 采样 3 次，按 `similarity.py` 字符 bigram 余弦计算两两相似度均值，写 `stability` 与留痕；失败留空不伪造 |
| `compute_metrics.py` | 计算 8 项一致性指标与 P/M/U/O/X 冲突标签，并从采样留痕复算稳定性 |
| `build_lens.py` | 合并当期 `data/lens/<date>.json`、索引、静态问答，并向 `news.json` 注入 S3 摘要 |
| `enrich_digest.py` | 为 `digest.json` 与归档幂等补齐 `mode:"template"` 与 `paragraph_refs` |
| `verify_lens.py` | 只读复算指标与结构校验（含 S3 稳定性留痕），缓存差异非零即失败 |
| `scan_gate.py` | 发布门禁：密钥扫描、评论 PII 扫描、`unsupported_rate ≤ 0.05` |

依赖见 `requirements.txt`（`feedparser`、`requests`、`beautifulsoup4`、`lxml`）。本地复现命令：

```bash
pip3 install -r requirements.txt
python3 scripts/check_contract.py
python3 scripts/lens/verify_lens.py --lens data/lens/2027-01-01.json --news data/news.json
python3 scripts/lens/scan_gate.py --lens data/lens/2027-01-01.json
```

### 2.3 对话网关（`gateway/news-qa/`）

- 核心 `handler.mjs`：请求校验、限流（15/IP/分、200/会话/天）、当前新闻上下文拼装、模型链切换、引用提取、日志脱敏（只记 request_id、模型、token、耗时、状态码）。
- 入口：`api/news-qa.mjs`（Vercel）、`gateway/news-qa/cloudflare.mjs` 与单文件版 `cloudflare-single.mjs`（Cloudflare Workers）、`scripts/dev/chat_proxy.mjs`（本地开发，读 `.env.local`）。均含 CORS 与 OPTIONS 预检。
- 当前 `data/lens/config.json` 的 `ai_chat.enabled=true`，`endpoint` 指向国内可直连单端口服务 `gateway/server.mjs`（复用 `handler.mjs`，密钥仅存服务端环境变量 / `.env.local`）；网关不可用时前端降级使用 `data/lens/qa/<date>.json` 静态预生成问答；**禁止前端直连模型**。10 题固定评测与脱敏返回示例见 `docs/网关评测与接口示例.md`。

## 3. AI 生成内容标识与第三方来源

- 页面中的 `summary_v2`（S3 证据绑定摘要）与 `opinion_summary`（评论摘要）均为 AI 生成，前端须标注「AI 摘要」徽标与生成时间；`summary_meta` 记录模型、提示词版本、温度、时间与校验结果。
- 原文关键句与公开评论来自上述公开 RSS 与 Hacker News Algolia 公开 API；仅存短摘录与原文链接，不镜像全文、不保存用户名与可识别信息。
- 五平台外部案例由 B 侧按公开页面与公开报道逐条摘录并复核（非批量采集、不存整页与用户名）；案例库见 `data/lens/cases.json`，清单见 `docs/五平台外部案例摘录与审核清单.md`。

## 4. 主要文档

- `docs/v3.1-B侧实施与交接报告.md`：B 侧实施与线上验证记录
- `docs/lens契约v3.0说明.md`：字段契约一页说明
- `docs/网关评测与接口示例.md`：10 题评测结果与给 A 的接口示例
- `docs/冲突案例库填报模板.md`：五平台外部案例填报模板
- `docs/协作约定与每日同步.md`：表 33 / 表 35 / 9.6 落地约定与一键预检用法
- `docs/论文全文合并稿.md`：论文合并稿（第 3/4 章待 A 提供后由 `scripts/dev/merge_thesis.py` 嵌入）
