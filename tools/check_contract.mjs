#!/usr/bin/env node
/**
 * WorldPulse Daily · 数据契约自检
 * ------------------------------------------------------------
 * 联调时先用它把后端产物过一遍，避免把「字段缺失 / id 重复 / 坐标越界」
 * 这类问题带到浏览器里再去猜。
 *
 * 用法：
 *   node tools/check_contract.mjs                      # 检查 ./data（默认）
 *   node tools/check_contract.mjs --data ./data        # 指定本地目录
 *   node tools/check_contract.mjs --base http://127.0.0.1:8000/data   # 打真实接口
 *   node tools/check_contract.mjs --json               # 输出机器可读报告
 *   node tools/check_contract.mjs --strict             # WARN 也算失败（发布前用）
 *   node tools/check_contract.mjs --lens               # 追加校验 data/lens（方向一契约，表 29 + 表 21）
 *   node tools/check_contract.mjs --lens --lens-dir data/lens/samples --strict
 *                                                      # 校验样例目录（M0 退出条件）
 *   node tools/check_contract.mjs --strict --lens      # 发布门禁（T19）：ERROR 一律失败；
 *                                                      #   与 --lens 合用时 WARN 只在 lens 范围内计失败，
 *                                                      #   news / 归档的既有警告仍打印但不阻断发布
 *
 * 退出码：0 通过 / 1 有 ERROR（--strict 下含 WARN）/ 2 连不上数据源
 */

import fs from "node:fs";
import path from "node:path";

const CATEGORIES = ["地缘冲突", "国际政治", "金融市场"];
// B 侧 V3.0 用英文枚举，前端适配层会映射成中文；这里两套都接受
const CAT_EN2ZH = { geopolitics: "地缘冲突", politics: "国际政治", markets: "金融市场" };
const toCatZh = (v) => {
  const s = String(v == null ? "" : v).trim();
  if (CATEGORIES.includes(s)) return s;
  return CAT_EN2ZH[s.toLowerCase()] || "";
};
const MAX_NEWS = 20;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};

const DATA_DIR = path.resolve(opt("--data", "data"));
const BASE_URL = opt("--base", "").replace(/\/+$/, "");
const JSON_OUT = flag("--json");
const STRICT = flag("--strict");

const report = [];   // { file, level, msg }
const add = (file, level, msg) => report.push({ file, level, msg });
const ok = (file, msg) => add(file, "ok", msg);
const warn = (file, msg) => add(file, "warn", msg);
const err = (file, msg) => add(file, "error", msg);

/* ---------------- 取数据：本地文件 or HTTP ---------------- */
async function readJson(rel) {
  if (BASE_URL) {
    const url = BASE_URL + "/" + rel;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) {
      const e = new Error("HTTP " + res.status);
      e.status = res.status;
      throw e;
    }
    return { json: await res.json(), headers: res.headers };
  }
  const file = path.join(DATA_DIR, rel);
  return { json: JSON.parse(fs.readFileSync(file, "utf8")), headers: null };
}
async function readJsonSafe(rel) {
  try {
    return await readJson(rel);
  } catch (e) {
    if (e.status === 404 || /ENOENT/.test(e.message)) return null;
    throw e;
  }
}

/* ---------------- 通用校验 ---------------- */
const isStr = (v) => typeof v === "string";
const nonEmpty = (v) => isStr(v) && v.trim().length > 0;
const nonEmptyStr = nonEmpty;   // 与前端 normalizeNewsList 同一语义
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isAbsUrl = (v) => {
  if (!nonEmpty(v)) return false;
  try { const u = new URL(v); return u.protocol === "http:" || u.protocol === "https:"; } catch { return false; }
};
const isIso = (v) => nonEmpty(v) && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));
const dayOf = (v) => (isStr(v) ? v.slice(0, 10) : "");

/* 单条新闻校验：返回该条的 id（用于跨条目去重） */
function checkItem(file, n, i, seenIds) {
  const at = `news[${i}]` + (nonEmpty(n && n.id) ? `（${n.id}）` : "");
  if (!n || typeof n !== "object" || Array.isArray(n)) {
    err(file, `${at} 不是对象`);
    return null;
  }

  // id：不透明字符串，同期必须唯一
  if (n.id == null || (isStr(n.id) && !n.id.trim())) {
    err(file, `${at} 缺 id（前端会用 url/标题哈希兜底，但协议要求必填）`);
  } else if (!isStr(n.id)) {
    err(file, `${at} id 必须是字符串，当前是 ${typeof n.id}（前端会 String() 兜底，别依赖这个）`);
    const s = String(n.id);
    if (seenIds.has(s)) err(file, `${at} id 与前面的条目重复`);
    else seenIds.add(s);
  } else if (seenIds.has(n.id)) {
    err(file, `${at} id 与前面的条目重复（前端会加 ~2 后缀，但这是生成端 bug）`);
  } else {
    seenIds.add(n.id);
  }

  // 标题：原文禁止虚构
  if (!nonEmpty(n.title)) err(file, `${at} 缺 title`);
  if (n.title_zh != null && !nonEmpty(n.title_zh)) warn(file, `${at} title_zh 是空串，建议删掉该字段而不是留空`);
  if (!nonEmpty(n.title_zh) && !nonEmpty(n.title)) err(file, `${at} title 与 title_zh 都为空，前端无法显示`);

  if (!toCatZh(n.category)) {
    err(file, `${at} category「${n.category}」既不是中文三分类，也不是 geopolitics/politics/markets（前端图标与筛选会失效）`);
  }
  // region 不是必填：V3.0 不提供，前端用 country 顶上
  if (!nonEmptyStr(n.region) && !nonEmptyStr(n.country)) {
    warn(file, `${at} region 与 country 都为空，列表里没有地点说明`);
  }
  if (!nonEmpty(n.source)) warn(file, `${at} 缺 source（列表里会显示成空）`);
  if (!isAbsUrl(n.url)) err(file, `${at} url 不是合法的 http(s) 绝对地址：「${n.url}」`);
  if (!isIso(n.published_at)) warn(file, `${at} published_at 不是 ISO 时间：「${n.published_at}」（时间排序与「近 24 小时」会不准）`);

  // 热度：V3.0 用 heat（0~100 整数），早期用 score（0~10）；前端换算 heat/10
  const hasScore = isNum(n.score);
  const hasHeat = isNum(n.heat);
  if (!hasScore && !hasHeat) {
    err(file, `${at} score 与 heat 都没有数字值（热度排序会失效）`);
  } else if (hasHeat && (n.heat < 0 || n.heat > 100)) {
    warn(file, `${at} heat=${n.heat} 超出 0–100，前端进度条会截断`);
  } else if (hasScore && !hasHeat && (n.score < 0 || n.score > 10)) {
    warn(file, `${at} score=${n.score} 超出 0–10，前端进度条会截断到 100%`);
  }

  // 坐标：要么都有要么都没有；有就必须在范围内
  const hasLat = n.lat != null, hasLng = n.lng != null;
  if (hasLat !== hasLng) {
    err(file, `${at} lat/lng 只给了一个，必须成对出现`);
  } else if (hasLat) {
    if (!isNum(n.lat) || n.lat < -90 || n.lat > 90) err(file, `${at} lat=${n.lat} 非法`);
    if (!isNum(n.lng) || n.lng < -180 || n.lng > 180) err(file, `${at} lng=${n.lng} 非法`);
  } else {
    // 无坐标：要么有 country 走国家级匹配，要么这条在图上彻底没有落点
    if (!nonEmpty(n.country)) {
      warn(file, `${at} 既无 lat/lng 也无 country，地图上不会有它的位置（列表仍可读）`);
    }
  }

  if (n.summary != null) {
    if (!isStr(n.summary)) err(file, `${at} summary 必须是字符串`);
    else if (n.summary.length > 160) warn(file, `${at} summary 长度 ${n.summary.length}，大卡只显示 2 行，建议 ≤120 字`);
  }
  if (n.image != null && !isAbsUrl(n.image)) {
    warn(file, `${at} image 不是绝对 URL：「${n.image}」（前端会降级为分类图标）`);
  }

  /* ---- B V3.1 新增字段 ---- */
  // locate_basis：坐标可信度。source=按来源推断，前端画虚线半透明点
  if (n.locate_basis != null && !["title", "summary", "source"].includes(n.locate_basis)) {
    warn(file, `${at} locate_basis「${n.locate_basis}」不在 title/summary/source 内（前端只对 source 画推断样式）`);
  }
  if (n.locate_basis === "source" && hasLat && !nonEmpty(n.country)) {
    warn(file, `${at} locate_basis=source 但没有 country，前端推断样式与来源说明都对不上`);
  }
  // city：城市字段（B 选定字段名 city；其余别名前端兼容但建议统一）
  if (n.city != null) {
    if (!isStr(n.city) || !n.city.trim()) err(file, `${at} city 存在但为空/非字符串（会被当成无城市处理）`);
    else if (!nonEmpty(n.city_zh) && !hasLat) warn(file, `${at} 有 city=「${n.city}」但没有坐标，城市名无法落图`);
  }
  // 别名字段出现时提醒统一到 city
  for (const alt of ["city_zh", "location", "place"]) {
    if (n[alt] != null && n.city == null) {
      warn(file, `${at} 用了 ${alt} 而没有 city 字段（前端兼容，但建议 B 侧统一输出 city）`);
    }
  }
  return nonEmpty(n.id) ? n.id : null;
}

