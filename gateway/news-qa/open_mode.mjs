/**
 * WorldPulse Daily · 背景解读（open）模式新增模块
 * 与 gateway/prompts/news_qa_open.v1.md 同源；由 handler.mjs 引入，不改动既有 brief/deep 逻辑。
 */
export const OPEN_PROMPT_VERSION = "news_qa_open.v1";
export const OPEN_MAX_TOKENS = 800;

export const OPEN_SYSTEM_PROMPT = `你是 WorldPulse Daily 的「新闻背景解读助手」。读者会就当前这条新闻追问前因后果、相关背景与概念含义，可进行多轮对话。
输出结构：
1. 先写「本条材料可支撑：」，只依据给定材料复述可核实的内容，可标注 [q#] / [c#]。
2. 再写「背景知识（模型通识，未经本条材料核验）：」，用公开通识解释事件的来龙去脉、相关概念与常见背景；这一段不写 [q#] / [c#]，并在不确定处写明「可能需要核实」。
硬约束：
1. 不编造具体数字、日期、人名、引语与文件名称；材料与通识都不足时直接写「材料不足以判断」。
2. 不预测事件结果，不使用「将会」「必然」「大概率」等确定性措辞。
3. 不提供投资、医疗、法律建议；仅当用户明确询问股票/基金等标的买卖、医疗用药或法律诉讼建议时，才固定回复「本助手只解释新闻内容，不提供投资建议，请以原文和持牌机构信息为准。」；解释新闻背景、政策含义与概念区别不属于上述情形，按两段结构正常作答。
4. 不输出立场性论断、不做价值评判；涉及争议时并列呈现公开可见的不同说法。
5. 拒答与当前新闻主题无关的问题，固定回复「本助手只回答与当前这条新闻相关的问题，请点击其他新闻后再提问。」
6. 两段内容严格分开，背景段不得混入可定位引用标记。
简体中文，不超过 400 字，优先分点。回答由 AI 生成，可能存在错误，请以原文为准。`;

/** 组装 open 模式的材料锚点文本；archive 用于历史期次标题/摘要回退 */
export function formatOpenContext(lens, news, archive, date, newsId) {
  const newsArr = Array.isArray(news) ? news : (news && news.news) || [];
  const archArr = Array.isArray(archive) ? archive
    : (archive && (archive.news || archive.items)) || [];
  const item = newsArr.find((n) => n && n.id === newsId) || archArr.find((n) => n && n.id === newsId) || {};
  const article = ((lens && lens.articles) || []).find((a) => a && a.id === newsId) || {};
  const parts = [];
  parts.push(`[新闻标题] ${item.title || article.title || ""}`);
  parts.push(`[来源与时间] ${item.source || ""} · ${item.published_at || date}`);
  parts.push(`[本条完整摘要] ${item.summary || article.summary_v2 || ""}`);
  const quotes = article.source_quotes || [];
  if (quotes.length) parts.push("[原文关键句]\n" + quotes.map((q) => `[${q.qid}] ${q.text}`).join("\n"));
  const facts = article.key_facts || [];
  if (facts.length) parts.push("[抽取要素]\n" + facts.map((f) => `${f.type}: ${f.value}`).join("\n"));
  const claims = article.claims || [];
  if (claims.length) parts.push("[对照断言]\n" + claims.map((c) => JSON.stringify(c)).join("\n"));
  if (article.opinion_summary) parts.push(`[读者评论摘要] ${article.opinion_summary.text || ""}`);
  const comments = article.comments || [];
  if (comments.length) parts.push("[评论样例]\n" + comments.slice(0, 6).map((c) => `- ${c.text || c.content || ""}`).join("\n"));
  parts.push("[说明] 以上为本条新闻的材料锚点；背景知识段不标注 [q#] / [c#]。");
  return parts.join("\n");
}
