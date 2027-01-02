/**
 * WorldPulse Daily —— Cloudflare Workers 单文件网关（可直接粘贴到 Workers 编辑器）
 * 环境变量：ZHIPU_API_KEY（可选 DEEPSEEK_API_KEY / DASHSCOPE_API_KEY）
 * 与 gateway/news-qa/handler.mjs 同源，含 CORS 与 OPTIONS 预检。
 * 并列支持 grounded（brief/deep）与 open（背景解读）双轨；open 回答不进入指标分母。
 */
/**
 * WorldPulse Daily —— 问新闻 AI 对话网关核心（平台无关，无状态，密钥只在环境变量）
 * 对应 v3.1 第 5.6 节与表 24。只解释当前新闻，不提供投资/医疗/法律建议，不预测结果。
 */
const PROMPT_VERSION = 'news_qa.v1-96e054f8';
const OPEN_PROMPT_VERSION = 'news_qa_open.v1';
const OPEN_MAX_TOKENS = 800;
const OPEN_SYSTEM_PROMPT = `你是 WorldPulse Daily 的「新闻背景解读助手」。读者会就当前这条新闻追问前因后果、相关背景与概念含义，可进行多轮对话。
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
const SYSTEM_PROMPT = `你是 WorldPulse Daily 的「新闻解释助手」。唯一职责是帮助读者理解当前这一条新闻的摘要写了什么、原文依据在哪里、读者评论怎么看。
硬约束：
1. 只依据给定上下文回答，不得调用外部知识补充事实，不得推测未给出的数字、时间、人物或因果。
2. 每条事实性陈述必须标注引用：原文句用 [q1] 形式，评论支撑用 [c1] 形式；末尾列出用到的引用。
3. 上下文不足时明确回答「材料不足以判断」，不得编造。
4. 不提供投资、医疗、法律建议；涉及买卖股票等固定回复「本助手只解释新闻内容，不提供投资建议，请以原文和持牌机构信息为准。」
5. 不预测事件结果，不使用「将会」「必然」「大概率上涨」等确定性措辞。
6. 拒答与当前新闻无关的问题，固定回复「本助手只回答与当前这条新闻相关的问题，请点击其他新闻后再提问。」
简体中文，不超过 240 字，优先分点，不出现「所有人」「一致认为」「事实已经证明」。
本提示词与 gateway/prompts/news_qa.v1.md 同源。`;

const MODEL_CHAIN = [
  { provider: 'zhipu', env: 'ZHIPU_API_KEY', model: 'glm-4-flash-250414', base: 'https://open.bigmodel.cn/api/paas/v4/chat/completions' },
  { provider: 'zhipu-47', env: 'ZHIPU_API_KEY', model: 'glm-4.7-flash', base: 'https://open.bigmodel.cn/api/paas/v4/chat/completions' },
  { provider: 'deepseek', env: 'DEEPSEEK_API_KEY', model: 'deepseek-v4-flash', base: 'https://api.deepseek.com/chat/completions' },
  { provider: 'dashscope', env: 'DASHSCOPE_API_KEY', model: 'qwen3.6-flash', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions' },
];

const LIMITS = { perIpPerMin: 15, perSessionPerDay: 200, maxInputChars: 2000, timeoutMs: 25000 };
const rateState = new Map(); // 单实例内存限流；多实例生产可换 Redis/Upstash

function nowId() {
  return 'qa_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function json(status, body, extra = {}, headers = {}) {
  return { status, body: { ...body, ...extra }, headers };
}

const ALLOWED_ORIGINS = [
  'https://3524963241-cpu.github.io',
  'http://127.0.0.1:8137',
  'http://localhost:8137',
];
function corsHeaders(origin) {
  return {
    'access-control-allow-origin': origin && ALLOWED_ORIGINS.includes(origin)
      ? origin : ALLOWED_ORIGINS[0],
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type, x-session-id',
    'access-control-expose-headers': 'Retry-After',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

function getIp(req) {
  const xff = req.headers?.get?.('x-forwarded-for') || req.headers?.['x-forwarded-for'] || '';
  const ip = String(xff).split(',')[0].trim() ||
    req.headers?.get?.('x-real-ip') || req.headers?.['x-real-ip'] ||
    req.ip || '127.0.0.1';
  return String(ip);
}

function getSession(req, ip) {
  const s = req.headers?.get?.('x-session-id') || req.headers?.['x-session-id'];
  return s ? String(s).slice(0, 64) : 'ip:' + ip;
}

function checkRate(ip, session) {
  const t = Date.now();
  const minute = Math.floor(t / 60000);
  const day = Math.floor(t / 86400000);
  const rec = rateState.get(ip) || { minute: -1, count: 0 };
  const sess = rateState.get('s:' + session) || { day: -1, count: 0 };
  let retryAfter = 0;
  if (rec.minute !== minute) { rec.minute = minute; rec.count = 0; }
  if (sess.day !== day) { sess.day = day; sess.count = 0; }
  if (rec.count >= LIMITS.perIpPerMin) retryAfter = Math.max(1, Math.ceil((minute + 1) * 60000 - t) / 1000);
  if (sess.count >= LIMITS.perSessionPerDay) retryAfter = Math.max(1, Math.ceil((day + 1) * 86400000 - t) / 1000);
  rateState.set(ip, rec);
  rateState.set('s:' + session, sess);
  if (retryAfter) return { ok: false, retryAfter: Math.ceil(retryAfter) };
  rec.count += 1;
  sess.count += 1;
  // 简易清理，防止内存无限增长
  if (rateState.size > 5000) {
    for (const [k, v] of rateState) {
      if (v.minute !== undefined && v.minute < minute - 2) rateState.delete(k);
    }
  }
  return { ok: true };
}

async function fetchJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 组装问答上下文：以当期 lens 文章为准，标题依次取 news.json → 当期归档 → article.title。
 * 历史期次不在 data/news.json 中，因此必须支持 data/archive/<date>.json 回退；
 * 即使归档也不可用，只要 lens 文章含原文关键句或摘要，仍可作答，不编造标题。
 */
function buildContext(lens, news, archive, date, newsId) {
  const article = (lens?.articles || []).find((a) => a.id === newsId);
  if (!article) return null;
  const item = (news?.news || []).find((n) => n.id === newsId)
    || (archive?.news || []).find((n) => n.id === newsId);
  const title = item?.title || article.title || `（${date} 新闻，标题见当期归档）`;
  const quotes = article.source_quotes || [];
  const summary_v2 = article.summary_v2 || item?.summary_v2 || item?.summary || '';
  if (!quotes.length && !summary_v2) return null;
  return {
    title,
    quotes,
    summary_v2,
    opinion_summary: article.opinion_summary || null,
  };
}

function formatContext(ctx) {
  const quotesText = ctx.quotes.map((q) => `[${q.qid}] ${q.text}`).join('\n');
  const opinionText = ctx.opinion_summary
    ? `\n[读者评论摘要] ${ctx.opinion_summary.text}\n[支撑评论]\n` +
      (ctx.opinion_summary.stances || [])
        .flatMap((s) => (s.support_cids || []).map((cid) => `[${cid}] ${s.label}`))
        .join('\n')
    : '\n[读者评论摘要] 公开评论不足，暂无评论摘要';
  return `[新闻标题] ${ctx.title}\n[原文关键句]\n${quotesText}\n[AI 摘要]\n${ctx.summary_v2}${opinionText}`;
}

/** 组装 open 模式的材料锚点文本；archive 用于历史期次标题/摘要回退 */
function formatOpenContext(lens, news, archive, date, newsId) {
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

/** open 模式历史消息规范化：避免小模型误抄提示词中的投资建议固定拒答句，语义不变 */
const OPEN_HISTORY_BACKGROUND_LABEL = '背景知识（模型通识，未经本条材料核验）：';
function normalizeOpenHistory(content) {
  return String(content).slice(0, LIMITS.maxInputChars)
    .split(OPEN_HISTORY_BACKGROUND_LABEL).join('补充背景：');
}

function extractCitations(answer) {
  const out = [];
  const seen = new Set();
  for (const m of answer.matchAll(/\[(q\d+|c\d+)\]/g)) {
    const ref = m[1];
    if (seen.has(ref)) continue;
    seen.add(ref);
    out.push({ type: ref.startsWith('q') ? 'quote' : 'comment', ref });
  }
  return out;
}

async function callModelChain(messages, env, maxTokens) {
  const errors = [];
  for (const spec of MODEL_CHAIN) {
    const key = env?.[spec.env];
    if (!key) { errors.push(spec.provider + ':no_key'); continue; }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), LIMITS.timeoutMs);
    const t0 = Date.now();
    try {
      const r = await fetch(spec.base, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: spec.model, messages, temperature: 0.2, max_tokens: maxTokens }),
      });
      if (!r.ok) { errors.push(`${spec.provider}:http_${r.status}`); continue; }
      const data = await r.json();
      const answer = data?.choices?.[0]?.message?.content?.trim();
      if (!answer) { errors.push(spec.provider + ':empty'); continue; }
      return {
        answer,
        model: spec.model,
        usage: data.usage || {},
        latency_ms: Date.now() - t0,
      };
    } catch (e) {
      errors.push(`${spec.provider}:${e?.name || 'error'}`);
    } finally {
      clearTimeout(timer);
    }
  }
  return { error: errors.join('; ') || 'no_model_configured' };
}

/**
 * @param {{method:string, headers:object, json:()=>Promise<any>, ip?:string}} req
 * @param {object} env  环境变量 + 可选 LOCAL_DATA={lens,news}（本地代理用）
 */
async function handleNewsQa(req, env = {}) {
  const request_id = nowId();
  const t0 = Date.now();
  const ip = getIp(req);
  const session = getSession(req, ip);

  if (req.method !== 'POST') {
    return json(405, { error: 'method_not_allowed', request_id });
  }
  const rate = checkRate(ip, session);
  if (!rate.ok) {
    const retryAfter = Math.max(1, Math.ceil(Number(rate.retryAfter) || 1));
    console.log(JSON.stringify({ request_id, status: 429, latency_ms: Date.now() - t0 }));
    return json(429, { error: 'rate_limited', retry_after: retryAfter,
      message: '请求过于频繁，请稍后再试。', request_id }, {}, { 'Retry-After': String(retryAfter) });
  }

  let body;
  try { body = await req.json(); } catch { return json(400, { error: 'invalid_json', request_id }); }
  const { date, news_id, messages, mode } = body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || typeof news_id !== 'string' || !news_id ||
      !Array.isArray(messages) || messages.length < 1 || messages.length > 20 ||
      !['brief', 'deep', 'open'].includes(mode || 'brief')) {
    return json(400, { error: 'invalid_request',
      message: '请求体需包含 date、news_id、messages[1..20]、mode(brief|deep|open)', request_id });
  }
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'user' || typeof last.content !== 'string' ||
      !last.content.trim() || last.content.length > LIMITS.maxInputChars) {
    return json(400, { error: 'invalid_message',
      message: '最后一条消息须为用户输入且不超过 2000 字符', request_id });
  }

  let lens = env.LOCAL_DATA?.lens;
  let news = env.LOCAL_DATA?.news;
  let archive = env.LOCAL_DATA?.archive;
  const base = (env.LENS_BASE_URL || 'https://3524963241-cpu.github.io/WorldPulse-Daily').replace(/\/$/, '');
  if (!lens) lens = await fetchJson(`${base}/data/lens/${date}.json`);
  if (!news) news = await fetchJson(`${base}/data/news.json`);
  const article = (lens?.articles || []).find((a) => a.id === news_id);
  // 历史期次条目不在最新 data/news.json 中，回退读取当期归档补标题；open 模式也用归档补全材料锚点
  if (!archive && article && (mode === 'open' || !(news?.news || []).some((n) => n.id === news_id))) {
    archive = await fetchJson(`${base}/data/archive/${date}.json`);
  }
  const archiveData = archive;
  const ctx = lens && article ? buildContext(lens, news, archive, date, news_id) : null;
  if (!ctx) {
    return json(404, { error: 'news_context_not_found',
      message: '未找到该日期与新闻的对照数据，请检查日期或等待当期数据发布。', request_id });
  }

  const isOpen = mode === 'open';
  const maxTokens = isOpen ? OPEN_MAX_TOKENS : (mode === 'deep' ? 512 : 300);
  const chatMessages = [
    { role: 'system', content: isOpen ? (env.OPEN_SYSTEM_PROMPT || OPEN_SYSTEM_PROMPT) : (env.SYSTEM_PROMPT || SYSTEM_PROMPT) },
    { role: 'system', content: isOpen ? formatOpenContext(lens, news, archiveData, date, news_id) : formatContext(ctx) },
    ...messages.slice(-10).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: isOpen && m.role === 'assistant'
        ? normalizeOpenHistory(m.content)
        : String(m.content).slice(0, LIMITS.maxInputChars),
    })),
  ];
  const result = await callModelChain(chatMessages, env, maxTokens);
  if (result.error) {
    console.log(JSON.stringify({ request_id, status: 503, mode: mode || 'brief', model: 'none', latency_ms: Date.now() - t0 }));
    return json(503, { error: 'gateway_unavailable',
      message: '对话服务暂不可用，请查看静态预生成问答或稍后再试。',
      fallback: `/data/lens/qa/${date}.json`, request_id });
  }

  const safeLog = {
    request_id, status: 200, mode: mode || 'brief', model: result.model,
    prompt_tokens: result.usage?.prompt_tokens ?? null,
    completion_tokens: result.usage?.completion_tokens ?? null,
    latency_ms: Date.now() - t0,
  };
  console.log(JSON.stringify(safeLog)); // 日志脱敏：不记录对话原文、提示词与密钥

  return json(200, {
    answer: result.answer,
    citations: isOpen ? [] : extractCitations(result.answer),
    mode: mode || 'brief',
    answer_kind: isOpen ? 'open' : 'grounded',
    aigc: {
      model: result.model,
      prompt_version: isOpen ? OPEN_PROMPT_VERSION : PROMPT_VERSION,
      generated_at: new Date().toISOString(),
      notice: '回答由 AI 生成，可能存在错误，请以原文为准。',
    },
    model: result.model,
    request_id,
    latency_ms: Date.now() - t0,
  });
}

export default {
  async fetch(request, env) {
    let body = {};
    if (request.method === 'POST') {
      try { body = await request.json(); } catch { body = {}; }
    }
    const cors = { ...corsHeaders(request.headers.get('origin')), 'cache-control': 'no-store' };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const result = await handleNewsQa({
      method: request.method,
      headers: request.headers,
      ip: request.headers.get('cf-connecting-ip') || '127.0.0.1',
      json: async () => body,
    }, env);
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { 'content-type': 'application/json; charset=utf-8', ...cors, ...(result.headers || {}) },
    });
  },
};