function checkNewsFile(file, data, label) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    err(file, "顶层必须是对象");
    return [];
  }
  if (!Array.isArray(data.news)) {
    err(file, "缺 news 数组（前端会直接显示「新闻数据加载失败」）");
    return [];
  }
  if (data.news.length === 0) {
    warn(file, "news 是空数组，页面会显示「今日暂无新闻」");
  }
  if (data.news.length > MAX_NEWS) {
    warn(file, `news 有 ${data.news.length} 条，前端只取前 ${MAX_NEWS} 条`);
  }
  if (!isIso(data.updated_at)) {
    warn(file, `updated_at 不是 ISO 时间：「${data.updated_at}」（报头日期与期次判定会退化）`);
  }
  /* ---- B V3.1 新增字段（存在才校验，缺省不告警——旧包兼容）---- */
  if (nonEmpty(data.date_beijing) && !/^\d{4}-\d{2}-\d{2}$/.test(data.date_beijing)) {
    err(file, `date_beijing 必须是 YYYY-MM-DD（前端直接用它当期次键）：「${data.date_beijing}」`);
  }
  if (nonEmpty(data.generated_at) && !isIso(data.generated_at)) {
    warn(file, `generated_at 不是 ISO 时间：「${data.generated_at}」`);
  }
  if (data.news.length && nonEmpty(data.date_beijing)) {
    // 期次键与新闻内部日期粗校验：归档切日以 date_beijing 为准
    ok(file, `date_beijing=${data.date_beijing}（前端期次判定将直接采用）`);
  }
  const seenIds = new Set();
  data.news.forEach((n, i) => checkItem(file, n, i, seenIds));
  ok(file, `${label}：${data.news.length} 条，id 唯一 ${seenIds.size} 个`);
  return data.news;
}

/* ---------------- digest 校验 ---------------- */
function checkDigest(file, data, expectDate) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    err(file, "顶层必须是对象");
    return;
  }
  // 两种结构：A 的 paragraphs/text + sections 对象；B V3.0 的 total/geo + sections 数组
  const v3 = Array.isArray(data.sections) || typeof data.total === "number";
  if (v3) {
    if (typeof data.total === "number" && !Array.isArray(data.sections)) {
      warn(file, "V3.0 结构缺 sections 数组，概览只剩一句导语");
    }
    const secs = Array.isArray(data.sections) ? data.sections : [];
    const empty = secs.filter((s) => s && !nonEmptyStr(s.text)).map((s) => s.category);
    if (empty.length) warn(file, `sections 里 ${empty.join("/")} 的 text 为空，前端会跳过（V3.0 允许）`);
    const unknown = secs.filter((s) => s && !toCatZh(s.category)).map((s) => s.category);
    if (unknown.length) err(file, `sections 出现未知分类：${unknown.join(", ")}`);
    if (typeof data.geo === "object" && data.geo && typeof data.geo.located === "number") {
      // geo.located 与地图点数不一致是正常的（无坐标条目不落图），这里只记录不告警
    }
    if (expectDate && nonEmpty(data.date) && data.date !== expectDate) {
      err(file, `date=${data.date} 与对应新闻日期 ${expectDate} 不一致（切期时会显示错期概览）`);
    }
    ok(file, `概览（V3.0 结构）：${secs.filter((s) => s && nonEmptyStr(s.text)).length} 段领域小结`);
    return;
  }

  const paras = Array.isArray(data.paragraphs)
    ? data.paragraphs
    : (nonEmpty(data.text) ? data.text.split(/\n{2,}/) : []);
  if (!paras.length) {
    warn(file, "既没有 paragraphs / text，也不是 V3.0 结构，前端会整块隐藏");
  } else if (paras.some((p) => !nonEmpty(p))) {
    err(file, "paragraphs 里有空串或非字符串，前端会当成无内容");
  }
  if (expectDate && nonEmpty(data.date) && data.date !== expectDate) {
    err(file, `date=${data.date} 与对应新闻日期 ${expectDate} 不一致（切期时会显示错期概览）`);
  }
  if (data.sections != null) {
    if (typeof data.sections !== "object" || Array.isArray(data.sections)) {
      err(file, "sections 既不是对象（A 结构）也不是数组（V3.0 结构）");
    } else {
      Object.keys(data.sections).forEach((k) => {
        if (!CATEGORIES.includes(k)) {
          warn(file, `sections 的键「${k}」不是已知分类，领域卡不会用到它`);
        } else if (!nonEmpty(data.sections[k])) {
          warn(file, `sections["${k}"] 是空串，领域卡会退回该领域最高分条目的 summary`);
        }
      });
      CATEGORIES.forEach((c) => {
        if (!(c in data.sections)) warn(file, `sections 缺「${c}」，该领域卡会退回条目 summary`);
      });
    }
  }
  if (paras.length) ok(file, `概览 ${paras.length} 段${data.sections ? "，含领域小结" : ""}`);
}

/* ================================================================
   方向一（契约 v3.0）· lens 校验（--lens）
   ----------------------------------------------------------------
   严格对齐分工文档：表 29（lens 文件结构）、表 21（8 项指标目标）、
   表 17（原文摘录与评论字段）、表 20（评论摘要字段与规则）、表 22（案例库）。
   前端只读本契约，B 侧产出后先过这里，再进浏览器。
   ================================================================ */
const LENS_ON = flag("--lens");
const LENS_DIR = path.resolve(opt("--lens-dir", path.join(DATA_DIR, "lens")));
const LENS_SCHEMA_VERSION = "3.0";
const CONFLICT_FLAGS = ["P", "M", "U", "O", "X"];
const FACT_TYPES = ["who", "what", "when", "where", "number", "why"];
const SUMMARY_MODES = ["S0", "S1", "S2", "S3"];
const COMMENT_STATUS = ["ok", "insufficient", "none"];
const EXTERNAL_PLATFORMS = ["amazon", "jd", "ctrip", "xiaohongshu", "douyin"];
const DOC_THRESHOLDS = {
  polarity_gap: 0.25, key_fact_coverage: 0.80, unsupported_rate: 0.05,
  opinion_gap: 0.30, stance_support_rate: 1.0, stability: 0.85,
  latency_ms: 20000, cost_cny: 0.01,
};
// 表 21：指标 → 方向与目标字段
const METRIC_DEFS = [
  { key: "polarity_gap", dir: "max", targetKey: "polarity_gap", label: "摘要—原文极性差" },
  { key: "key_fact_coverage", dir: "min", targetKey: "key_fact_coverage", label: "关键事实覆盖率" },
  { key: "unsupported_rate", dir: "max", targetKey: "unsupported_rate", label: "无依据陈述率" },
  { key: "opinion_gap", dir: "max", targetKey: "opinion_gap", label: "摘要—评论极性差" },
  { key: "stance_support_rate", dir: "min", targetKey: "stance_support_rate", label: "评论理由支撑率" },
  { key: "stability", dir: "min", targetKey: "stability", label: "生成稳定性" },
  { key: "conflict_rate", dir: "report", targetKey: null, label: "冲突条数占比" },
  { key: "latency_cost", dir: "latency", targetKey: null, label: "单条耗时与成本" },
];

const textLen = (s) => [...String(s == null ? "" : s)].length;
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const isBool = (v) => typeof v === "boolean";
function readLensFile(rel) {
  const file = path.join(LENS_DIR, rel);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    err(`lens/${rel}`, `JSON 解析失败：${e.message}`);
    return undefined;   // undefined = 存在但坏了；null = 不存在
  }
}
function lensFilesExist(dir) {
  return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
}
const hasSecretLike = (obj, keyPath = "") => {
  if (typeof obj === "string") {
    if (/sk-[A-Za-z0-9_-]{16,}/.test(obj) || /api[_-]?key\s*[:=]/i.test(obj)) return keyPath || "(字符串)";
    return "";
  }
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) { const h = hasSecretLike(obj[i], `${keyPath}[${i}]`); if (h) return h; }
    return "";
  }
  if (isObj(obj)) {
    for (const k of Object.keys(obj)) {
      if (/^(api_?key|secret|access_?token|authorization|apikey|app_?secret)$/i.test(k)) return `${keyPath}${keyPath ? "." : ""}${k}`;
      const h = hasSecretLike(obj[k], `${keyPath}${keyPath ? "." : ""}${k}`);
      if (h) return h;
    }
  }
  return "";
};

/* ---- config.json：阈值、对话配置，且绝不含密钥 ---- */
function checkLensConfig() {
  const file = "lens/config.json";
  const cfg = readLensFile("config.json");
  const t = { ...DOC_THRESHOLDS };
  if (cfg === null) {
    (LENS_ON ? (STRICT ? err : warn) : warn)(file, "config.json 不存在（前端：对话入口禁用并提示未配置，阈值用文档默认值）");
    return { thresholds: t, cfg: null };
  }
  if (cfg === undefined) return { thresholds: t, cfg: null };
  if (!isObj(cfg)) { err(file, "顶层必须是对象"); return { thresholds: t, cfg: null }; }
  ok(file, "存在");
  if (isObj(cfg.thresholds)) {
    for (const k of Object.keys(DOC_THRESHOLDS)) {
      let raw = cfg.thresholds[k];
      // 正式 config 用 max_latency_s（秒）/ max_cost_cny 命名，等价于文档的 latency_ms / cost_cny
      if (!isNum(raw) && k === "latency_ms" && isNum(cfg.thresholds.max_latency_s)) raw = cfg.thresholds.max_latency_s * 1000;
      if (!isNum(raw) && k === "cost_cny" && isNum(cfg.thresholds.max_cost_cny)) raw = cfg.thresholds.max_cost_cny;
      if (!isNum(raw)) { warn(file, `thresholds.${k} 缺失或非数字，前端将回退文档默认值 ${DOC_THRESHOLDS[k]}`); continue; }
      t[k] = raw;
    }
  } else {
    warn(file, "缺 thresholds 对象，前端按文档默认阈值展示");
  }
  if ("ai_chat" in cfg) {
    const ai = cfg.ai_chat;
    if (!isObj(ai)) err(file, "ai_chat 必须是对象");
    else {
      const gw = nonEmpty(ai.endpoint) ? ai.endpoint : (nonEmpty(ai.gateway_url) ? ai.gateway_url : "");
      if (ai.enabled !== false && !gw) warn(file, "ai_chat.endpoint（或旧字段 gateway_url）为空：前端会直接走离线预生成问答（T15）");
      else if (gw && !/^(https?:\/\/|\/)/.test(String(gw).trim())) warn(file, "ai_chat.endpoint 需为 / 开头的相对路径或 http(s) 绝对地址（跨域链接须完整保留访问控制码）");
      if (ai.max_input_bytes != null && (!isNum(ai.max_input_bytes) || ai.max_input_bytes < 512)) warn(file, "ai_chat.max_input_bytes 过小（前端输入上限按 2KB 控制）");
    }
  }
  const secretAt = hasSecretLike(cfg);
  if (secretAt) err(file, `疑似包含密钥字段：${secretAt}（config.json 不得含任何密钥，T16）`);
  return { thresholds: t, cfg };
}

/* ---- 单篇条目（表 29 + 表 17 + 表 20） ---- */
function checkLensArticle(file, a, idx, seenIds, ctx) {
  const at = `articles[${idx}]` + (isObj(a) && nonEmpty(a.id) ? `（${a.id}）` : "");
  const tag = `${file} · ${at}`;
  if (!isObj(a)) { err(file, `${at} 不是对象`); return; }
  if (!nonEmpty(a.id)) err(file, `${at} 缺 id（前端按字符串全等关联新闻，必填）`);
  else if (!isStr(a.id)) err(file, `${at} id 必须是字符串（与 news.json 一致）`);
  else if (seenIds.has(a.id)) err(file, `${at} id 在同期 lens 中重复`);
  else {
    seenIds.add(a.id);
    if (ctx.newsIds && ctx.newsDate && ctx.date === ctx.newsDate && !ctx.newsIds.has(a.id)) {
      warn(file, `${at} id 不在当期 news.json 中（前端不会展示这条对照）`);
    }
  }

  // source_quotes：3—5 项，单句 ≤ 80 字，每篇总摘录 ≤ 300 字
  const quotes = Array.isArray(a.source_quotes) ? a.source_quotes : null;
  const qids = new Map();
  if (!quotes) err(file, `${at} 缺 source_quotes 数组`);
  else {
    if (quotes.length < 3 || quotes.length > 5) err(file, `${at} source_quotes 应为 3—5 项，实际 ${quotes.length}`);
    let total = 0;
    quotes.forEach((q, qi) => {
      if (!isObj(q)) { err(file, `${at} source_quotes[${qi}] 不是对象`); return; }
      if (!nonEmpty(q.qid)) err(file, `${at} source_quotes[${qi}] 缺 qid`);
      else if (qids.has(q.qid)) err(file, `${at} qid 重复：${q.qid}`);
      else qids.set(q.qid, q);
      if (!nonEmpty(q.text)) err(file, `${at} source_quotes[${qi}] 缺 text`);
      else {
        const len = textLen(q.text);
        total += len;
        if (len > 80) err(file, `${at} 原句 ${q.qid || qi} 长度 ${len} 字，超过单句 80 字上限（版权红线）`);
      }
      if (!Number.isInteger(q.para_index) || q.para_index < 0) err(file, `${at} source_quotes[${qi}] 缺 para_index（引用定位依据）`);
      if (!Number.isInteger(q.offset) || q.offset < 0) warn(file, `${at} source_quotes[${qi}] 缺 offset（不影响高亮，建议补齐）`);
    });
    if (total > 300) err(file, `${at} 原文摘录合计 ${total} 字，超过每篇 300 字上限（版权红线）`);
  }

  // key_facts：type 枚举 + 必须绑定存在的 qid
  if (!Array.isArray(a.key_facts)) err(file, `${at} 缺 key_facts 数组`);
  else {
    if (!a.key_facts.length) warn(file, `${at} key_facts 为空（关键事实覆盖率无法复核）`);
    a.key_facts.forEach((k, ki) => {
      if (!isObj(k)) { err(file, `${at} key_facts[${ki}] 不是对象`); return; }
      if (!FACT_TYPES.includes(k.type)) err(file, `${at} key_facts[${ki}].type「${k.type}」不在 who/what/when/where/number/why 中`);
      if (!nonEmpty(String(k.value == null ? "" : k.value))) err(file, `${at} key_facts[${ki}] 缺 value`);
      if (!nonEmpty(k.qid)) err(file, `${at} key_facts[${ki}] 缺 qid（没有出处的事实不得写入）`);
      else if (qids.size && !qids.has(k.qid)) err(file, `${at} key_facts[${ki}].qid「${k.qid}」不存在于 source_quotes`);
    });
  }

  // article_meta
  if (!isObj(a.article_meta)) err(file, `${at} 缺 article_meta`);
  else {
    if (!nonEmpty(a.article_meta.site)) err(file, `${at} article_meta.site 必填`);
    if (!nonEmpty(a.article_meta.fetched_at)) err(file, `${at} article_meta.fetched_at 必填`);
    if ("author" in a.article_meta && a.article_meta.author != null && typeof a.article_meta.author !== "string") warn(file, `${at} article_meta.author 应为字符串或空`);
  }

  // comments：≤ 50 条，文本 ≤ 280 字，不含用户名/链接
  const comments = Array.isArray(a.comments) ? a.comments : null;
  const cmap = new Map();
  if (!comments) err(file, `${at} 缺 comments 数组（可为空数组）`);
  else {
    if (comments.length > 50) err(file, `${at} comments 共 ${comments.length} 条，超过单篇 50 条上限`);
    comments.forEach((c, ci) => {
      if (!isObj(c)) { err(file, `${at} comments[${ci}] 不是对象`); return; }
      if (!nonEmpty(c.cid)) err(file, `${at} comments[${ci}] 缺 cid`);
      else if (cmap.has(c.cid)) err(file, `${at} cid 重复：${c.cid}`);
      else cmap.set(c.cid, c);
      if (!nonEmpty(c.text)) err(file, `${at} comments[${ci}] 缺 text`);
      else {
        if (textLen(c.text) > 280) err(file, `${at} 评论 ${c.cid || ci} 超过 280 字（应截断）`);
        if (/^@[\w\u4e00-\u9fa5]/.test(c.text)) warn(file, `${at} 评论 ${c.cid || ci} 以 @ 开头，疑似携带用户名（PII 红线）`);
      }
      if (!nonEmpty(c.platform)) err(file, `${at} comments[${ci}] 缺 platform`);
      if (!nonEmpty(c.created_at)) warn(file, `${at} comments[${ci}] 缺 created_at`);
      if (!isNum(c.likes)) warn(file, `${at} comments[${ci}] 缺 likes（支撑规则需要点赞数）`);
      if (!nonEmpty(c.lang)) warn(file, `${at} comments[${ci}] 缺 lang`);
    });
  }

  // comment_stats
  const cs = a.comment_stats;
  if (!isObj(cs)) err(file, `${at} 缺 comment_stats`);
  else {
    if (!isNum(cs.total)) err(file, `${at} comment_stats.total 必填数字`);
    if (!isNum(cs.used)) err(file, `${at} comment_stats.used 必填数字`);
    if (!Array.isArray(cs.platforms)) err(file, `${at} comment_stats.platforms 应为数组`);
    if (!COMMENT_STATUS.includes(cs.status)) err(file, `${at} comment_stats.status「${cs.status}」不在 ok/insufficient/none 中`);
    if (comments && isNum(cs.total) && cs.total !== comments.length) warn(file, `${at} comment_stats.total=${cs.total} 与实际 ${comments.length} 条评论不一致`);
    if (isNum(cs.total) && cs.total < 5 && cs.status === "ok") err(file, `${at} 评论仅 ${cs.total} 条（<5）却标记为 ok，按规则应为 insufficient`);
  }

  // claims / summary_mode / summary_metrics
  if (!SUMMARY_MODES.includes(a.summary_mode)) err(file, `${at} summary_mode「${a.summary_mode}」不在 S0—S3 中`);
  const claims = Array.isArray(a.claims) ? a.claims : null;
  const effectiveMode = (a.summary_meta && a.summary_meta.mode_effective) || a.summary_mode;
  if (!claims) err(file, `${at} 缺 claims 数组`);
  else {
    // S0 抽取式为确定性兜底，不产出 claims，属正常降级；S1—S3 为空才提示
    if (!claims.length && effectiveMode !== "S0") warn(file, `${at} claims 为空（摘要正文无法做句级证据核对）`);
    claims.forEach((c, ci) => {
      if (!isObj(c)) { err(file, `${at} claims[${ci}] 不是对象`); return; }
      if (!nonEmpty(c.text)) err(file, `${at} claims[${ci}] 缺 text`);
      if (!Array.isArray(c.qids) || !c.qids.length) err(file, `${at} claims[${ci}] 缺 qids（每条 claim 必须绑定证据，T03）`);
      else c.qids.forEach((q) => { if (qids.size && !qids.has(String(q))) err(file, `${at} claims[${ci}].qids 引用了不存在的 qid「${q}」`); });
    });
  }
  const sm = a.summary_metrics;
  if (!isObj(sm)) err(file, `${at} 缺 summary_metrics`);
  else {
    for (const k of ["polarity_gap", "key_fact_coverage", "unsupported_rate"]) {
      if (!isNum(sm[k])) err(file, `${at} summary_metrics.${k} 缺失或非数字`);
      else if (sm[k] < 0 || sm[k] > 1) err(file, `${at} summary_metrics.${k}=${sm[k]} 超出 0—1`);
    }
    if (isNum(sm.unsupported_rate) && sm.unsupported_rate > ctx.thresholds.unsupported_rate) {
      err(file, `${at} 无依据率 ${sm.unsupported_rate} 超过红线 ${ctx.thresholds.unsupported_rate}（T04：超标摘要不得上线）`);
    }
    if (isNum(sm.polarity_gap) && isNum(sm.key_fact_coverage) && isNum(sm.unsupported_rate)) {
      // 冲突标签与指标方向的一致性提示（标签由 B 判定，这里只做提示）
      const flags = Array.isArray(a.conflict_flags) ? a.conflict_flags : [];
      if (sm.polarity_gap > ctx.thresholds.polarity_gap && !flags.includes("P")) warn(file, `${at} polarity_gap=${sm.polarity_gap} 超过阈值但未标 P`);
      if (sm.key_fact_coverage < ctx.thresholds.key_fact_coverage && !flags.includes("M")) warn(file, `${at} key_fact_coverage=${sm.key_fact_coverage} 低于阈值但未标 M`);
    }
  }

  // opinion_summary（表 20）
  const status = isObj(cs) ? cs.status : "";
  const op = a.opinion_summary;
  if (status !== "ok") {
    if (op != null) err(file, `${at} comment_status=${status} 时 opinion_summary 必须为 null`);
  } else if (!isObj(op)) {
    err(file, `${at} comment_status=ok 但缺 opinion_summary`);
  } else {
    if (op.comment_status && op.comment_status !== "ok") err(file, `${at} opinion_summary.comment_status 应为 ok（与 comment_stats 一致）`);
    if (!nonEmpty(op.text)) err(file, `${at} opinion_summary.text 必填`);
    else {
      const L = textLen(op.text);
      if (L < 60 || L > 120) warn(file, `${at} opinion_summary.text 长度 ${L} 字，建议 60—120 字`);
      if (/(所有人|一致认为|全部读者|无一例外)/.test(op.text)) warn(file, `${at} opinion_summary.text 含绝对化表述（规则禁止）`);
    }
    const stances = Array.isArray(op.stances) ? op.stances : null;
    if (!stances) err(file, `${at} opinion_summary 缺 stances 数组`);
    else {
      if (stances.length < 2 || stances.length > 3) err(file, `${at} stances 应为 2—3 条，实际 ${stances.length}`);
      stances.forEach((s, si) => {
        if (!isObj(s) || !nonEmpty(s.label)) { err(file, `${at} stances[${si}] 缺 label`); return; }
        const cids = Array.isArray(s.support_cids) ? s.support_cids : [];
        if (!Array.isArray(s.support_cids)) err(file, `${at} stances[${si}] 缺 support_cids`);
        cids.forEach((cid) => { if (cmap.size && !cmap.has(String(cid))) err(file, `${at} stances[${si}] 引用了不存在的评论 ${cid}`); });
        const liked = cids.some((cid) => { const c = cmap.get(String(cid)); return c && isNum(c.likes) && c.likes >= 10; });
        if (cids.length < 2 && !liked) err(file, `${at} stances[${si}]「${String(s.label).slice(0, 16)}…」缺少支撑：需 ≥2 条评论或 1 条点赞 ≥10（T06）`);
        if (s.support_count != null && s.support_count !== cids.length) warn(file, `${at} stances[${si}].support_count=${s.support_count} 与 support_cids 数量 ${cids.length} 不一致`);
      });
    }
    const reps = Array.isArray(op.representative_cids) ? op.representative_cids : null;
    if (!reps || reps.length < 2 || reps.length > 3) err(file, `${at} representative_cids 应为 2—3 个，实际 ${reps ? reps.length : "缺失"}`);
    else reps.forEach((cid) => { if (cmap.size && !cmap.has(String(cid))) err(file, `${at} representative_cids 引用了不存在的评论 ${cid}`); });
    const se = op.sentiment;
    if (!isObj(se) || !isNum(se.pos) || !isNum(se.neg) || !isNum(se.neu)) err(file, `${at} sentiment 需含 pos/neg/neu 三个数字`);
    else {
      const sum = se.pos + se.neg + se.neu;
      if (Math.abs(sum - 1) > 0.02) err(file, `${at} sentiment 三项之和 ${sum.toFixed(3)} 应约为 1`);
      if (se.pos < 0 || se.neg < 0 || se.neu < 0) err(file, `${at} sentiment 占比不得为负`);
    }
    if (!isNum(se && se.score) || se.score < -1 || se.score > 1) err(file, `${at} sentiment.score 需在 −1 到 1 之间`);
    const vol = op.volume;
    if (!isObj(vol) || !isNum(vol.total) || !isNum(vol.used)) err(file, `${at} opinion_summary.volume 需含 total/used 数字`);
    else if (vol.used > vol.total) err(file, `${at} volume.used=${vol.used} 大于 total=${vol.total}`);
    if (!nonEmpty(op.coverage_note)) warn(file, `${at} opinion_summary.coverage_note 缺失（前端会少一句样本说明）`);
    const val = op.validation;
    if (!isObj(val) || !isNum(val.supported_ratio) || !isBool(val.passed)) err(file, `${at} opinion_summary.validation 需含 supported_ratio 与 passed`);
    else {
      if (Math.abs(val.supported_ratio - 1) > 1e-6) err(file, `${at} supported_ratio=${val.supported_ratio} 必须为 1.00`);
      if (val.passed !== true) err(file, `${at} validation.passed 不是 true（未通过校验的评论摘要不得上线）`);
    }
  }

  // conflict_flags
  if (!Array.isArray(a.conflict_flags)) err(file, `${at} 缺 conflict_flags 数组（无冲突写 []）`);
  else {
    a.conflict_flags.forEach((f) => {
      if (!CONFLICT_FLAGS.includes(f)) err(file, `${at} conflict_flags 含未知标签「${f}」（只允许 P/M/U/O/X）`);
    });
    if (a.conflict_flags.length && isObj(a.conflict_evidence)) {
      Object.keys(a.conflict_evidence).forEach((k) => { if (!a.conflict_flags.includes(k)) warn(file, `${at} conflict_evidence.${k} 未出现在 conflict_flags 中`); });
    }
  }
  ctx.articleCounts++;
  if (Array.isArray(a.conflict_flags) && a.conflict_flags.length) ctx.conflictArticles++;
}

/* ---- 整期 metrics（表 21：{value, target, pass} + 目标一致性） ---- */
function checkLensMetrics(file, m, ctx) {
  if (!isObj(m)) { err(file, "缺 metrics 对象（整期汇总）"); return; }
  METRIC_DEFS.forEach((def) => {
    const item = m[def.key];
    if (!isObj(item)) { err(file, `metrics.${def.key} 缺失（应为 {value, target, pass}）`); return; }
    if (!("value" in item)) { err(file, `metrics.${def.key} 缺 value`); return; }
    if (!("target" in item)) err(file, `metrics.${def.key} 缺 target`);
    if (!("pass" in item)) err(file, `metrics.${def.key} 缺 pass`);
    if (def.dir === "report") {
      if (item.target !== null) warn(file, `metrics.${def.key}.target 应为 null（报告值，不设目标）`);
      if (item.pass !== null) warn(file, `metrics.${def.key}.pass 应为 null（报告值）`);
      if (isNum(item.value) && (item.value < 0 || item.value > 1)) err(file, `metrics.${def.key}.value=${item.value} 超出 0—1`);
      return;
    }
    if (def.dir === "latency") {
      const v = item.value, t = item.target;
      const msOf = (o) => (isObj(o) && isNum(o.latency_ms)) ? o.latency_ms
        : (isObj(o) && isNum(o.avg_latency_s) ? o.avg_latency_s * 1000
          : (isObj(o) && isNum(o.max_latency_s) ? o.max_latency_s * 1000 : null));
      const costOf = (o) => (isObj(o) && isNum(o.cost_cny)) ? o.cost_cny
        : (isObj(o) && isNum(o.avg_cost_cny) ? o.avg_cost_cny
          : (isObj(o) && isNum(o.max_cost_cny) ? o.max_cost_cny : null));
      const vMs = msOf(v), vCost = costOf(v);
      const tMs = msOf(t), tCost = costOf(t);
      if (vMs == null || vCost == null) { err(file, "metrics.latency_cost.value 需为 {latency_ms, cost_cny} 或 {avg_latency_s, avg_cost_cny}"); return; }
      if (tMs == null || tCost == null) { err(file, "metrics.latency_cost.target 需为 {latency_ms, cost_cny} 或 {max_latency_s, max_cost_cny}"); return; }
      const expect = vMs <= tMs && vCost <= tCost;
      if (isBool(item.pass) && item.pass !== expect) err(file, `metrics.latency_cost.pass=${item.pass} 与数值不一致（应为 ${expect}）`);
      return;
    }
    // 数值型目标
    const t = ctx.thresholds[def.targetKey];
    // value=null 且 pass=null：该期样本不足或未采样（如表 21 opinion_gap 需 ≥10 条评论、stability 未采样）
    if (item.value === null && item.pass === null) return;
    if (!isNum(item.value)) { err(file, `metrics.${def.key}.value 非数字`); return; }
    if (!isNum(item.target)) { err(file, `metrics.${def.key}.target 非数字`); return; }
    if (isNum(t) && Math.abs(item.target - t) > 1e-9) warn(file, `metrics.${def.key}.target=${item.target} 与 config 阈值 ${t} 不一致`);
    const expect = def.dir === "max" ? item.value <= item.target : item.value >= item.target;
    if (isBool(item.pass) && item.pass !== expect) err(file, `metrics.${def.key}.pass=${item.pass} 与 value/target 不一致（value=${item.value}, target=${item.target}）`);
    if (item.pass === false) warn(file, `metrics.${def.key}=${item.value} 未达目标 ${item.target}（论文须报告超标条目与原因）`);
  });
  if (isNum(m.conflict_rate && m.conflict_rate.value) && ctx.articleCounts > 0) {
    const expect = ctx.conflictArticles / ctx.articleCounts;
    if (Math.abs(expect - m.conflict_rate.value) > 0.02) warn(file, `metrics.conflict_rate=${m.conflict_rate.value} 与逐条统计 ${ctx.conflictArticles}/${ctx.articleCounts}=${expect.toFixed(3)} 不一致`);
  }
  // 兼容两种写法：review_sample 为数字，或为 {ratio, reviewed, agreement, note} 对象
  const rsObj = isObj(m.review_sample) ? m.review_sample : null;
  const rsNum = isNum(m.review_sample) ? m.review_sample
    : (rsObj && isNum(rsObj.reviewed) ? rsObj.reviewed : (rsObj && isNum(rsObj.ratio) ? rsObj.ratio : null));
  const agreeNum = isNum(m.agreement) ? m.agreement
    : (rsObj && isNum(rsObj.agreement) ? rsObj.agreement : null);
  const notReviewed = rsObj && rsObj.reviewed === 0 && rsObj.agreement == null;
  if (rsNum == null) warn(file, "metrics.review_sample 缺失（逐条证据核对样本量）");
  if (agreeNum == null && !notReviewed) warn(file, "metrics.agreement 缺失（逐条证据核对一致率）");
  else if (agreeNum != null && (agreeNum < 0 || agreeNum > 1)) err(file, `metrics.agreement=${agreeNum} 应在 0—1 之间`);
}

/* ---- 单期 lens 文件 ---- */
function checkLensPeriodFile(date, expectedArticles, ctx) {
  const file = `lens/${date}.json`;
  const d = readLensFile(`${date}.json`);
  if (d === null) { err(file, "index 列了该期，但文件不存在（前端对照入口会隐藏）"); return; }
  if (d === undefined) return;
  if (!isObj(d)) { err(file, "顶层必须是对象"); return; }
  if (d.schema_version !== LENS_SCHEMA_VERSION) err(file, `schema_version 应为 "${LENS_SCHEMA_VERSION}"，实际 ${JSON.stringify(d.schema_version)}`);
  if (dayOf(d.date) !== date) err(file, `date=${JSON.stringify(d.date)} 与文件名 ${date} 不一致（前端按期次加载，对不上会整期不显示）`);
  if (!isIso(d.generated_at)) warn(file, "generated_at 不是 ISO 时间");
  if (!nonEmpty(d.config_hash)) err(file, "缺 config_hash");
  else if (!/^[0-9a-f]{12}$/.test(d.config_hash)) warn(file, `config_hash「${d.config_hash}」建议为 12 位十六进制`);
  if (!Array.isArray(d.articles)) { err(file, "缺 articles 数组"); return; }
  if (isNum(expectedArticles) && expectedArticles !== d.articles.length) warn(file, `index 记 articles=${expectedArticles}，实际 ${d.articles.length} 篇`);
  const seen = new Set();
  const info = { date, articles: d.articles };
  const before = ctx.articleCounts, beforeCf = ctx.conflictArticles;
  d.articles.forEach((a, i) => checkLensArticle(file, a, i, seen, ctx));
  const n = ctx.articleCounts - before, cf = ctx.conflictArticles - beforeCf;
  checkLensMetrics(file, d.metrics, { thresholds: ctx.thresholds, articleCounts: n, conflictArticles: cf });
  if (n) ok(file, `${n} 篇条目、冲突标签 ${cf} 篇、指标 8 项已校验`);
  // 附带 QA（可选）：引用必须落回本篇 qid / cid
  const qa = readLensFile(`qa/${date}.json`);
  if (qa && isObj(qa)) {
    const qf = `lens/qa/${date}.json`;
    const items = Array.isArray(qa.items) ? qa.items : null;
    if (!items) { err(qf, "缺 items 数组"); return; }
    const byId = new Map(d.articles.map((a) => [String(a.id), a]));
    items.forEach((it, i) => {
      const at = `items[${i}]`;
      if (!isObj(it) || !nonEmpty(it.q) || !nonEmpty(it.a)) { err(qf, `${at} 需含 q 与 a`); return; }
      if (!nonEmpty(it.news_id)) { err(qf, `${at} 缺 news_id（前端按新闻关联静态问答）`); return; }
      const art = byId.get(String(it.news_id));
      if (!art) { err(qf, `${at} news_id「${it.news_id}」不在 lens/${date}.json 中`); return; }
      const qset = new Set((art.source_quotes || []).map((q) => String(q.qid)));
      const cset = new Set((art.comments || []).map((c) => String(c.cid)));
      if (it.citations != null && !Array.isArray(it.citations)) { err(qf, `${at}.citations 应为数组`); return; }
      (it.citations || []).forEach((c, ci) => {
        if (!isObj(c)) { err(qf, `${at}.citations[${ci}] 不是对象`); return; }
        if (c.type !== "quote" && c.type !== "comment") err(qf, `${at}.citations[${ci}].type 只能是 quote / comment`);
        else if (c.type === "quote" && !qset.has(String(c.ref))) err(qf, `${at}.citations[${ci}] 引用了不存在的原句 ${c.ref}`);
        else if (c.type === "comment" && !cset.has(String(c.ref))) err(qf, `${at}.citations[${ci}] 引用了不存在的评论 ${c.ref}`);
      });
    });
    if (items.length) ok(qf, `${items.length} 组静态问答引用已核对`);
  }
  return info;
}

/* ---- cases.json（表 22） ---- */
function checkLensCases() {
  const file = "lens/cases.json";
  const d = readLensFile("cases.json");
  if (d === null) { warn(file, "cases.json 不存在（案例页会显示「暂无案例」）"); return; }
  if (d === undefined) return;
  const cases = isObj(d) && Array.isArray(d.cases) ? d.cases : null;
  if (!cases) { err(file, "需为 { cases: [] }"); return; }
  cases.forEach((c, i) => {
    const at = `cases[${i}]` + (isObj(c) && nonEmpty(c.case_id) ? `（${c.case_id}）` : "");
    if (!isObj(c)) { err(file, `${at} 不是对象`); return; }
    if (!/^[PMUOX]-\d{8}-\d{2}$/.test(String(c.case_id || ""))) warn(file, `${at} case_id 建议形如 P-20261021-01（冲突类型-日期-序号）`);
    if (c.scope !== "own" && c.scope !== "external") err(file, `${at} scope 只能是 own / external`);
    if (!nonEmpty(c.platform)) err(file, `${at} 缺 platform`);
    if (c.scope === "external" && !EXTERNAL_PLATFORMS.includes(c.platform)) err(file, `${at} 外部案例 platform 应取 amazon/jd/ctrip/xiaohongshu/douyin，实际「${c.platform}」`);
    // summary / raw_a 必有；raw_b 在 O/X（舆情、跨源）时必须存在，其余类型允许为空（如无评论的 M 类）
    const sig = isObj(c.signals) ? c.signals : null;
    const needRawB = c.conflict_type === "O" || c.conflict_type === "X";
    if (!sig || !nonEmpty(sig.summary) || !nonEmpty(sig.raw_a) || (needRawB && !nonEmpty(sig.raw_b))) {
      err(file, `${at} signals 需含 summary / raw_a${needRawB ? " / raw_b" : ""} 文本`);
    }
    if (!CONFLICT_FLAGS.includes(c.conflict_type)) err(file, `${at} conflict_type 只能是 P/M/U/O/X`);
    // evidence 允许字符串，或 {quotes[], screenshot_files[]} 对象（正式数据写法）
    let hasEv = false;
    if (nonEmpty(c.evidence)) hasEv = true;
    else if (isObj(c.evidence)) {
      const q = Array.isArray(c.evidence.quotes) && c.evidence.quotes.some((x) => nonEmpty(x));
      const s = Array.isArray(c.evidence.screenshot_files) && c.evidence.screenshot_files.some((x) => nonEmpty(x));
      hasEv = q || s;
    }
    if (!hasEv) err(file, `${at} 缺 evidence（短引文或截图文件名）`);
    if (!nonEmpty(c.captured_at)) err(file, `${at} 缺 captured_at`);
    if (!isAbsUrl(c.url)) err(file, `${at} url 不是合法 http(s) 地址`);
  });
  const own = cases.filter((c) => c && c.scope === "own").length;
  const ext = cases.filter((c) => c && c.scope === "external").length;
  ok(file, `案例 ${cases.length} 个（自建 ${own}、外部 ${ext}）`);
  if (ext && ext < 5) warn(file, `外部案例 ${ext} 个，文档目标是 8—12 个且五平台至少各 1 个`);
}

/* ---- lens 总入口 ---- */
async function checkLensAll(newsDate, newsItems) {
  if (!lensFilesExist(LENS_DIR)) {
    const msg = `未找到 lens 目录：${LENS_DIR}（--lens 校验跳过；可用 --lens-dir 指定）`;
    if (STRICT) err("lens/", msg); else warn("lens/", msg);
    return;
  }
  const { thresholds, cfg } = checkLensConfig();
  const ctx = {
    thresholds,
    config: cfg,
    newsDate,
    newsIds: new Set((newsItems || []).map((x) => String(x))),
    articleCounts: 0,
    conflictArticles: 0,
  };

  const idxFile = "lens/index.json";
  const idx = readLensFile("index.json");
  if (idx === null) { (STRICT ? err : warn)(idxFile, "index.json 不存在（前端只能尝试当前期）"); }
  else if (idx !== undefined) {
    if (!isObj(idx) || !Array.isArray(idx.periods)) err(idxFile, "需为 { periods: [{date, articles, with_lens, generated_at}] }");
    else {
      const seenDates = new Set();
      idx.periods.forEach((p, i) => {
        if (!isObj(p)) { err(idxFile, `periods[${i}] 不是对象`); return; }
        const d = dayOf(p.date);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) { err(idxFile, `periods[${i}].date 非法：${JSON.stringify(p.date)}`); return; }
        if (seenDates.has(d)) err(idxFile, `periods 日期重复：${d}`);
        seenDates.add(d);
        if (!isNum(p.articles)) warn(idxFile, `periods[${i}] 缺 articles 条数`);
        if (!isNum(p.with_lens)) warn(idxFile, `periods[${i}] 缺 with_lens 条数`);
        if (!isNum(p.with_lens) || p.with_lens > 0) checkLensPeriodFile(d, p.articles, ctx);
      });
      if (!idx.periods.length) warn(idxFile, "periods 为空（没有任何对照期次）");
      else ok(idxFile, `${idx.periods.length} 个期次`);
    }
  }

  checkLensCases();

  if (ctx.articleCounts) {
    ok("lens/", `合计校验 ${ctx.articleCounts} 篇条目、${ctx.conflictArticles} 篇带冲突标签（字段口径见文档表 29 / 表 21）`);
  }
}

/* ---------------- 主流程 ---------------- */
(async () => {
  const src = BASE_URL ? BASE_URL : DATA_DIR;
  const news = await readJsonSafe("news.json");
  if (!news) {
    console.error(`✗ 读不到 ${src}/news.json，无法开始自检`);
    process.exit(2);
  }
  if (BASE_URL && news.headers) {
    const acao = news.headers.get("access-control-allow-origin");
    if (!acao) warn("news.json", "响应没有 Access-Control-Allow-Origin：如果前端与接口不同源，浏览器会拦；同源部署可忽略");
  }
  const currentNews = checkNewsFile("news.json", news.json, "当期新闻");
  const newsDate = dayOf(news.json.date_beijing) || dayOf(news.json.updated_at) || dayOf(currentNews[0] && currentNews[0].published_at);

  // 概览
  const digest = await readJsonSafe("digest.json");
  if (!digest) {
    warn("digest.json", "文件不存在（前端会隐藏「今日概览」整块，不影响正文）");
  } else {
    checkDigest("digest.json", digest.json, newsDate);
  }

  // 归档索引
  const index = await readJsonSafe("archive/index.json");
  if (!index) {
    warn("archive/index.json", "不存在（日期回溯条会禁用，只显示当期）");
  } else {
    // dates 两种写法：A 的 ["2026-10-20"] 与 B V3.0 的 [{ date, count, has_digest }]
    const rawDates = index.json.dates;
    if (!Array.isArray(rawDates) || !rawDates.length) {
      err("archive/index.json", "dates 缺失或为空数组");
    } else {
      const dates = [];
      const meta = new Map();
      rawDates.forEach((d) => {
        const key = typeof d === "string" ? d : (d && d.date ? String(d.date) : "");
        if (!/^\d{4}-\d{2}-\d{2}([-#][A-Za-z0-9]{1,8})?$/.test(key)) {
          err("archive/index.json", "日期格式不合法：" + JSON.stringify(d));
          return;
        }
        if (d && typeof d === "object") meta.set(key, d);
        dates.push(key);
      });
      const uniq = [...new Set(dates)];
      const sorted = [...uniq].sort().reverse();
      if (JSON.stringify(sorted) !== JSON.stringify(uniq)) {
        warn("archive/index.json", "dates 不是倒序（前端按下标取「上一期」，顺序错了热度榜会对比错期次）");
      }
      if (uniq[0] && newsDate && uniq[0] !== newsDate) {
        warn("archive/index.json", `最新归档 ${uniq[0]} 与 news.json 日期 ${newsDate} 不一致（首屏与归档会显示成两期）`);
      }
      ok("archive/index.json", `${uniq.length} 期可回溯`);

      for (const d of uniq.slice(0, 12)) {
        const f = `archive/${d}.json`;
        const a = await readJsonSafe(f);
        if (!a) {
          err(f, "index 里列了这一天，但文件不存在（切到该期会提示加载失败）");
          continue;
        }
        const ids = checkNewsFile(f, a.json, `归档 ${d}`);
        // 最新一期必须与 news.json 同源同内容，否则「切走再切回」数字会漂
        if (d === uniq[0] && currentNews.length !== ids.length) {
          err(f, `与 news.json 条数不一致（${ids.length} vs ${currentNews.length}），切日期会出现两套数据`);
        }
        const m = meta.get(d);
        if (m && typeof m.count === "number" && m.count !== ids.length) {
          err(f, `index 里 count=${m.count}，实际 ${ids.length} 条（日期选择器显示的数字会不对）`);
        }
        const dg = await readJsonSafe(`archive/${String(d).slice(0, 10)}-digest.json`);
        if (dg) {
          checkDigest(`archive/${String(d).slice(0, 10)}-digest.json`, dg.json, String(d).slice(0, 10));
        } else if (m && m.has_digest === true) {
          err(f, `has_digest=true 但概览文件不存在（前端会去打一个必然 404 的请求）`);
        }
      }
    }
  }

  // 方向一：lens 契约（--lens，默认关闭，不影响既有检查）
  if (LENS_ON) {
    await checkLensAll(newsDate, currentNews);
  }

  // 输出
  if (JSON_OUT) {
    console.log(JSON.stringify({
      source: src,
      errors: report.filter((r) => r.level === "error").length,
      warnings: report.filter((r) => r.level === "warn").length,
      items: report,
    }, null, 2));
  } else {
    const icon = { error: "✗", warn: "!", ok: "·" };
    let lastFile = null;
    report.forEach((r) => {
      if (r.file !== lastFile) {
        console.log("\n" + r.file);
        lastFile = r.file;
      }
      console.log(`  ${icon[r.level]} ${r.msg}`);
    });
    const e = report.filter((r) => r.level === "error").length;
    const w = report.filter((r) => r.level === "warn").length;
    console.log(`\n数据源：${src}`);
    console.log(`结果：${e} 个错误 · ${w} 个警告` + (e === 0 && w === 0 ? " · 契约通过" : ""));
    if (e) console.log("错误必须修：前端会出现空列表、错条目或图标失效。");
    else if (w) console.log("警告可上线，但会走降级分支（少个字段、少块内容、图不显示）。");
  }

  const isLensFile = (f) => String(f || "").startsWith("lens");
  const failed = report.some((r) =>
    r.level === "error" ||
    (STRICT && r.level === "warn" && (!LENS_ON || isLensFile(r.file))));
  if (STRICT && LENS_ON && report.some((r) => r.level === "warn" && !isLensFile(r.file))) {
    console.log("说明：严格门禁已生效于 lens 契约；news / 归档的既有警告仍会打印，但只有 ERROR 会阻断发布。");
  }
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error("自检脚本自身出错：", e.message);
  process.exit(2);
});
