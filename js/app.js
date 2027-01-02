// ============================================================
// WorldPulse Daily 前端逻辑
// 数据源：data/news.json（唯一接口，字段见项目协议）
// 地图底图：国家天地图（中文注记、边界符合国家标准）
// ============================================================

// ============ 配置 ============
// 合规要求：地图瓦片使用天地图。
// 【请到天地图开放平台 https://www.tianditu.gov.cn 免费申请浏览器端 key，
//   替换下面这个占位符，否则地图不显示】
const TDT_KEY = "fe74f39b02f71d2ede9ae7da0e05e8e4";

// ============ 数据源 ============
// 同源部署（Pages 把 data/ 和页面放一起）留空即可。
// 联调期想直接吃 B 的线上数据，加参数 ?data=https://…/WorldPulse-Daily/data
// 或在下面写死；跨域地址要求对方响应头带 access-control-allow-origin（B 已开 *）。
const DATA_BASE = (function () {
  try {
    const q = new URLSearchParams(location.search).get("data");
    if (q) return String(q).replace(/\/+$/, "") + "/";
  } catch (e) {}
  return "";
})();
const dataUrl = (p) => DATA_BASE + p;

// 分类 → 图标形状类名（配合 CSS 三类黑白视觉，键必须是中文三分类）
const CAT_SHAPE = {
  "地缘冲突": "m-conflict",
  "国际政治": "m-politics",
  "金融市场": "m-finance",
};
// 分类 → SVG 线性图标（24x24 viewBox，currentColor 随容器黑白反转）
// 盾牌警示 / 议会建筑 / 金融趋势折线
const CAT_ICON = {
  "地缘冲突": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M12 2.5 20 6v5c0 5.2-3.4 8.6-8 10.5C7.4 19.6 4 16.2 4 11V6l8-3.5z"/><path d="M12 8v5"/><path d="M12 16.5h.01"/></svg>',
  "国际政治": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M3 9.5 12 3.5l9 6"/><path d="M5.5 9.5V16M10 9.5V16M14 9.5V16M18.5 9.5V16"/><path d="M4 19h16"/></svg>',
  "金融市场": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M4 3v16.5h16.5"/><path d="M7.5 14.5l3.5-4.5 3 3 5-6"/></svg>',
};
// 分类色只走 CSS 变量（--cat-*），深色版会整体提亮，JS 侧不再硬编码色值

let allNews = [];                    // 全部新闻（上限 20 条）
let markers = Object.create(null);   // id -> Leaflet marker，用于联动（无原型，防 __proto__ 撞键）
let clusterMarkers = [];   // 聚合标记（多新闻合一）
let currentFilter = "全部";
let currentSort = "time";
// 多维筛选状态（与搜索、分类取交集）
let currentCountry = "all";
let currentSource = "all";
let currentHours = "all";
let timeAnchor = new Date();   // 时间范围基准：数据更新时间
let currentDateStr = null;     // 当前展示的是哪一天的报纸（YYYY-MM-DD，北京日期）
let currentNewsUpdatedAt = ""; // 当期 news.json 的 updated_at，用于和 digest 校验同期
let baseNewsDate = null;       // data/news.json 对应的日期（概览文件路径据此判断"当期"）
let map = null;
let narrIO = null;          // 滚动叙事 IntersectionObserver
let narrating = false;      // 滚动驱动飞行中，避免和点击联动冲突
let suppressNarrateUntil = 0; // 程序化滚动期间抑制叙事触发（防双向联动循环）

document.addEventListener("DOMContentLoaded", () => {
  renderHeadDate();
  bindTheme();        // 配色要先定，避免地图/列表按旧主题起一层再重绘
  bindDigest();       // 概览的展开/收起只绑一次
  initMap();          // 地图先起，不依赖新闻数据（失败也能看到底图与国家层）
  // UI 绑定只做一次，后续重试不会再重复绑定
  bindToolbar();
  bindFacets();
  bindBrief();
  loadInitialData();  // 拉数据 + 渲染；失败时给出明确提示与重试
  // 开场翻报纸不在这里：js/intro.js 紧跟 #intro DOM 同步执行，不等 CDN 脚本
  initArchive();      // 日期回溯（无归档时优雅降级）
});

/* ============================================================
   任务 A7 · 深色模式
   ------------------------------------------------------------
   三态循环：auto（跟随系统）→ light（日间版）→ dark（夜间版）。
   选择写入 localStorage；首屏由 <head> 的内联脚本预置 data-theme，
   所以刷新不会白闪。配色本身全在 css/style.css 的变量里，这里只切属性。
   ============================================================ */
const THEME_KEY = "wpd-theme";
const THEME_MODES = ["auto", "light", "dark"];
const THEME_TEXT = {
  auto:  { mark: "◐", label: "跟随系统", tip: "跟随系统外观，点击切换为日间版" },
  light: { mark: "○", label: "日间版",   tip: "当前日间版，点击切换为夜间版" },
  dark:  { mark: "●", label: "夜间版",   tip: "当前夜间版，点击恢复跟随系统" },
};
let themeMode = "auto";
let themeMQ = null;   // matchMedia("(prefers-color-scheme: dark)")

function readThemeMode() {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return THEME_MODES.indexOf(v) !== -1 ? v : "auto";
  } catch (e) {
    return "auto";   // 隐私模式/禁用存储时退回跟随系统
  }
}

function systemPrefersDark() {
  return !!(themeMQ && themeMQ.matches);
}

function applyTheme(mode, persist) {
  themeMode = THEME_MODES.indexOf(mode) !== -1 ? mode : "auto";
  const dark = themeMode === "dark" || (themeMode === "auto" && systemPrefersDark());
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  document.documentElement.setAttribute("data-theme-mode", themeMode);
  renderThemeToggle();
  if (persist) {
    try { localStorage.setItem(THEME_KEY, themeMode); } catch (e) {}
  }
}

function renderThemeToggle() {
  const btn = document.getElementById("theme-toggle");
  if (!btn) return;
  const t = THEME_TEXT[themeMode] || THEME_TEXT.auto;
  const mark = document.getElementById("theme-mark");
  const label = document.getElementById("theme-label");
  if (mark) mark.textContent = t.mark;
  if (label) label.textContent = t.label;
  btn.title = t.tip;
  btn.setAttribute("aria-label", "配色：" + t.label + "。" + t.tip);
}

function bindTheme() {
  themeMode = readThemeMode();
  themeMQ = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  // 系统切换深浅：只在"跟随系统"时跟着变，手动选过就不打扰
  if (themeMQ) {
    const onChange = () => { if (themeMode === "auto") applyTheme("auto", false); };
    if (themeMQ.addEventListener) themeMQ.addEventListener("change", onChange);
    else if (themeMQ.addListener) themeMQ.addListener(onChange);
  }
  const btn = document.getElementById("theme-toggle");
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      const i = THEME_MODES.indexOf(themeMode);
      applyTheme(THEME_MODES[(i + 1) % THEME_MODES.length], true);
    });
  }
  applyTheme(themeMode, false);
}

/* ---------- 首屏数据加载（含失败重试） ---------- */
let dataLoadFailed = false;

/* ============================================================
   协议适配层（B 侧 V3.0 → 前端内部模型）
   ------------------------------------------------------------
   前端内部只认一套字段：category 中文三分类、score 0~10、region 文本。
   生成端 V3.0 给的是英文枚举 + heat 0~100，没有 region / title_zh。
   所有差异只在这一层抹平，业务代码一行不动，将来协议再变也只改这里。
   ============================================================ */
const CAT_EN2ZH = { geopolitics: "地缘冲突", politics: "国际政治", markets: "金融市场" };
const CAT_ZH_LIST = ["地缘冲突", "国际政治", "金融市场"];
const EN_PREFIX = /^\s*\[EN\]\s*/i;

/* category：中文原值直通；英文码查表；未知值退回中性分类（不产出空标签） */
function toCategory(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s) return "国际政治";
  if (CAT_ZH_LIST.indexOf(s) !== -1) return s;
  const zh = CAT_EN2ZH[s.toLowerCase()];
  if (zh) return zh;
  console.warn("[数据] 未识别的 category「" + s + "」，按「国际政治」显示");
  return "国际政治";
}

/* 热度：V3.0 的 heat 是 0~100 整数，内部 score 是 0~10（进度条与排序都用它） */
function toScore(n) {
  if (typeof n.score === "number" && isFinite(n.score)) return n.score;
  if (typeof n.heat === "number" && isFinite(n.heat)) return Math.round(n.heat) / 10;
  return null;
}

/* 北京时间日期键：归档与期次按北京日期对齐，避免 UTC 凌晨班次差一天 */
function beijingDay(iso) {
  const s = String(iso || "");
  if (!s) return "";
  const d = new Date(s);
  if (isNaN(d)) return s.slice(0, 10);
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(d);
  } catch (e) {
    return s.slice(0, 10);
  }
}

/* ============================================================
   id 契约（联调必读）
   ------------------------------------------------------------
   news[].id 是【不透明字符串】，由生成端决定格式，前端不解释：
     20261012-001（早期序号） → 9c5fb3ceb267（内容哈希）→ 以后变什么都行
   三条铁律：
     1) 一律 String() 后做全等比较：不 parseInt、不 split("-")、不读日期前缀；
     2) 绝不用数组下标充当 id（下标会随排序/过滤漂移，跨期完全对不上）；
     3) 同一期内 id 必须唯一：重复就加后缀，避免 markers/DOM 互相覆盖。
   缺失 id 时用 url→标题 的确定性哈希兜底（跨期仍能对齐），也不用下标。
   ============================================================ */
function hash32(s) {
  let h = 2166136261;                       // FNV-1a 32 位
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/* 兜底 id：基于规范化 url，其次标题；都没有则返回空串 */
function fallbackId(n) {
  const basis = normalizeUrl(n.url) || normalizeTitle(n.title_zh || n.title);
  return basis ? "x" + hash32(basis) : "";
}

/* ============================================================
   入库口统一规整（首屏与归档共用）
   id 契约 + 协议适配，业务代码只认这里产出的内部字段
   ============================================================ */
function nonEmptyStr(v) {
  return typeof v === "string" && v.trim().length > 0;
}

/* 北京时间 "YYYY-MM-DD HH:mm"：后端给 UTC，界面统一按北京时间展示 */
function fmtBeijing(iso) {
  const s = String(iso || "");
  const d = new Date(s);
  if (!s || isNaN(d)) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(d).replace(",", "");
  } catch (e) {
    return s.replace("T", " ").slice(0, 16);
  }
}

/* 入库口统一规整（首屏与归档共用）：字符串化 id + 补缺失 + 同期去重 + 协议适配 */
function normalizeNewsList(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  const seen = new Set();
  list.forEach((raw) => {
    if (!raw || typeof raw !== "object") return;
    const n = Object.assign({}, raw);

    // —— 协议适配 ——
    n.category = toCategory(raw.category);
    n.score = toScore(raw);
    n.region = nonEmptyStr(raw.region) ? String(raw.region).trim()
             : (nonEmptyStr(raw.country) ? String(raw.country).trim() : "");
    n.summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
    let title = String(raw.title_zh || raw.title || "").trim();
    n.isEn = EN_PREFIX.test(title);
    if (n.isEn) title = title.replace(EN_PREFIX, "").trim();
    n.title = title;
    n.title_zh = title;   // 内部统一从这里取标题，去掉 [EN] 前缀

    // —— id 契约（见下方说明）——
    let id = raw.id == null ? "" : String(raw.id).trim();
    if (!id) id = fallbackId(n);
    if (!id) {
      console.warn("[数据] 有一条新闻既无 id 也无 url/标题，已跳过：", n);
      return;
    }
    if (seen.has(id)) {
      let k = 2;
      while (seen.has(id + "~" + k)) k++;
      console.warn("[数据] 同期 id 重复，已加后缀区分：" + id + " → " + id + "~" + k);
      id = id + "~" + k;
    }
    seen.add(id);
    n.id = id;

    // —— 地点精度解析（城市 → 首都 → 国家）——
    // 结果写入 n._geo，坐标在此统一覆盖：列表/地图/联动全部用同一套坐标，不会两处不一致。
    if (typeof resolvePreciseGeo === "function") {
      const g = resolvePreciseGeo(n, raw.country_en || raw.countryEn || "");
      if (g) {
        n._geo = g;
        n.lat = g.lat;
        n.lng = g.lng;
        n.place = g.place;
        n.geo_level = g.level;
      } else {
        n._geo = null;
      }
    }
    out.push(n);
  });
  return out;
}

/* 按 id 找列表项：遍历比对 dataset，不拼 CSS 选择器
   （id 若含引号/反斜杠/空格，拼接选择器会直接抛 SyntaxError） */
function newsLiById(id) {
  const key = String(id);
  const list = document.getElementById("news-list");
  if (!list) return null;
  for (const li of list.children) {
    if (li.dataset && li.dataset.id === key) return li;
  }
  return null;
}

async function loadInitialData() {
  setDataLoading(true);
  try {
    // 地点扩展表与新闻并行：哪个先到都不影响；失败静默降级到内置表
    if (typeof loadPlaces === "function") loadPlaces().catch(() => {});
    const res = await fetch(dataUrl("data/news.json"), { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    if (!data || !Array.isArray(data.news)) throw new Error("news 字段缺失或格式错误");

    allNews = normalizeNewsList(data.news).slice(0, 20);   // 上限 20 条
    timeAnchor = new Date(
      data.updated_at ||
      (allNews[0] && allNews[0].published_at) ||
      Date.now()
    );
    currentNewsUpdatedAt = data.updated_at || "";
    // 期次按【北京日期】判定。优先用 B 新增的 data.date_beijing（恒等于归档文件名，
    // 手动跨零点触发也不会差一天）；旧数据没有该字段时退回本地换算
    currentDateStr = data.date_beijing ||
      beijingDay(data.updated_at || (allNews[0] && allNews[0].published_at)) || null;
    if (currentDateStr) renderHeadDate(new Date(currentDateStr + "T12:00:00"));
    renderUpdateTime(data.updated_at);

    syncDayLabels();   // 首屏标题按当前期次定「今日/当日」

    // 今日概览与正文解耦：单独拉 data/digest.json，失败只是不显示这一块
    baseNewsDate = currentDateStr;
    loadDigest(currentDateStr).catch((e) =>
      console.warn("[概览] 未预期异常（已忽略，不影响正文）：", e && e.message));

    dataLoadFailed = false;
    setDataLoading(false);

    // 通知开场封面（若还在播）：把真实头条与日报日期搬上报纸版面
    // 失败只是封面继续显示「今日世界」通用文案，不影响任何功能
    try {
      const top = [...allNews].sort((a, b) => (b.score || 0) - (a.score || 0))[0];
      window.dispatchEvent(new CustomEvent("wpd:news-loaded", {
        detail: { top: (top && (top.title_zh || top.title)) || "", date: currentDateStr || "" },
      }));
    } catch (e) { /* 事件是锦上添花，绝不因此中断渲染 */ }

    renderHotRank();
    renderRegionBar();
    renderFacets();
    applyView();
    // 方向一 WP5：本期对照数据（缺失时静默隐藏「对照」入口，不影响主列表）
    if (window.WpdLens) window.WpdLens.load(currentDateStr);
  } catch (err) {
    dataLoadFailed = true;
    setDataLoading(false);
    showDataError(err);
  }
}

/* 数据加载失败：明确提示 + 重试按钮（不停在"加载中"，也不白屏） */
function showDataError(err) {
  allNews = [];
  const ul = document.getElementById("news-list");
  ul.innerHTML = "";
  const li = document.createElement("li");
  li.className = "news-empty news-error";

  const h = document.createElement("div");
  h.className = "news-empty-title";
  h.textContent = "新闻数据加载失败";

  const p = document.createElement("div");
  p.className = "news-empty-desc";
  p.textContent = "原因：" + (err && err.message ? err.message : "未知错误") +
    "。请检查网络或 data/news.json 是否可访问。";

  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "news-empty-btn";
  retry.textContent = "重新加载";
  retry.addEventListener("click", () => {
    retry.disabled = true;
    retry.textContent = "加载中…";
    loadInitialData();
  });

  const tip = document.createElement("div");
  tip.className = "news-empty-hint";
  tip.textContent = "提示：本地开发需用 http://127.0.0.1:8080 打开，直接双击 index.html 会被浏览器的跨域策略拦截。";

  li.append(h, p, retry, tip);
  ul.appendChild(li);

  // 其他区块同步清空，避免显示上一份数据的残留
  const hot = document.getElementById("hot-list");
  if (hot) hot.innerHTML = "";
  renderRegionBar();
  renderFacets();
  renderMarkers([], true);
  renderDomainCards();      // 无数据时整块隐藏，不留空卡

  // 正文失败时保留概览会造成"只有摘要没有正文"的悬空感，一并撤下
  hideDigest();
  // 方向一：没有正文也就没有对照可言，清掉对照状态并关闭抽屉
  if (window.WpdLens) window.WpdLens.load(null);
}

/* 首屏加载中的轻提示（不遮挡页面，避免误以为卡死） */
function setDataLoading(on) {
  const ul = document.getElementById("news-list");
  if (!ul) return;
  if (on) {
    ul.innerHTML = '<li class="news-empty"><div class="news-empty-title">正在加载新闻…</div>' +
      '<div class="news-empty-desc">稍候，正在读取 data/news.json</div></li>';
  }
}

/* ============================================================
   任务 A8 · 今日概览（编者按）
   ------------------------------------------------------------
   数据源与 news.json 完全解耦：data/digest.json
     { date: "YYYY-MM-DD", generated_at, paragraphs: ["…", "…"] }
   也兼容 text 字段（空行分段），B 同学写哪种都能用。
   回溯到往期时改读 data/archive/<日期>-digest.json（可选文件）：
   缺失 / 期次与当期对不上 / 内容为空 → 整块隐藏，绝不占着版面放空壳。
   默认折叠 4 行（窄屏 3 行），只有真的溢出才出现「展开全文」。
   ============================================================ */
let digestToken = 0;
let currentDigest = null;         // 当前期次的概览对象（含 sections 领域小结），没有则为 null
const digestCache = new Map();    // 文件地址 → digest | null（null = 确认没有）
const DIGEST_TIMEOUT_MS = 8000;   // 概览请求上限：超时就当"本期没有"，不无限等

function digestUrl(dateKey) {
  if (!dateKey || !baseNewsDate || dateKey === baseNewsDate) return dataUrl("data/digest.json");
  return dataUrl("data/archive/" + dateKey + "-digest.json");
}

/* B 侧 V3.0 概览：没有 paragraphs，只有 total / geo / sections[].text。
   这里把它组织成 1 段导语 + 若干段领域小结，交给同一套渲染。
   导语只用数据里已有的数字，不编。 */
function composeV3Paragraphs(d) {
  const out = [];
  const total = typeof d.total === "number" ? d.total : null;
  const geo = d.geo && typeof d.geo === "object" ? d.geo : null;
  const bits = [];
  if (total != null) bits.push(todayWord() + "共收录 " + total + " 条");
  if (geo && typeof geo.located === "number") bits.push("其中 " + geo.located + " 条有明确地点");
  if (geo && typeof geo.countries === "number" && geo.countries > 0) bits.push("覆盖 " + geo.countries + " 个国家");
  if (geo && nonEmptyStr(geo.top_country)) bits.push("报道最多来自" + geo.top_country);
  if (bits.length) out.push(bits.join("，") + "。");

  const secs = Array.isArray(d.sections) ? d.sections : [];
  secs.forEach((s) => {
    if (s && nonEmptyStr(s.text)) out.push(s.text.trim());
  });
  return out;
}

/* 统一成段落数组：paragraphs → text → V3.0 的 sections 组合 */
function digestParagraphs(d) {
  const out = [];
  if (d && Array.isArray(d.paragraphs)) {
    d.paragraphs.forEach((t) => { if (typeof t === "string" && t.trim()) out.push(t.trim()); });
  }
  if (!out.length && d && typeof d.text === "string") {
    d.text.split(/\n\s*\n/).forEach((t) => { if (t.trim()) out.push(t.trim()); });
  }
  if (!out.length && d && Array.isArray(d.sections)) {
    return composeV3Paragraphs(d);
  }
  return out;
}

/* 契约 v3.0 的两种等价写法都兼容：
   A) paragraphs: [{ text, refs }]（文档表 28）
   B) paragraphs: ["…"] + paragraph_refs: [[id, …], …]（B 侧正式数据 2027-01 起采用）
   统一成 [{ text, refs }]，供渲染段落与「关联」跳转按钮使用。 */
function digestParagraphItems(d) {
  const out = [];
  const pr = d && Array.isArray(d.paragraph_refs) ? d.paragraph_refs : [];
  const normRefs = (x) => (Array.isArray(x) ? x : []).filter((v) => v != null && String(v).trim()).map(String);
  if (d && Array.isArray(d.paragraphs)) {
    d.paragraphs.forEach((it, i) => {
      if (typeof it === "string" && it.trim()) {
        out.push({ text: it.trim(), refs: normRefs(pr[i]) });
      } else if (it && typeof it === "object" && nonEmptyStr(it.text)) {
        const own = Array.isArray(it.refs) ? normRefs(it.refs) : normRefs(pr[i]);
        out.push({ text: it.text.trim(), refs: own });
      }
    });
  }
  if (!out.length && d && typeof d.text === "string") {
    d.text.split(/\n\s*\n/).forEach((t) => { if (t.trim()) out.push({ text: t.trim(), refs: [] }); });
  }
  if (!out.length && d && Array.isArray(d.sections)) {
    return composeV3Paragraphs(d).map((t) => ({ text: t, refs: [] }));
  }
  return out;
}

/* 段落尾部的「关联」按钮：点击定位到列表里的对应卡片（委托在 js/lens.js） */
function appendDigestRefs(p, refs) {
  const wrap = document.createElement("span");
  wrap.className = "digest-refs";
  refs.forEach((id) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "digest-ref";
    b.setAttribute("data-id", String(id));
    b.textContent = "关联";
    b.title = "定位到这条新闻";
    b.setAttribute("aria-label", "定位到关联新闻卡片");
    wrap.appendChild(b);
  });
  p.appendChild(wrap);
}

/* 概览的 AIGC 标识：仅当 mode=llm 且 aigc 字段齐全时显示（模板生成的概览不标 AI） */
function applyDigestBadge(d) {
  const head = document.querySelector("#digest .digest-head");
  if (!head) return;
  const old = head.querySelector(".aigc-digest");
  if (old) old.remove();
  if (!d || d.mode !== "llm" || !d.aigc || typeof d.aigc !== "object") return;
  const det = document.createElement("details");
  det.className = "aigc-digest";
  const sum = document.createElement("summary");
  sum.textContent = "AI 生成";
  det.appendChild(sum);
  const box = document.createElement("div");
  box.className = "aigc-digest-box";
  [["模型", d.aigc.model], ["提示词", d.aigc.prompt_version], ["生成时间", fmtBeijing(d.aigc.generated_at)]]
    .forEach(([k, v]) => {
      if (!nonEmptyStr(v)) return;
      const row = document.createElement("span");
      row.className = "aigc-digest-row";
      row.textContent = k + "：" + v;
      box.appendChild(row);
    });
  det.appendChild(box);
  head.appendChild(det);
}

/* 领域小结文字：兼容 { "分类": "…" } 与 [{ category, text }] 两种结构 */
function digestSectionText(d, cat) {
  if (!d) return "";
  const s = d.sections;
  if (Array.isArray(s)) {
    const en = Object.keys(CAT_EN2ZH).find((k) => CAT_EN2ZH[k] === cat);
    const hit = s.find((x) => x && (x.category === cat || x.category === en));
    return hit && nonEmptyStr(hit.text) ? hit.text.trim() : "";
  }
  if (s && typeof s === "object") {
    const t = s[cat];
    return nonEmptyStr(t) ? t.trim() : "";
  }
  return "";
}

/* 任务 A11 · 统一撤下概览（降级共用出口）
   ------------------------------------------------------------
   概览只负责锦上添花。凡是"拿不到内容"，都走这里：
   整块 hidden、清空段落、复位折叠态、清空时间戳、丢弃 currentDigest。
   不渲染任何占位框，也不留 loading 文案 —— 页面直接从下一块开始。
   每一步都单独判空，DOM 结构异常也不会抛。 */
function hideDigest() {
  const sec = document.getElementById("digest");
  const body = document.getElementById("digest-body");
  const toggle = document.getElementById("digest-toggle");
  const dateEl = document.getElementById("digest-date");

  if (sec) sec.hidden = true;
  if (body) {
    body.innerHTML = "";
    body.classList.add("is-collapsed");
    body.classList.remove("is-expanded");
  }
  if (toggle) {
    toggle.hidden = true;
    toggle.textContent = "展开全文";
    toggle.setAttribute("aria-expanded", "false");
  }
  if (dateEl) dateEl.textContent = "";
  const badge = document.querySelector("#digest .digest-head .aigc-digest");
  if (badge) badge.remove();
  currentDigest = null;
}

/* 任务 A10 · 切期瞬间先撤下旧概览
   ------------------------------------------------------------
   fetch 是异步的，如果不先撤，切到新一期后会有几十毫秒仍在显示
   上一期的段落与时间戳，配着本期的新闻标题 —— 属于内容错配，
   比短暂留白严重得多。这里只做"撤下"，不做任何占位框。
   命中缓存时不需要撤：调用方紧接着会同步换上正确内容，不会闪。 */
function beginDigestLoad(dateKey) {
  const url = digestUrl(dateKey);
  if (digestCache.has(url)) return false;

  hideDigest();
  // 领域小卡的小结文字来自概览，hideDigest 已清空 currentDigest，
  // 这里立刻用本期新闻重算，避免"新期条数 + 旧期领域小结"错配。
  try {
    renderDomainCards();
  } catch (e) {
    console.warn("[概览] 领域卡重算失败（已忽略）：", e && e.message);
  }
  return true;
}

async function loadDigest(dateKey) {
  const token = ++digestToken;      // 竞态令牌：快速切期时只认最后一次
  const url = digestUrl(dateKey);

  // V3.0 索引里 has_digest 为 false 时直接跳过，不去打必然 404 的请求
  const meta = archiveMeta.get(String(dateKey || "").slice(0, 10));
  if (meta && meta.has_digest === false && dateKey !== baseNewsDate) {
    digestCache.set(url, null);
    applyDigest(null);
    return;
  }

  // 缓存命中：同步切换，不走网络，也不会闪
  if (digestCache.has(url)) {
    if (token === digestToken) applyDigest(digestCache.get(url));
    return;
  }

  // 撤下旧内容也不能连累调用方：万一 DOM 缺失之类，吞掉继续拉数据
  try {
    beginDigestLoad(dateKey);
  } catch (e) {
    console.warn("[概览] 撤下旧内容时出错（已忽略）：", e && e.message);
  }

  // 超时保护：网络半开时 fetch 可能长时间挂起，不能让它无限等
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, DIGEST_TIMEOUT_MS) : null;

  try {
    const opts = { cache: "no-store" };
    if (ctrl) opts.signal = ctrl.signal;
    const res = await fetch(url, opts);

    // 404 = 这一期确实没有概览（早期数据），属于正常情况，可以长期记住
    if (res.status === 404) {
      digestCache.set(url, null);
      if (token === digestToken) applyDigest(null);
      return;
    }
    if (!res.ok) throw new Error("HTTP " + res.status);

    const d = await res.json();
    // 期次自检：防止服务器残留的旧概览被当成当期内容
    const got = String((d && d.date) || "").slice(0, 10);
    const want = String(dateKey || "").slice(0, 10);
    const matched = got && want ? got === want : true;
    if (!matched) {
      console.warn("[概览] 期次不符，已忽略：" + url + "（文件 date=" + got + "，当期=" + want + "）");
    }
    digestCache.set(url, matched ? d : null);
    if (token === digestToken) applyDigest(matched ? d : null);
  } catch (e) {
    // 网络抖动 / 超时 / JSON 解析失败属于临时故障：不写缓存，
    // 下次切期或刷新还能重新尝试，不能把一次失败永久钉成"没有概览"
    const timeout = e && (e.name === "AbortError" || /abort/i.test(String(e.message)));
    console.warn(
      timeout ? "[概览] 请求超时（" + DIGEST_TIMEOUT_MS + "ms），已降级隐藏：" + url
              : "[概览] 读取失败（不缓存，可重试）：" + url,
      (e && e.message) || ""
    );
    if (token === digestToken) applyDigest(null);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* 渲染概览。任何异常都在这里收口：
   概览坏了只影响它自己，绝不能冒泡到 loadDigest / applyDayData。 */
function applyDigest(d) {
  try {
    const sec = document.getElementById("digest");
    const body = document.getElementById("digest-body");
    const toggle = document.getElementById("digest-toggle");
    const dateEl = document.getElementById("digest-date");
    if (!sec || !body) return;

    const paras = digestParagraphItems(d);
    if (!paras.length) {
      hideDigest();              // 空内容 / 字段缺失 → 整块不渲染
      renderDomainCards();       // 领域卡只靠新闻，照样要出
      return;
    }

    currentDigest = d || null;   // 领域小卡的小结文字要用它

    body.innerHTML = "";
    paras.forEach((it) => {
      const p = document.createElement("p");
      p.textContent = it.text;        // 纯文本写入，天然免疫 HTML 注入
      if (it.refs && it.refs.length) appendDigestRefs(p, it.refs);
      body.appendChild(p);
    });
    if (dateEl) {
      // A-8：概览与列表若不同期（updated_at 不等），给出提示而不是硬拼在一起
      const stale = !!(d && d.updated_at && currentNewsUpdatedAt &&
        String(d.updated_at) !== String(currentNewsUpdatedAt));
      const t = fmtBeijing(d && (d.generated_at || d.updated_at));
      dateEl.textContent = stale
        ? "数据更新中 · 概览与列表非同一期"
        : (t ? "更新 " + t : "");
      dateEl.classList.toggle("is-stale", stale);
    }
    body.classList.add("is-collapsed");
    body.classList.remove("is-expanded");
    if (toggle) {
      toggle.textContent = "展开全文";
      toggle.setAttribute("aria-expanded", "false");
      toggle.hidden = true;
    }
    sec.hidden = false;
    applyDigestBadge(d);         // mode=llm 且有 aigc 时才出现「AI 生成」
    renderDomainCards();         // 概览就位后再渲染领域卡，小结文字一次到位不闪

    // 折叠生效后才有真实高度；等一帧再判断是否溢出
    requestAnimationFrame(() => {
      try { updateDigestToggle(); } catch (_) {}
    });
    // 字体加载完行高会变，再校准一次（首次访问常见）
    if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
      document.fonts.ready.then(() => {
        try { updateDigestToggle(); } catch (_) {}
      }).catch(() => {});
    }
  } catch (e) {
    // 兜底：渲染阶段出错就整体撤下，界面上不留半成品
    console.warn("[概览] 渲染失败，已降级隐藏：", e && e.message);
    try { hideDigest(); } catch (_) {}
    try { renderDomainCards(); } catch (_) {}
  }
}

/* 折叠态下量一次真实高度：临时解除钳制 → 量 → 立刻恢复，同一帧完成不会闪 */
function updateDigestToggle() {
  const sec = document.getElementById("digest");
  const body = document.getElementById("digest-body");
  const toggle = document.getElementById("digest-toggle");
  if (!sec || !body || !toggle || sec.hidden) return;

  if (body.classList.contains("is-expanded")) {
    toggle.hidden = false;
    toggle.textContent = "收起";
    toggle.setAttribute("aria-expanded", "true");
    return;
  }

  body.classList.remove("is-collapsed");
  const full = body.scrollHeight;
  body.classList.add("is-collapsed");
  const clamped = body.clientHeight;
  const overflow = full - clamped > 2;

  toggle.hidden = !overflow;
  if (!overflow) toggle.setAttribute("aria-expanded", "false");
}

function bindDigest() {
  const toggle = document.getElementById("digest-toggle");
  const body = document.getElementById("digest-body");
  if (!toggle || !body || toggle.dataset.bound) return;
  toggle.dataset.bound = "1";

  toggle.addEventListener("click", () => {
    const expanded = body.classList.toggle("is-expanded");
    body.classList.toggle("is-collapsed", !expanded);
    toggle.textContent = expanded ? "收起" : "展开全文";
    toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    if (!expanded) updateDigestToggle();
  });

  // 窗口变宽变窄会改变行数，重新判断按钮是否还需要
  let rt = null;
  window.addEventListener("resize", () => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      if (body.classList.contains("is-collapsed")) updateDigestToggle();
    }, 150);
  });
}

/* ============================================================
   任务 A9 · 领域小结卡片
   ------------------------------------------------------------
   内容来源全部是已有数据，不编：
     · 条数     ← allNews 里该分类的条数
     · 最热标题 ← 该分类 score 最高的一条
     · 一句小结 ← 概览的 sections[分类]；缺失时退回该条目的 summary；
                  两者都没有就不写这一行（宁可留白，不凑版面）
   点击 = 设为该领域筛选（顺手清掉国家/来源/时间/搜索，避免交集为空）+ 滚到列表。
   ============================================================ */
const DOMAIN_LIST = ["地缘冲突", "国际政治", "金融市场"];

function domainTopItem(items) {
  let top = null;
  items.forEach((n) => {
    if (!top || (n.score || 0) > (top.score || 0)) top = n;
  });
  return top;
}

function domainNote(cat, top) {
  const t = digestSectionText(currentDigest, cat);
  if (t) return t;
  if (top && typeof top.summary === "string" && top.summary.trim()) return top.summary.trim();
  return "";
}

function renderDomainCards() {
  const box = document.getElementById("domain-cards");
  if (!box) return;
  if (!allNews.length) {           // 数据没到（加载中/失败）就不占版面
    box.hidden = true;
    box.innerHTML = "";
    return;
  }

  const frag = document.createDocumentFragment();
  DOMAIN_LIST.forEach((cat) => {
    const items = allNews.filter((n) => n.category === cat);
    const top = domainTopItem(items);

    const card = document.createElement("button");
    card.type = "button";
    card.className = "dc";
    card.dataset.cat = cat;

    const head = document.createElement("span");
    head.className = "dc-head";
    const dot = document.createElement("i");
    dot.className = "dc-dot";
    const name = document.createElement("span");
    name.className = "dc-cat";
    name.textContent = cat;
    const count = document.createElement("span");
    count.className = "dc-count";
    if (items.length) {
      const num = document.createElement("em");
      num.textContent = String(items.length);
      count.append(num, document.createTextNode(" 条"));
    } else {
      count.textContent = "0 条";
    }
    head.append(dot, name, count);

    const title = document.createElement("span");
    title.className = "dc-top";
    title.textContent = top ? (top.title_zh || top.title) : "本期暂未收录";

    card.append(head, title);

    // 空领域不写小结：0 条还配一句领域判断，等于自相矛盾
    const note = items.length ? domainNote(cat, top) : "";
    if (note) {
      const p = document.createElement("span");
      p.className = "dc-note";
      p.textContent = note;      // 纯文本，避免把源数据当 HTML 解释
      card.appendChild(p);
    }

    if (items.length) {
      card.title = "只看" + cat + " · 共 " + items.length + " 条";
      card.addEventListener("click", () => gotoCategory(cat));
    } else {
      card.classList.add("is-empty");
      card.disabled = true;
    }
    frag.appendChild(card);
  });

  box.innerHTML = "";
  box.appendChild(frag);
  box.hidden = false;
  syncDomainActive();
}

/* 当前筛选正好停在这一领域时，给对应卡一个位置提示（不重建 DOM） */
function syncDomainActive() {
  const box = document.getElementById("domain-cards");
  if (!box || box.hidden) return;
  box.querySelectorAll(".dc").forEach((c) => {
    c.classList.toggle("is-active", c.dataset.cat === currentFilter && !c.disabled);
  });
}

/* 摘要 → 明细：设为该领域 + 滚到列表（顺带把筛选条送回视野） */
function gotoCategory(cat) {
  currentFilter = cat;
  currentCountry = "all";
  currentSource = "all";
  currentHours = "all";

  document.querySelectorAll(".filter-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.category === cat));
  document.querySelectorAll(".time-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.hours === "all"));
  const c = document.getElementById("facet-country");
  const s = document.getElementById("facet-source");
  if (c) c.value = "all";
  if (s) s.value = "all";

  applyView();
  suppressNarration();     // 这次滚动由我们发起，别再让叙事去飞地图

  const panel = document.querySelector(".news-panel");
  if (!panel) return;
  const y = panel.getBoundingClientRect().top + window.scrollY - 10;
  window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
}

/* ---------- 报头日期 / 期号 / 更新时间 ---------- */
function renderHeadDate(dateObj) {
  const now = dateObj instanceof Date && !isNaN(dateObj) ? dateObj : new Date();
  const week = ["日", "一", "二", "三", "四", "五", "六"][now.getDay()];
  const y = now.getFullYear(), m = pad(now.getMonth() + 1), d = pad(now.getDate());
  document.getElementById("today-date").textContent =
    y + " 年 " + m + " 月 " + d + " 日 · 星期" + week;
  // 期号 = 距当年 1 月 1 日的天数，简单稳定的编号规则
  const days = Math.floor((now - new Date(y, 0, 1)) / 86400000) + 1;
  document.getElementById("issue-no").textContent = y + String(days).padStart(3, "0");
}
function renderUpdateTime(iso) {
  const t = fmtBeijing(iso);
  document.getElementById("update-time").textContent =
    "数据更新 " + (t ? t + "（北京时间）" : "未知");
}
function pad(n) { return String(n).padStart(2, "0"); }

/* ============================================================
   日期回溯（往期归档）
   协议：
     data/archive/index.json      → { "dates": ["2026-10-12", "2026-10-11", ...] }
     data/archive/<date>.json     → 与 data/news.json 同结构
   规则：默认显示最新一天；归档可能只有几天，缺失/为空时优雅降级为"当日"。
   ============================================================ */
let archiveDates = [];        // 可用日期（倒序）
let archiveMeta = new Map();  // 日期 → { count, generated_at, has_digest }（V3.0 索引是对象数组）
let archiveToken = 0;         // 竞态令牌：连续切换时只接受最后一次

function fmtDateCN(dateStr) {
  const p = String(dateStr || "").split("-");
  return p.length === 3 ? p[0] + " 年 " + Number(p[1]) + " 月 " + Number(p[2]) + " 日" : String(dateStr || "");
}

/* 加载遮罩：切换日期时给出明确"正在加载"状态 */
function setArchiveLoading(on, text) {
  const box = document.getElementById("archive-loading");
  const txt = document.getElementById("archive-loading-text");
  const sel = document.getElementById("archive-date");
  if (txt && text) txt.textContent = text;
  if (box) box.hidden = !on;
  if (sel) sel.disabled = on;
  document.body.classList.toggle("archive-busy", on);
}

async function initArchive() {
  const sel = document.getElementById("archive-date");
  const hint = document.getElementById("archive-hint");
  let idx;
  try {
    const res = await fetch(dataUrl("data/archive/index.json"), { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    idx = await res.json();
  } catch (e) {
    // 归档尚未上线：不影响当日报纸，选择器禁用并说明
    if (hint) hint.textContent = "暂无往期归档";
    if (sel) sel.disabled = true;
    return;
  }
  archiveMeta = new Map();
  const rawDates = Array.isArray(idx.dates) ? idx.dates : [];
  const keys = [];
  rawDates.forEach((d) => {
    // 兼容两种写法：["2026-10-20"] 与 [{ date, count, has_digest }]
    const key = typeof d === "string" ? d : (d && d.date ? String(d.date) : "");
    if (!/^\d{4}-\d{2}-\d{2}([-#][A-Za-z0-9]{1,8})?$/.test(key)) return;
    if (d && typeof d === "object") archiveMeta.set(key, d);
    keys.push(key);
  });
  archiveDates = [...new Set(keys)].sort().reverse();
  if (!archiveDates.length) {
    if (hint) hint.textContent = "暂无往期归档";
    if (sel) sel.disabled = true;
    return;
  }
  renderArchiveOptions();
  if (sel) sel.addEventListener("change", () => loadDay(sel.value));
  if (hint) hint.textContent = "共 " + archiveDates.length + " 期可回溯";
  // 默认显示最新一天（与当前已加载数据不同才重新拉取）
  if (archiveDates[0] !== currentDateStr) {
    loadDay(archiveDates[0]);
  } else {
    // 首屏 news.json 就是最新一期（与归档最新同日），不走 loadDay，
    // 但热度变化榜仍需据此计算，否则整块永远不会显示
    refreshHeatDelta().catch((e) => console.warn("[热度变化] 计算失败：", e && e.message));
  }
}

/* 
/* 期次感知文案：看最新一期叫「今日」，回溯历史日期叫「当日」，
   避免「今日概览/今日热点/今日焦点」在往期报纸上误导读者 */
function isLatestDay() {
  return !!currentDateStr && currentDateStr === (beijingDay(new Date().toISOString()) || "");
}
function todayWord() { return isLatestDay() ? "今日" : "当日"; }
function syncDayLabels() {
  var w = todayWord();
  var set = function (id, txt) {
    var el = document.getElementById(id);
    if (el) el.textContent = txt;
  };
  set("digest-title", w + "概览");
  set("hot-rank-title", w + "热点 · 热度排行");
  set("news-panel-title", w + "要闻");
}

/* ---------- 期次标签：2026-10-12 → 10-12；2026-10-12-pm → 10-12 PM（同一天多班次） */
function periodLabel(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[-#]([A-Za-z0-9]{1,8}))?$/.exec(String(key || ""));
  if (!m) return String(key || "—");
  return m[2] + "-" + m[3] + (m[4] ? " " + m[4].toUpperCase() : "");
}

/* 选择器里显示完整日期 + 班次后缀，避免跨年时"10-12"有歧义 */
function periodFullLabel(key) {
  const s = String(key || "");
  const m = /^(\d{4}-\d{2}-\d{2})(?:[-#]([A-Za-z0-9]{1,8}))?$/.exec(s);
  return m && m[2] ? m[1] + " " + m[2].toUpperCase() : s;
}

function renderArchiveOptions() {
  const sel = document.getElementById("archive-date");
  if (!sel) return;
  sel.innerHTML = "";
  archiveDates.forEach((d, i) => {
    const o = document.createElement("option");
    o.value = d;
    o.textContent = periodFullLabel(d) + (i === 0 ? "（最新）" : "");
    sel.appendChild(o);
  });
  sel.value = currentDateStr && archiveDates.indexOf(currentDateStr) !== -1
    ? currentDateStr : archiveDates[0];
}

/* 切换到某一天：加载 → 应用 → 复位所有筛选（避免沿用上一日的国家/来源导致空列表） */
async function loadDay(date) {
  if (!date) return;
  // 方向一：切期即收起对照抽屉与对话面板（不归还焦点，避免打断日期选择器）
  if (window.WpdLens) window.WpdLens.close(true);
  if (window.WpdChat) window.WpdChat.close(true);
  const token = ++archiveToken;
  setArchiveLoading(true, "正在加载 " + fmtDateCN(date) + " 的报纸…");
  try {
    const res = await fetch(dataUrl("data/archive/" + date + ".json"), { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    if (token !== archiveToken) return;        // 已有更新的请求，丢弃本次结果
    applyDayData(date, data);
    setArchiveLoading(false);
  } catch (err) {
    if (token !== archiveToken) return;
    setArchiveLoading(true, "加载失败：" + err.message + "（该日期可能尚未归档）");
    setTimeout(() => {
      setArchiveLoading(false);
      const sel = document.getElementById("archive-date");
      if (sel) sel.value = currentDateStr || archiveDates[0] || "";
    }, 2200);
  }
}

/* 应用某日数据：换数据 → 重置筛选 → 重渲染全部视图 */
function applyDayData(date, data) {
  allNews = normalizeNewsList(data.news).slice(0, 20);
  const iso = data.updated_at || (allNews[0] && allNews[0].published_at) || date + "T00:00:00";
  timeAnchor = new Date(iso);
  currentNewsUpdatedAt = data.updated_at || "";
  currentDateStr = date;

  // 报头换成该期日期（用当天正午构造，避免时区偏移）
  renderHeadDate(new Date(date + "T12:00:00"));
  renderUpdateTime(data.updated_at || iso);

  // 复位筛选条件（国家/来源/时间/搜索词与上一天强相关）
  currentFilter = "全部";
  currentCountry = "all";
  currentSource = "all";
  currentHours = "all";
  document.querySelectorAll(".filter-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.category === "全部"));
  document.querySelectorAll(".time-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.hours === "all"));

  syncDayLabels();   // 「今日/当日」标题跟随期次

  // 重渲染：热点排行、区域条、筛选选项、列表 + 地图（applyView 内含自动取景）
  clearRegionFocus();
  renderHotRank();
  renderRegionBar();
  renderFacets();
  applyView();

  const sel = document.getElementById("archive-date");
  if (sel) sel.value = date;

  // 换期后重算热度变化榜（上一期随之变化，不能沿用缓存里的旧期次）
  refreshHeatDelta().catch((e) => console.warn("[热度变化] 计算失败：", e && e.message));
  // 概览跟着期次走：往期若无 <日期>-digest.json，整块自动隐藏
  loadDigest(date).catch((e) =>
    console.warn("[概览] 未预期异常（已忽略，不影响正文）：", e && e.message));

  // 方向一 WP5：换期后重读当期 lens；缺失的期次只隐藏「对照」入口（T20）
  if (window.WpdLens) window.WpdLens.load(date);
}

/* ============================================================
   任务 A6 · 热度变化榜（P2）
   ------------------------------------------------------------
   数据事实：归档条目的 id 带日期前缀（20261012-001），跨天天然不重叠。
   所以不能只用 id 对齐，这里做四级兜底匹配，逐级一对一消费：
     ① id 相同                 → 同一天两个班次、或未来 id 改为稳定哈希
     ② 规范化 url 相同         → 同一篇报道被连续两期收录
     ③ 规范化标题完全相同      → 同一事件换来源
     ④ 同分类 + 标题字符 bigram 相似度 ≥ 0.82 → 标题有微调（"…行程" / "…行程安排"）
   只比较两期都出现的同一事件；只在一期出现的记为"新增 / 未延续"，
   不参与差值计算 —— 否则新出现的新闻会被误读成"热度暴涨"。
   ============================================================ */
const HD_TOP_N = 3;        // 每栏最多显示条数
const HD_SIM_MIN = 0.82;   // 模糊对齐阈值
const HD_TITLE_MIN = 8;    // 标题过短不做模糊对齐，避免误配

let heatDeltaToken = 0;                // 竞态令牌：快速切期时只接受最后一次
const heatDeltaCache = new Map();      // "上一期|当期" → 计算结果

/* 标题归一化：去掉开头的 [示例数据]、【独家】（…） 这类标签，再抹平标点空白与大小写 */
function normalizeTitle(s) {
  return String(s || "")
    .replace(/^\s*[\[【（(][^\]】）)]{0,14}[\]】）)]\s*/, "")
    .replace(/[\s\p{P}\p{S}]/gu, "")
    .toLowerCase();
}

/* url 归一化：只留 host + path，去掉协议、www、查询串、末尾斜杠 */
function normalizeUrl(u) {
  const raw = String(u || "").trim();
  if (!raw) return "";
  try {
    const x = new URL(raw, location.href);
    if (x.protocol !== "http:" && x.protocol !== "https:") return "";
    return (x.hostname.replace(/^www\./, "") + x.pathname.replace(/\/+$/, "")).toLowerCase();
  } catch (e) {
    return "";
  }
}

function bigramSet(s) {
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

/* 字符 bigram Jaccard 相似度：0~1，对中文标题的轻微改写比较稳 */
function titleSimilarity(a, b) {
  const A = bigramSet(a);
  const B = bigramSet(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  A.forEach((g) => { if (B.has(g)) inter++; });
  return inter / (A.size + B.size - inter);
}

/* 两期对齐：返回 { pairs, added, dropped } */
function alignPeriods(fromItems, toItems) {
  const takenFrom = new Set();   // 已配对的上一期条目对象
  const takenTo = new Set();
  const pairs = [];

  const keysOf = (n) => ({
    id: String(n.id || ""),
    url: normalizeUrl(n.url),
    title: normalizeTitle(n.title_zh || n.title),
  });

  const bind = (fr, to) => {
    takenFrom.add(fr);
    takenTo.add(to);
    pairs.push({ from: fr, to: to });
  };

  /* ① id */
  const fromById = new Map();
  fromItems.forEach((n) => {
    const k = keysOf(n).id;
    if (k && !fromById.has(k)) fromById.set(k, n);
  });
  toItems.forEach((to) => {
    if (takenTo.has(to)) return;
    const k = keysOf(to).id;
    const fr = k ? fromById.get(k) : null;
    if (fr && !takenFrom.has(fr)) bind(fr, to);
  });

  /* ② url */
  const fromByUrl = new Map();
  fromItems.forEach((n) => {
    const k = keysOf(n).url;
    if (k && !fromByUrl.has(k)) fromByUrl.set(k, n);
  });
  toItems.forEach((to) => {
    if (takenTo.has(to)) return;
    const k = keysOf(to).url;
    const fr = k ? fromByUrl.get(k) : null;
    if (fr && !takenFrom.has(fr)) bind(fr, to);
  });

  /* ③ 标题完全一致 */
  const fromByTitle = new Map();
  fromItems.forEach((n) => {
    const k = keysOf(n).title;
    if (k.length >= HD_TITLE_MIN && !fromByTitle.has(k)) fromByTitle.set(k, n);
  });
  toItems.forEach((to) => {
    if (takenTo.has(to)) return;
    const k = keysOf(to).title;
    const fr = k.length >= HD_TITLE_MIN ? fromByTitle.get(k) : null;
    if (fr && !takenFrom.has(fr)) bind(fr, to);
  });

  /* ④ 同分类模糊匹配：先算全部候选，按相似度降序贪心，避免"先到先得"错配 */
  const cands = [];
  toItems.forEach((to) => {
    if (takenTo.has(to)) return;
    const toTitle = keysOf(to).title;
    if (toTitle.length < HD_TITLE_MIN) return;
    fromItems.forEach((fr) => {
      if (takenFrom.has(fr)) return;
      if (String(fr.category || "") !== String(to.category || "")) return;
      const fromTitle = keysOf(fr).title;
      if (fromTitle.length < HD_TITLE_MIN) return;
      const sim = titleSimilarity(toTitle, fromTitle);
      if (sim >= HD_SIM_MIN) cands.push({ from: fr, to: to, sim: sim });
    });
  });
  cands.sort((a, b) => b.sim - a.sim).forEach((c) => {
    if (takenTo.has(c.to) || takenFrom.has(c.from)) return;
    bind(c.from, c.to);
  });

  return {
    pairs: pairs,
    added: toItems.filter((n) => !takenTo.has(n)).length,
    dropped: fromItems.filter((n) => !takenFrom.has(n)).length,
  };
}

/* 计算差值：delta = 后一期 - 前一期（保留 1 位小数，避免浮点尾差） */
function computeHeatDelta(fromItems, toItems) {
  const aligned = alignPeriods(fromItems, toItems);
  const rows = [];
  aligned.pairs.forEach((p) => {
    const a = p.from.score;
    const b = p.to.score;
    if (typeof a !== "number" || typeof b !== "number") return;
    const delta = Math.round((b - a) * 10) / 10;
    if (delta === 0) return;   // 热度没变，不进榜
    rows.push({ id: p.to.id, title: p.to.title_zh || p.to.title, from: a, to: b, delta: delta });
  });
  // 同分值：当期热度更高的排前面
  const up = rows.filter((r) => r.delta > 0).sort((x, y) => y.delta - x.delta || y.to - x.to);
  const down = rows.filter((r) => r.delta < 0).sort((x, y) => x.delta - y.delta || y.to - x.to);
  return {
    up: up.slice(0, HD_TOP_N),
    down: down.slice(0, HD_TOP_N),
    upTotal: up.length,
    downTotal: down.length,
    compared: aligned.pairs.length,
    added: aligned.added,
    dropped: aligned.dropped,
  };
}

/* 上一期：archiveDates 为倒序，取当前期的下一个下标（即更早一期） */
function prevPeriodKey(key) {
  const i = archiveDates.indexOf(key);
  if (i === -1) return archiveDates[0] || null;
  return i + 1 < archiveDates.length ? archiveDates[i + 1] : null;
}

/* 加载态：先占住位置，避免区块突然弹出把页面顶一下 */
function setHeatDeltaLoading(on) {
  const box = document.getElementById("heat-delta");
  const body = document.getElementById("hd-body");
  const emptyEl = document.getElementById("hd-empty");
  const noteEl = document.getElementById("hd-note");
  const periodEl = document.getElementById("hd-period");
  if (!box || !on) return;
  box.hidden = false;
  if (body) body.hidden = true;
  if (emptyEl) { emptyEl.hidden = false; emptyEl.textContent = "正在与上一期对齐并计算热度差值…"; }
  if (noteEl) noteEl.textContent = "";
  if (periodEl) periodEl.textContent = "对比中…";
}

/* 无可比数据时的整块说明（不显示左右两栏） */
function renderHeatDeltaNotice(text, periodText) {
  const box = document.getElementById("heat-delta");
  const body = document.getElementById("hd-body");
  const emptyEl = document.getElementById("hd-empty");
  const noteEl = document.getElementById("hd-note");
  const periodEl = document.getElementById("hd-period");
  if (!box) return;
  box.hidden = false;
  if (body) body.hidden = true;
  if (periodEl) periodEl.textContent = periodText || "—";
  if (emptyEl) { emptyEl.hidden = false; emptyEl.textContent = text; }
  if (noteEl) noteEl.textContent = "";
}

function renderDeltaColumn(ol, rows, dir, emptyText) {
  if (!ol) return;
  ol.innerHTML = "";
  if (!rows.length) {
    const li = document.createElement("li");
    li.className = "hd-col-empty";
    li.textContent = emptyText;
    ol.appendChild(li);
    return;
  }
  rows.forEach((r) => {
    const li = document.createElement("li");
    li.dataset.id = String(r.id);

    const d = document.createElement("span");
    d.className = "hd-delta " + dir;
    d.textContent = (r.delta > 0 ? "+" : "−") + Math.abs(r.delta).toFixed(1);

    const t = document.createElement("span");
    t.className = "hd-title";
    t.textContent = r.title;      // textContent 自动防 XSS
    t.title = r.title;

    // 同时给出前后两期的绝对热度，避免只看差值看不出量级
    const s = document.createElement("span");
    s.className = "hd-score";
    s.textContent = r.from.toFixed(1) + " → " + r.to.toFixed(1);

    li.append(d, t, s);
    li.addEventListener("click", () => focusNews(r.id));
    ol.appendChild(li);
  });
}

function renderHeatDelta(view) {
  const box = document.getElementById("heat-delta");
  const periodEl = document.getElementById("hd-period");
  const body = document.getElementById("hd-body");
  const emptyEl = document.getElementById("hd-empty");
  const noteEl = document.getElementById("hd-note");
  if (!box) return;

  box.hidden = false;
  if (periodEl) {
    periodEl.innerHTML = "";
    const from = document.createElement("b");
    from.textContent = periodLabel(view.fromKey);
    const to = document.createElement("b");
    to.textContent = periodLabel(view.toKey);
    periodEl.append(from, document.createTextNode(" → "), to,
      document.createTextNode(" 两期对比"));
  }

  const hasAny = view.up.length || view.down.length;
  if (body) body.hidden = !hasAny;
  if (emptyEl) {
    emptyEl.hidden = !!hasAny;
    if (!hasAny) {
      emptyEl.textContent = view.compared === 0
        ? "两期之间没有可对齐的同一事件（本期新增 " + view.added + " 条 · 未延续 " + view.dropped + " 条），无法计算热度差值。"
        : "两期可对齐的 " + view.compared + " 条新闻热度均未变化。";
    }
  }

  renderDeltaColumn(document.getElementById("hd-up"), view.up, "up", "本期没有热度上升的同一事件");
  renderDeltaColumn(document.getElementById("hd-down"), view.down, "down", "本期没有热度下降的同一事件");

  if (noteEl) {
    noteEl.textContent =
      "差值为后一期减前一期（" + periodLabel(view.fromKey) + " → " + periodLabel(view.toKey) + "）；" +
      "只统计两期都出现的同一事件（" + view.compared + " 条），" +
      "新增 " + view.added + " 条、未延续 " + view.dropped + " 条不计入。非实时热度。";
  }
}

/* 主入口：当前展示期 vs 上一期 */
async function refreshHeatDelta() {
  const box = document.getElementById("heat-delta");
  if (!box) return;

  // 没有归档就没有对比基准，整块不显示（不占版面）
  if (!archiveDates.length) {
    box.hidden = true;
    return;
  }

  const toKey = currentDateStr || archiveDates[0] || null;
  const fromKey = toKey ? prevPeriodKey(toKey) : null;
  const token = ++heatDeltaToken;

  if (!toKey || !fromKey) {
    renderHeatDeltaNotice("这是目前最早的一期，没有更早的一期可对比。", periodLabel(toKey || ""));
    return;
  }

  const cacheKey = fromKey + "|" + toKey;
  let view = heatDeltaCache.get(cacheKey);

  if (!view) {
    setHeatDeltaLoading(true);
    try {
      const res = await fetch(dataUrl("data/archive/" + fromKey + ".json"), { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const prev = await res.json();
      if (token !== heatDeltaToken) return;      // 已切到别的期次，丢弃
      // 上一期同样走一遍 id 规整：两侧口径一致，数字 id / 缺失 id 都能对齐
      view = computeHeatDelta(normalizeNewsList(prev.news), allNews);
      view.fromKey = fromKey;
      view.toKey = toKey;
      heatDeltaCache.set(cacheKey, view);
    } catch (err) {
      if (token !== heatDeltaToken) return;
      // 降级：读不到上一期就隐藏本块，不影响当日报纸阅读
      box.hidden = true;
      console.warn("[热度变化] 无法读取上一期 " + fromKey + "：", err.message);
      return;
    }
  }
  if (token !== heatDeltaToken) return;
  renderHeatDelta(view);
}

/* ---------- 地图初始化（天地图：vec_w 底图 + cva_w 中文注记） ---------- */
function keyConfigured() {
  // 占位符未替换时返回 false，避免发出几百个必然失败的瓦片请求刷屏
  return TDT_KEY.length === 32 && !TDT_KEY.includes("请到");
}

function initMap() {
  map = L.map("map", {
    center: [25, 20],
    zoom: 2,
    minZoom: 2,
    maxZoom: 10,
    worldCopyJump: true,
  });
  if (keyConfigured()) {
    // 底图层（无文字），灰度滤镜后呈报纸纸张质感
    L.tileLayer("https://t{s}.tianditu.gov.cn/DataServer?T=vec_w&x={x}&y={y}&l={z}&tk=" + TDT_KEY, {
      subdomains: ["0", "1", "2", "3", "4", "5", "6", "7"],
      attribution: "&copy; 国家天地图 NASG",
    }).addTo(map);
    // 中文注记层：国家名 → 城市名随缩放分级显示，自带防重叠，命名符合国家标准
    L.tileLayer("https://t{s}.tianditu.gov.cn/DataServer?T=cva_w&x={x}&y={y}&l={z}&tk=" + TDT_KEY, {
      subdomains: ["0", "1", "2", "3", "4", "5", "6", "7"],
    }).addTo(map);
  } else {
    // key 未配置：米白纸底 + 顶部提示条，国家轮廓和交互照常可用
    const tip = document.createElement("div");
    tip.className = "key-tip";
    tip.innerHTML = "底图未显示：请在 js/app.js 顶部 TDT_KEY 填入天地图 key" +
      '（<a href="https://console.tianditu.gov.cn/api/key" target="_blank" rel="noopener">免费申请</a>）';
    document.querySelector(".map-wrap").appendChild(tip);
  }
  // 点地图空白处：收起pin住的国家面板（点国家/图标时国家层与 marker 会各自 stopPropagation）
  map.on("click", () => {
    if (document.getElementById("region-panel").dataset.pinned) {
      hideRegionPanel();
      clearRelatedNews();
    }
  });
  // 缩放后按新像素距离重算聚合（不再自动取景，防取景→缩放→取景循环）
  map.on("zoomend", () => {
    unpinNewsCard();
    renderMarkers(getVisibleNews(), false);
    if (currentRegionId) applyRegionEmphasis(currentRegionId); // 重放区域强调
  });
  // 返回全球视角
  // 返回全球视角：直接绑定 + 事件委托双保险（防止被其他层拦截）
  const homeBtn = document.getElementById("map-home");
  if (homeBtn) homeBtn.addEventListener("click", resetView);
  document.addEventListener("click", (e) => {
    const t = e.target && e.target.closest ? e.target.closest("#map-home") : null;
    if (t) resetView();
  }, true);
  initCountryLayer();
}

let lastResetAt = 0;

/* ---------- 返回全球：飞回当前所有新闻点恰好入镜的视角 ----------
   健壮性：任何异常都会把原因显示在地图上方的状态栏里（不再静默无反应）；
   若飞行被中断/未生效，1.3 秒后兜底强制设定视角。 */
function resetView() {
  if (Date.now() - lastResetAt < 300) return;   // 双重绑定去重
  lastResetAt = Date.now();
  const bar = document.getElementById("region-status");
  try {
    if (!map) throw new Error("地图尚未初始化");
    clearRegionFocus();          // 退出区域阅读，回到全球阅读
    // 用"当前可见新闻"的坐标取景（不依赖 markers，聚合状态下也准确）
    const pts = getVisibleNews()
      .filter((n) => n.lat != null && n.lng != null)
      .map((n) => [n.lat, n.lng]);

    let target;
    if (pts.length > 1) {
      target = L.latLngBounds(pts);
      map.flyToBounds(target, { padding: [40, 40], maxZoom: 4, duration: 1.1 });
    } else if (pts.length === 1) {
      target = L.latLngBounds([pts[0], pts[0]]);
      map.flyTo(pts[0], 4, { duration: 1.1 });
    } else {
      target = null;
      map.flyTo([25, 20], 2, { duration: 1.1 });
    }

    // 兜底：若 1.3 秒后视角没到目标位置（飞行被中断等），强制设定
    setTimeout(() => {
      try {
        const c = map.getCenter();
        const want = target ? target.getCenter() : L.latLng(25, 20);
        const dist = map.distance(c, want);              // 米
        const zoomDiff = Math.abs(map.getZoom() - (target ? map.getBoundsZoom(target, false) : 2));
        if (dist > 2000000 || zoomDiff > 2) {
          if (target) map.fitBounds(target, { padding: [40, 40], maxZoom: 4, animate: false });
          else map.setView([25, 20], 2, { animate: false });
        }
      } catch (e) { /* 兜底失败不打断 */ }
    }, 1300);

    // 明确反馈：状态栏短暂显示"已返回全球"
    if (bar) {
      updateRegionStatus(null, 0);
      bar.hidden = false;
      bar.textContent = "已返回全球视角 · " + pts.length + " 个事件点位";
      clearTimeout(resetView._t);
      resetView._t = setTimeout(() => { bar.hidden = true; bar.textContent = ""; }, 1700);
    }
  } catch (err) {
    // 把真实原因显示出来，便于定位，而不是点了没反应
    if (bar) {
      bar.hidden = false;
      bar.textContent = "返回全球失败：" + err.message;
    }
    console.error("返回全球失败：", err);
  }
}

/* ============================================================
   国家交互层（Interactive Editorial World Map 核心）
   数据：Natural Earth 公共领域边界（world-atlas TopoJSON，非瓦片）
   合规：台湾与中国合并显示；地名采用标准中文译名
   交互：悬停 → 墨色晕染高亮；持续悬停 0.9 秒 → 镜头平滑聚焦
         该国新闻点位放大强调 + 右侧列表关联高亮
   ============================================================ */
const COUNTRY_ZH = {
  "United States of America": "美国", "Japan": "日本", "Germany": "德国",
  "France": "法国", "Brazil": "巴西", "Russia": "俄罗斯", "China": "中国",
  "United Kingdom": "英国", "India": "印度", "Canada": "加拿大",
  "Australia": "澳大利亚", "Italy": "意大利", "Spain": "西班牙",
  "South Korea": "韩国", "North Korea": "朝鲜", "Indonesia": "印度尼西亚",
  "Mexico": "墨西哥", "Argentina": "阿根廷", "Saudi Arabia": "沙特阿拉伯",
  "Iran": "伊朗", "Iraq": "伊拉克", "Israel": "以色列", "Palestine": "巴勒斯坦",
  "Turkey": "土耳其", "Egypt": "埃及", "South Africa": "南非",
  "Nigeria": "尼日利亚", "Ukraine": "乌克兰", "Poland": "波兰",
  "Netherlands": "荷兰", "Belgium": "比利时", "Switzerland": "瑞士",
  "Sweden": "瑞典", "Norway": "挪威", "Finland": "芬兰", "Portugal": "葡萄牙",
  "Greece": "希腊", "Austria": "奥地利", "Czechia": "捷克", "Hungary": "匈牙利",
  "Romania": "罗马尼亚", "Thailand": "泰国", "Vietnam": "越南",
  "Philippines": "菲律宾", "Malaysia": "马来西亚", "Singapore": "新加坡",
  "Pakistan": "巴基斯坦", "Afghanistan": "阿富汗", "Syria": "叙利亚",
  "Lebanon": "黎巴嫩", "Jordan": "约旦", "Yemen": "也门",
  "United Arab Emirates": "阿联酋", "Qatar": "卡塔尔", "Kuwait": "科威特",
  "Libya": "利比亚", "Sudan": "苏丹", "Ethiopia": "埃塞俄比亚",
  "Kenya": "肯尼亚", "Morocco": "摩洛哥", "Algeria": "阿尔及利亚",
  "Colombia": "哥伦比亚", "Chile": "智利", "Peru": "秘鲁",
  "Venezuela": "委内瑞拉", "Cuba": "古巴", "Kazakhstan": "哈萨克斯坦",
  "Uzbekistan": "乌兹别克斯坦", "Mongolia": "蒙古", "New Zealand": "新西兰",
  "Myanmar": "缅甸", "Bangladesh": "孟加拉国", "Dem. Rep. Congo": "刚果（金）",
  "Congo": "刚果（布）", "Tanzania": "坦桑尼亚", "Serbia": "塞尔维亚",
  "Croatia": "克罗地亚", "Bosnia and Herz.": "波黑", "Slovakia": "斯洛伐克",
  "Bulgaria": "保加利亚", "Denmark": "丹麦", "Ireland": "爱尔兰",
  "Iceland": "冰岛", "Georgia": "格鲁吉亚", "Armenia": "亚美尼亚",
  "Azerbaijan": "阿塞拜疆", "Oman": "阿曼", "Somalia": "索马里",
  "Cambodia": "柬埔寨", "Laos": "老挝", "Nepal": "尼泊尔",
  "Sri Lanka": "斯里兰卡", "Estonia": "爱沙尼亚", "Latvia": "拉脱维亚",
  "Lithuania": "立陶宛", "Belarus": "白俄罗斯", "Slovenia": "斯洛文尼亚",
  "North Macedonia": "北马其顿", "Albania": "阿尔巴尼亚", "Taiwan": "中国台湾",
};
/* ============================================================
   区域聚焦模式：按真实国家边界并集聚焦（GeoJSON 成员国 → flyToBounds）
   新闻归属规则（结构化，不做文本猜测）：
   1) 有 country 字段（中文国名）→ 查成员表
   2) 无 country 但有 region 文本 → 匹配区域关键词
   3) 其余按坐标落在区域 bbox 内判定
   ============================================================ */
const REGIONS = [
  {
    id: "east-asia", zh: "东亚", label: "东亚地区",
    members: ["China", "Japan", "South Korea", "North Korea", "Mongolia"],
    zhNames: ["中国", "日本", "韩国", "朝鲜", "蒙古", "中国台湾"],
    keywords: ["东亚", "中国", "日本", "韩国", "朝鲜", "蒙古"],
    bbox: [18, 73, 53, 146],              // [南纬, 西经, 北纬, 东经]
  },
  {
    id: "europe", zh: "欧洲", label: "欧洲地区",
    members: ["Germany", "France", "United Kingdom", "Italy", "Spain", "Poland",
      "Ukraine", "Netherlands", "Belgium", "Sweden", "Norway", "Finland",
      "Switzerland", "Austria", "Czechia", "Czech Rep.", "Greece", "Portugal",
      "Romania", "Hungary", "Ireland", "Denmark", "Iceland", "Belarus",
      "Lithuania", "Latvia", "Estonia", "Bulgaria", "Serbia", "Croatia",
      "Slovakia", "Slovenia", "Albania", "Bosnia and Herz.", "North Macedonia"],
    zhNames: ["德国", "法国", "英国", "意大利", "西班牙", "波兰", "乌克兰",
      "荷兰", "比利时", "瑞典", "挪威", "芬兰", "瑞士", "奥地利", "希腊",
      "葡萄牙", "罗马尼亚", "匈牙利", "爱尔兰", "丹麦", "冰岛", "白俄罗斯",
      "捷克", "斯洛伐克", "保加利亚", "塞尔维亚", "克罗地亚", "斯洛文尼亚"],
    keywords: ["欧洲", "欧盟", "欧元区"],
    bbox: [34, -12, 71, 32],
  },
  {
    id: "middle-east", zh: "中东", label: "中东地区",
    members: ["Israel", "Turkey", "Iran", "Iraq", "Syria", "Lebanon", "Jordan",
      "Saudi Arabia", "Yemen", "Oman", "United Arab Emirates", "Qatar",
      "Kuwait", "Egypt", "Palestine"],
    zhNames: ["以色列", "土耳其", "伊朗", "伊拉克", "叙利亚", "黎巴嫩", "约旦",
      "沙特阿拉伯", "也门", "阿曼", "阿联酋", "卡塔尔", "科威特", "埃及",
      "巴勒斯坦"],
    keywords: ["中东", "海湾", "以色列", "伊朗", "叙利亚", "加沙", "黎巴嫩"],
    bbox: [12, 25, 42, 63],
  },
  {
    id: "north-america", zh: "北美", label: "北美地区",
    members: ["United States", "Canada", "Mexico", "Cuba", "Guatemala",
      "Panama", "Costa Rica", "Nicaragua", "Honduras", "Dominican Rep.",
      "Haiti", "Jamaica"],
    zhNames: ["美国", "加拿大", "墨西哥", "古巴", "危地马拉", "巴拿马",
      "哥斯达黎加", "尼加拉瓜", "洪都拉斯", "多米尼加", "海地", "牙买加"],
    keywords: ["北美", "美国", "加拿大", "墨西哥", "华盛顿", "纽约"],
    bbox: [7, -170, 72, -52],
  },
];

/* 新闻 → 区域归属（结构化匹配，优先 country 字段，其次坐标） */
function newsRegion(n) {
  for (const r of REGIONS) {
    if (n.country && r.zhNames.indexOf(n.country) !== -1) return r.id;
  }
  if (n.region) {
    for (const r of REGIONS) {
      if (r.keywords.some((k) => n.region.indexOf(k) !== -1)) return r.id;
    }
  }
  if (n.lat != null && n.lng != null) {
    for (const r of REGIONS) {
      const [s, w, north, e] = r.bbox;
      if (n.lat >= s && n.lat <= north && n.lng >= w && n.lng <= e) return r.id;
    }
  }
  return null;
}

function regionById(id) { return REGIONS.find((r) => r.id === id) || null; }

const FLY_MS = 850;         // 镜头平滑移动时长（ease-in-out）
let countryLayer = null;
let dwellTimer = null;      // 保留：用于取消历史悬停计时（悬停已不再触发飞行）
let outDebounce = null;     // 离开防抖：吸收同一国家多子多边形之间的 mouseout
let hoveredName = null;     // 当前悬停的国家名，用于判断"是否换了国家"
let focusing = false;       // 动画进行中：禁止新的聚焦请求，防止抖动
let lastFocusedName = null; // 同一目标不重复执行聚焦

/* ---------- 跨 180° 经线修复 ----------
   俄罗斯、斐济等图形的经度跨越 ±180，Leaflet 直接连线会画出横贯全图的直线。
   做法：把环的经度"展开"为连续值，再按 x<=180 / x>=-180 各裁一次，拆成东西两半。
   南极洲直接剔除（无新闻意义，且底边会形成一条横线）。 */
function ringNeedsRepair(ring) {
  for (let i = 1; i < ring.length; i++) {
    if (Math.abs(ring[i][0] - ring[i - 1][0]) > 180) return true;
  }
  return false;
}

function unwrapRing(ring) {
  const out = [[ring[0][0], ring[0][1]]];
  let offset = 0;
  for (let i = 1; i < ring.length; i++) {
    const d = ring[i][0] + offset - out[i - 1][0];
    if (d > 180) offset -= 360;
    else if (d < -180) offset += 360;
    out.push([ring[i][0] + offset, ring[i][1]]);
  }
  return out;
}

/* 半平面裁剪（Sutherland–Hodgman 简化版：只裁 x 方向） */
function clipLng(ring, bound, keepLess) {
  const inside = (p) => (keepLess ? p[0] <= bound : p[0] >= bound);
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const ain = inside(a), bin = inside(b);
    if (ain) out.push(a);
    if (ain !== bin) {
      const t = (bound - a[0]) / (b[0] - a[0]);
      out.push([bound, a[1] + t * (b[1] - a[1])]);
    }
  }
  return out;
}

function repairAntimeridian(feature) {
  const g = feature.geometry;
  if (!g) return [feature];
  const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
  let repaired = false;
  const outPolys = [];

  polys.forEach((poly) => {
    const ring = poly[0];
    if (!ringNeedsRepair(ring)) { outPolys.push(poly); return; }
    repaired = true;
    const un = unwrapRing(ring);
    // 主半区（先裁 ≤180 再裁 ≥ -180，兼容原始数据略微越界的点）
    const west = clipLng(clipLng(un, 180, true), -180, false);
    const east = clipLng(un.map((p) => [p[0] - 360, p[1]]), -180, false); // 跨到东侧的部分
    if (west.length >= 4) outPolys.push([west]);
    if (east.length >= 4) outPolys.push([east]);
  });

  if (!repaired) return [feature];
  return [{
    type: "Feature",
    properties: feature.properties,
    geometry: { type: "MultiPolygon", coordinates: outPolys },
  }];
}

async function initCountryLayer() {
  try {
    const res = await fetch("data/countries-110m.json");
    if (!res.ok) throw new Error("HTTP " + res.status);
    const topo = await res.json();
    let feats = topojson.feature(topo, topo.objects.countries).features
      .filter((f) => f.properties.name !== "Antarctica")   // 南极洲剔除：避免底边横线
      .flatMap(repairAntimeridian);                        // 跨 180° 的国家拆成东西两半

    // 合规：台湾与中国合并为一个图形显示
    const china = feats.find((f) => f.properties.name === "China");
    const taiwan = feats.find((f) => f.properties.name === "Taiwan");
    if (china && taiwan) {
      const toPolys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
      china.geometry = {
        type: "MultiPolygon",
        coordinates: toPolys(china.geometry).concat(toPolys(taiwan.geometry)),
      };
      feats = feats.filter((f) => f !== taiwan);
    }

    countryLayer = L.geoJSON(feats, {
      bubblingMouseEvents: false,
      style: {
        color: "#777777", weight: 0.7,          /* 地图边界 */
        fillColor: "#E8E5DB", fillOpacity: 0.55, /* 陆地浅灰米白 */
      },
      onEachFeature: (feature, layer) => {
        layer.bindTooltip(countryName(feature), {
          sticky: true, className: "np-tooltip", opacity: 1,
        });
        layer.on({
          mouseover: () => onCountryOver(feature, layer),
          mouseout: () => onCountryOut(feature, layer),
          // 点击国家直接进入该区域的简报（含每条新闻的原文入口）
          click: () => onCountryClick(feature, layer),
        });
      },
    }).addTo(map);

    // 立刻给国家层的 svg 打上 .country-layer：颜色由 CSS 变量控制，
    // 若等到第一次悬停才打类，深色模式下初屏陆地会沿用 Leaflet 内联的浅色
    countryLayerContainer();
  } catch (err) {
    // 边界数据不可用时地图和新闻功能照常，仅无国家悬停交互
    console.warn("国家交互层加载失败（不影响新闻功能）：", err.message);
  }
}

function countryName(feature) {
  const en = feature.properties.name || "";
  return COUNTRY_ZH[en] || en;
}

/* 点击国家：点开该区域简报。
   与悬停的区别——面板pin住不被 mouseout 清掉，用户才有时间点原文链接。
   注意不要把 clearRelatedNews 的清理逻辑复用进来，否则面板刚显示就被关掉。 */
function onCountryClick(feature, layer) {
  clearTimeout(outDebounce);
  clearTimeout(dwellTimer);
  unpinNewsCard();                       // 收起可能浮着的新闻卡，避免两层浮层打架
  focusCountry(feature, layer, { centerOnly: true }); // centerOnly：同一国家也重新居中
  keepRegionPanel(feature);
  // 点击后进入"阅读该区域"状态：状态栏给出口，也让悬停离场不再清掉面板
  const zh = countryName(feature);
  const n = allNews.filter((x) => {
    if (x.lat != null && x.lng != null) return pointInFeature(x.lng, x.lat, feature);
    return x.country === zh || x.country === (feature.properties.name || "");
  }).length;
  updateRegionStatus({ label: zh + "（点击选中）" }, n);
}

/* 悬停：只做视觉预览（描边/填充/相关新闻高亮），绝不移动镜头。
   用户明确要求"只有点击才放大居中"——悬停触发飞行会让整张地图乱跑，
   而且鼠标划过多个国家时镜头连续飞行，看不清也点不准。 */
function onCountryOver(feature, layer) {
  // 进入新国家前先取消"离开"防抖（防止子多边形切换误判为离开）
  clearTimeout(outDebounce);
  const name = feature.properties.name;
  if (name === hoveredName) return;   // 同一国家内子路径切换不算换目标
  hoveredName = name;

  const el = layer.getElement();
  if (el) el.classList.add("country-hover");
  countryLayerContainer()?.classList.add("countries-dimmed");
  clearTimeout(dwellTimer);
  // 预览：只更新相关新闻高亮与面板，不调用 focusCountry（不含镜头移动）
  setRelatedNews(feature);
  // 鼠标进入地图区域就停掉滚动叙事接管：否则悬停/滚动都会被叙事抢走镜头，
  // 用户会觉得"只是划过就自己放大了"，无法自己掌控视野。
  suppressNarration();
}

function focusCountry(feature, layer, opts) {
  const el = layer.getElement();
  if (el) el.classList.add("country-focus");
  // 相关新闻：图标强调 + 列表高亮 + 区域面板（无论是否飞行都更新）
  setRelatedNews(feature);

  // opts.centerOnly：点击时即使同一国家已经在焦点上，也要真实重新定位
  const force = !!(opts && opts.centerOnly);
  const name = countryName(feature);
  const b = layer.getBounds();
  if (!b.isValid()) return;
  if (!force && lastFocusedName === name) return; // 悬停：同一目标不重复聚焦
  lastFocusedName = name;

  focusing = true;
  /* 点击国家时的取景目标：优先"该国新闻点的分布范围"，其次才用国界。
     理由：国界是"国家有多大"，新闻点才是"用户想看清什么"。
     法国这种宽度 64° 的大国，装下国界只要 zoom 4.2，比全球视图(3)还大不了一级，
     看起来就像"点了没放大"；而按新闻点取景能真正落到城市/首都尺度。
     不用 flyToBounds：它在"当前视野比目标大"时会先缩小再放大（5→4.2→3.2→…→5），
     视觉上像镜头乱跑；这里直接算好目标缩放一次 flyTo 到位。 */
  const related = allNews.filter((n) => {
    if (n.lat == null || n.lng == null) return false;
    if (n.country && (n.country === countryName(feature) ||
        n.country === (feature.properties.name || ""))) return true;
    return pointInFeature(n.lng, n.lat, feature);
  });
  const pts = related.map((n) => [n.lat, n.lng]);
  const size = map.getSize();
  const pad = 70;
  let target, center;
  if (pts.length >= 1) {
    const pbox = L.latLngBounds(pts);
    center = pbox.getCenter();
    const latSpan = Math.max(pbox.getNorth() - pbox.getSouth(), 0.02);
    const lngSpan = Math.max(pbox.getEast() - pbox.getWest(), 0.02);
    const zLat = Math.log2((size.y - pad * 2) / (256 * (latSpan / 180) * 1.02));
    const zLng = Math.log2((size.x - pad * 2) * 360 / (256 * lngSpan));
    target = Math.min(zLat, zLng);
    // 单点（或多个点挤在一起）：按地点精度决定放多近
    const lv = geoLevelOf(related[0]);
    if (pts.length === 1 || latSpan < 0.6 && lngSpan < 0.6) {
      target = lv === "country" ? 5 : 7;
    }
    // 至少比"装下国界"更近一级，点击才像是"放大"
    const zFit = (() => {
      const lb = layer.getBounds();
      const ls = Math.max(lb.getNorth() - lb.getSouth(), 0.02);
      const lg = Math.max(lb.getEast() - lb.getWest(), 0.02);
      return Math.min(
        Math.log2((size.y - pad * 2) / (256 * (ls / 180) * 1.02)),
        Math.log2((size.x - pad * 2) * 360 / (256 * lg))
      );
    })();
    target = Math.max(target, zFit, force ? 4 : 3);
  } else {
    // 该国没有可定位新闻：退回国界取景
    const b2 = layer.getBounds();
    center = b2.getCenter();
    const ls = Math.max(b2.getNorth() - b2.getSouth(), 0.02);
    const lg = Math.max(b2.getEast() - b2.getWest(), 0.02);
    target = Math.max(
      Math.log2((size.y - pad * 2) / (256 * (ls / 180) * 1.02)),
      Math.log2((size.x - pad * 2) * 360 / (256 * lg))
    );
  }
  target = Math.max(3, Math.min(Math.round(target * 2) / 2, 9));
  map.flyTo(center, target, {
    duration: force ? 0.7 : FLY_MS / 1000,
    easeLinearity: 0.25,
  });
  // 动画 + 冷却期，期间忽略新的聚焦触发，杜绝来回切换/抖动
  setTimeout(() => { focusing = false; }, FLY_MS + 200);
}

/* 点击国家面板里的某条新闻：缩放到该条的真实精度级别并居中。
   - city → zoom 9（街区/城区尺度，看得出城市轮廓）
   - capital → zoom 6（城市群尺度）
   - country → zoom 4（国家尺度，绝不假装更精确）
   同时清掉"国家已聚焦"的拦截标记，保证重复点击同一条也会重新居中。 */
function centerOnNewsItem(n) {
  const pts = n.lat != null && n.lng != null;
  const li = newsLiById(n.id);
  if (li) li.scrollIntoView({ block: "nearest", behavior: "smooth" });
  highlightList(n.id);
  if (!pts) {
    updateRegionStatus(null, 0, "该条新闻无地点坐标，无法在地图定位");
    return;
  }
  const level = geoLevelOf(n);
  const zoom = level === "city" ? 9 : level === "capital" ? 6 : 4;
  lastFocusedName = null;          // 解除"同一目标不重复聚焦"的拦截
  focusing = true;
  map.flyTo([n.lat, n.lng], zoom, { duration: 0.9 });
  map.once("moveend", () => {
    focusing = false;
    const m = markers[n.id];
    if (m && m.getElement()) highlightMarker(n.id, true);
    // 放大后同城点位会重新聚合，这里按新视野重算一次，让被点的那条露出来
    renderMarkers(getVisibleNews(), false);
    const m2 = markers[n.id];
    if (m2) pinNewsCard(n, m2);
  });
}

function onCountryOut(feature, layer) {
  // 防抖离开：MultiPolygon 国家由多个 <path> 组成，鼠标在子多边形间移动会
  // 触发 mouseout→mouseover。若 80ms 内回到同一国家，则视为未离开，不清理。
  clearTimeout(outDebounce);
  outDebounce = setTimeout(() => {
    clearTimeout(dwellTimer);
    const el = layer.getElement();
    if (el) el.classList.remove("country-hover", "country-focus");
    countryLayerContainer()?.classList.remove("countries-dimmed");
    if (countryLayer) countryLayer.resetStyle(layer);
    // 已点击pin住的区域保持"聚焦"外观，否则面板还开着、地图却已经灰回去
    if (document.getElementById("region-panel").dataset.pinned) highlightPinnedCountry();
    clearRelatedNews();
    hoveredName = null;
  }, 80);
}

function countryLayerContainer() {
  if (!countryLayer || !map) return null;
  // 注意：L.GeoJSON 图层没有 getContainer()，直接调用会抛 TypeError（曾导致切换日期中断）。
  // 国家边界都绘制在 overlayPane 的同一个 <svg> 里，新闻图标是 divIcon（markerPane 的 HTML），
  // 所以对这个 svg 加降调类不会波及新闻标记。
  const pane = map.getPane("overlayPane");
  const svg = pane && pane.querySelector("svg");
  if (!svg) return null;   // canvas 渲染器或图层未就绪：降级为不降调
  if (!svg.classList.contains("country-layer")) svg.classList.add("country-layer");
  return svg;
}

/* 该区域相关新闻：结构化数据匹配——
   1) 有可靠坐标 → 射线法点在多边形内（精确）
   2) 仅有国家名 → 国家级匹配（country 字段）
   绝不因新闻标题提到某国就判定事件发生在该国 */
function setRelatedNews(feature) {
  const name = countryName(feature);     // 中文国名
  const enName = feature.properties.name || "";
  const related = allNews.filter((n) => {
    if (n.lat != null && n.lng != null) {
      return pointInFeature(n.lng, n.lat, feature); // 坐标优先
    }
    if (n.country) {
      // 国家级匹配：支持中文国名或英文国名
      return n.country === name || n.country === enName;
    }
    return false;
  });
  const ids = related.map((n) => n.id);
  // 相关图标强调，其他图标降低强调但不消失（无坐标新闻无图标，仅列表/面板可见）
  Object.keys(markers).forEach((id) => {
    highlightMarker(id, ids.includes(id));
    setMarkerDim(id, !ids.includes(id));
  });
  // 右侧列表关联高亮 + 滚动到首条
  document.querySelectorAll("#news-list li").forEach((li) => {
    li.classList.toggle("related", ids.includes(li.dataset.id));
  });
  if (ids.length) {
    const first = newsLiById(ids[0]);
    if (first) first.scrollIntoView({ block: "nearest" });
  }
  showRegionPanel(feature, related);
}

function clearRelatedNews() {
  Object.keys(markers).forEach((id) => {
    highlightMarker(id, false);
    setMarkerDim(id, false);
  });
  document.querySelectorAll("#news-list li").forEach((li) => li.classList.remove("related"));
  // 点击pin住的面板不因鼠标离开而消失，只由 hideRegionPanel 收起
  const panel = document.getElementById("region-panel");
  if (!panel.dataset.pinned) panel.hidden = true;
}

function setMarkerDim(id, on) {
  const m = markers[id];
  if (!m || !m.getElement()) return;
  const el = m.getElement().querySelector(".np-marker");
  if (el) el.classList.toggle("dim", on);
}

/* 地图内区域新闻面板：「日本 · 3 条相关新闻」 */
function showRegionPanel(feature, related) {
  const panel = document.getElementById("region-panel");
  panel.innerHTML = "";
  const title = document.createElement("div");
  title.className = "rp-title";
  title.textContent = countryName(feature) + " · " + related.length + " 条相关新闻";
  panel.appendChild(title);
  if (related.length) {
    // 渲染"全部 N 条"，面板内部滚动；点条目先跳列表，
    // 列表条目本身带「查看原文」链接，避免在地图小卡里直接外链跳走
    const ol = document.createElement("ol");
    related.forEach((n) => {
      const li = document.createElement("li");
      const t = document.createElement("span");
      t.className = "rp-item-title";
      t.textContent = n.title_zh || n.title;   // textContent 防 XSS
      li.appendChild(t);
      const link = makeOriginLink(n, "rp-item-link");
      if (link) li.appendChild(link);
      li.addEventListener("click", () => {
        // 点条目 = 定位到该条（按 city/capital/country 分级缩放并居中）
        hideRegionPanel();
        centerOnNewsItem(n);
      });
      ol.appendChild(li);
    });
    panel.appendChild(ol);
  } else {
    const empty = document.createElement("div");
    empty.className = "rp-empty";
    empty.textContent = "该地区暂无收录新闻";
    panel.appendChild(empty);
  }
  panel.hidden = false;
}

/* 点击国家后面板保持（不因鼠标离开而消失），点地图空白或"返回全球"才收起 */
function keepRegionPanel(feature) {
  const panel = document.getElementById("region-panel");
  panel.dataset.pinned = "1";
  if (feature) panel.dataset.country = countryName(feature);
}

/* 保持pin住国家的聚焦外观：面板还开着时，地图不该已经灰回去 */
function highlightPinnedCountry() {
  const panel = document.getElementById("region-panel");
  const zh = panel.dataset.country;
  if (!zh || !countryLayer) return;
  countryLayer.eachLayer((layer) => {
    if (countryName(layer.feature) !== zh) return;
    const el = layer.getElement();
    if (el) el.classList.add("country-focus");
  });
  countryLayerContainer()?.classList.add("countries-dimmed");
}

function hideRegionPanel() {
  const panel = document.getElementById("region-panel");
  if (!panel) return;
  panel.hidden = true;
  delete panel.dataset.pinned;
}

/* ============================================================
   区域聚焦模式
   - 区域选择条显示各区域真实新闻条数
   - 聚焦时用成员国 GeoJSON 边界的并集 → flyToBounds（真实地理边界，非固定缩放）
   - 地图上方克制的状态栏：「正在阅读：中东地区 · 6 条新闻 · 返回全球」
   ============================================================ */
let currentRegionId = null;

function renderRegionBar() {
  const bar = document.getElementById("region-bar");
  if (!bar) return;
  bar.innerHTML = "";
  REGIONS.forEach((r) => {
    const count = allNews.filter((n) => newsRegion(n) === r.id).length;
    const btn = document.createElement("button");
    btn.className = "region-btn";
    btn.dataset.region = r.id;
    btn.textContent = r.zh + " · " + count + " 条";
    btn.disabled = count === 0;              // 无新闻的区域不误导用户
    btn.addEventListener("click", () => focusRegion(r.id));
    bar.appendChild(btn);
  });
  const home = document.createElement("button");
  home.className = "region-btn region-home";
  home.textContent = "返回全球";
  home.addEventListener("click", resetView);
  bar.appendChild(home);
}

/* 聚焦区域：取成员国真实边界并集，平滑飞行 */
function focusRegion(id) {
  const r = regionById(id);
  if (!r) return;
  currentRegionId = id;

  // 1) 成员国高亮 + 其他国家降调
  let bounds = L.latLngBounds([]);
  if (countryLayer) {
    countryLayer.eachLayer((layer) => {
      const en = layer.feature.properties.name;
      const isMember = r.members.indexOf(en) !== -1;
      const el = layer.getElement();
      if (el) el.classList.toggle("region-focus", isMember);
      if (isMember) {
        const b = layer.getBounds();
        if (b.isValid()) bounds.extend(b);
      }
    });
    countryLayerContainer()?.classList.add("region-dimmed");
  }
  // 2) 边界数据不可用时退回区域 bbox（仍保证可用）
  if (!bounds.isValid()) {
    const [s, w, nor, e] = r.bbox;
    bounds = L.latLngBounds([[s, w], [nor, e]]);
  }
  map.flyToBounds(bounds, {
    padding: [50, 50],
    maxZoom: 4,                 // 大国区域不过度放大
    duration: FLY_MS / 1000,
    easeLinearity: 0.25,
  });

  // 3) 该区域新闻：点位强调 + 列表高亮
  applyRegionEmphasis(id);

  // 4) 区域条选中态 + 状态栏
  document.querySelectorAll(".region-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.region === id);
  });
  updateRegionStatus(r, allNews.filter((n) => newsRegion(n) === id).length);
}

/* 区域新闻强调：点位放大/降调 + 右侧列表关联高亮（缩放重建 marker 后可重放） */
function applyRegionEmphasis(id) {
  const ids = allNews.filter((n) => newsRegion(n) === id).map((n) => n.id);
  Object.keys(markers).forEach((mid) => {
    highlightMarker(mid, ids.indexOf(mid) !== -1);
    setMarkerDim(mid, ids.indexOf(mid) === -1);
  });
  document.querySelectorAll("#news-list li").forEach((li) => {
    li.classList.toggle("related", ids.indexOf(li.dataset.id) !== -1);
  });
}

function updateRegionStatus(r, count, notice) {
  const bar = document.getElementById("region-status");
  if (!bar) return;
  // notice：一次性提示（如"该条新闻无坐标"），不显示"返回全球"按钮
  if (!r && notice) {
    bar.innerHTML = "";
    const msg = document.createElement("span");
    msg.textContent = notice;
    const close = document.createElement("button");
    close.className = "status-back";
    close.textContent = "知道了";
    close.addEventListener("click", () => { bar.hidden = true; });
    bar.append(msg, close);
    bar.hidden = false;
    clearTimeout(updateRegionStatus._t);
    updateRegionStatus._t = setTimeout(() => { bar.hidden = true; }, 4000);
    return;
  }
  if (!r) { bar.hidden = true; bar.innerHTML = ""; return; }
  bar.innerHTML = "";
  const label = document.createElement("span");
  label.textContent = "正在阅读：" + r.label + " · " + count + " 条新闻";
  const back = document.createElement("button");
  back.className = "status-back";
  back.textContent = "返回全球";
  back.addEventListener("click", resetView);
  bar.append(label, back);
  bar.hidden = false;
}

/* 退出区域聚焦：还原全部状态（不清除全球取景，由调用方决定镜头） */
function clearRegionFocus() {
  currentRegionId = null;
  hideRegionPanel();                     // 退出区域阅读：pin住的国家面板一并收起
  if (countryLayer) {
    countryLayer.eachLayer((layer) => {
      const el = layer.getElement();
      if (el) el.classList.remove("region-focus", "country-focus");
    });
    countryLayerContainer()?.classList.remove("region-dimmed", "countries-dimmed");
  }
  document.querySelectorAll(".region-btn").forEach((b) => b.classList.remove("active"));
  Object.keys(markers).forEach((mid) => {
    highlightMarker(mid, false);
    setMarkerDim(mid, false);
  });
  document.querySelectorAll("#news-list li").forEach((li) => li.classList.remove("related"));
  updateRegionStatus(null, 0);
}

/* ---------- 射线法点在多边形内判定（支持 Polygon / MultiPolygon / 洞） ---------- */
function pointInFeature(x, y, feature) {
  const g = feature.geometry;
  if (!g) return false;
  const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
  return polys.some(
    (p) => pointInRing(x, y, p[0]) && !p.slice(1).some((hole) => pointInRing(x, y, hole))
  );
}
function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/* ---------- 今日热点：全站唯一口径（右侧排行与地图热点同源） ---------- */
function getHotNews() {
  return [...allNews]
    .filter((n) => typeof n.score === "number")
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}
let hotIds = new Set();   // 有坐标的热点 id，地图标记据此突出显示
function refreshHotIds() {
  hotIds = new Set(
    getHotNews().filter((n) => n.lat != null && n.lng != null).map((n) => n.id)
  );
}

/* ---------- 今日热点排行：按 score 降序取前 5 ---------- */
function renderHotRank() {
  refreshHotIds();
  const top = getHotNews();
  const ol = document.getElementById("hot-list");
  ol.innerHTML = "";
  top.forEach((n, i) => {
    const li = document.createElement("li");
    const no = document.createElement("span");
    no.className = "hot-rank-no";
    no.textContent = i + 1;
    const t = document.createElement("span");
    t.className = "hot-rank-title";
    t.textContent = (n.title_zh || n.title);  // textContent 自动防 XSS
    const s = document.createElement("span");
    s.className = "hot-rank-score";
    s.textContent = "热度 " + Number(n.score).toFixed(1);
    li.append(no, t, s);
    const link = makeOriginLink(n, "list-link");
    if (link) li.appendChild(link);
    li.addEventListener("click", () => focusNews(n.id));
    ol.appendChild(li);
  });
}

/* 统一的「原文入口」构造器：任何列出新闻标题的地方都用它，
   保证「有标题就能点进原文」，且一处改处处生效。
   url 缺失或不是 http(s) 时返回 null（不渲染死链）。 */
function makeOriginLink(n, cls) {
  const href = safeHref(n && n.url);
  if (!href) return null;
  const a = document.createElement("a");
  a.className = cls || "list-link";
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = "原文 →";
  a.title = "在新标签页打开来源：" + (n.source || "原文");
  // 外层 li 有点击联动，别被链接的点击连带触发
  a.addEventListener("click", (e) => e.stopPropagation());
  return a;
}

/* 只放行 http/https；javascript: / data: 一律丢弃（防注入） */
function safeHref(u) {
  if (!u) return "";
  const s = String(u).trim();
  return /^https?:\/\//i.test(s) ? s : "";
}

/* ---------- 多维筛选：国家 / 来源 / 时间范围 ---------- */
function renderFacets() {
  const countrySel = document.getElementById("facet-country");
  const sourceSel = document.getElementById("facet-source");
  if (!countrySel || !sourceSel) return;

  const uniq = (key) => {
    const set = new Set();
    allNews.forEach((n) => { if (n[key]) set.add(n[key]); });
    return [...set].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  };

  const fill = (sel, values, allLabel, keep) => {
    sel.innerHTML = "";
    const all = document.createElement("option");
    all.value = "all";
    all.textContent = allLabel;
    sel.appendChild(all);
    values.forEach((v) => {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = v;
      sel.appendChild(o);
    });
    sel.value = values.indexOf(keep) !== -1 ? keep : "all";
  };

  fill(countrySel, uniq("country"), "全部国家", currentCountry);
  fill(sourceSel, uniq("source"), "全部来源", currentSource);
}

function bindFacets() {
  const countrySel = document.getElementById("facet-country");
  const sourceSel = document.getElementById("facet-source");
  const resetBtn = document.getElementById("facet-reset");

  countrySel?.addEventListener("change", () => {
    currentCountry = countrySel.value;
    applyView();
  });
  sourceSel?.addEventListener("change", () => {
    currentSource = sourceSel.value;
    applyView();
  });
  document.querySelectorAll(".time-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".time-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentHours = btn.dataset.hours;
      applyView();
    });
  });
  resetBtn?.addEventListener("click", resetAllFilters);
}

/* 一键清除：分类 + 国家 + 来源 + 时间 */
function resetAllFilters() {
  currentFilter = "全部";
  currentCountry = "all";
  currentSource = "all";
  currentHours = "all";

  document.querySelectorAll(".filter-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.category === "全部");
  });
  document.querySelectorAll(".time-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.hours === "all");
  });
  const c = document.getElementById("facet-country");
  const s = document.getElementById("facet-source");
  if (c) c.value = "all";
  if (s) s.value = "all";

  applyView();
}

/* 当前生效条件的文字描述（用于空状态提示） */
function activeFilterText() {
  const parts = [];
  if (currentFilter !== "全部") parts.push("领域：" + currentFilter);
  if (currentCountry !== "all") parts.push("国家：" + currentCountry);
  if (currentSource !== "all") parts.push("来源：" + currentSource);
  if (currentHours !== "all") parts.push("时间：" + currentHours + " 小时内");
  return parts.join(" · ");
}


function inTimeWindow(n, hours) {
  if (hours === "all") return true;
  if (!n.published_at) return false;            // 无时间不虚假通过
  const t = new Date(n.published_at).getTime();
  if (!isFinite(t)) return false;
  return timeAnchor.getTime() - t <= Number(hours) * 3600 * 1000;
}

function getVisibleNews() {
  let list = [...allNews];
  // 1) 领域
  if (currentFilter !== "全部") list = list.filter((n) => n.category === currentFilter);
  // 2) 国家（结构化 country 字段；无该字段的条目不参与国家级筛选）
  if (currentCountry !== "all") list = list.filter((n) => n.country === currentCountry);
  // 3) 来源
  if (currentSource !== "all") list = list.filter((n) => n.source === currentSource);
  // 4) 时间范围
  if (currentHours !== "all") list = list.filter((n) => inTimeWindow(n, currentHours));
  // 排序
  if (currentSort === "score") {
    list.sort((a, b) => (b.score || 0) - (a.score || 0));
  } else {
    list.sort((a, b) => new Date(b.published_at) - new Date(a.published_at));
  }
  return list;
}

function applyView() {
  const visible = getVisibleNews();
  renderList(visible);
  renderMarkers(visible);
  reobserveNarration();   // 列表重建后重新观察滚动卡片
  syncDomainActive();     // 领域卡上的"当前位置"提示
}

function renderList(items) {
  const ul = document.getElementById("news-list");
  ul.innerHTML = "";
  if (!items.length) {
    // 空状态：说明当前生效的条件 + 一键清除，不留白屏
    const cond = activeFilterText();
    const li = document.createElement("li");
    li.className = "news-empty";
    const h = document.createElement("div");
    h.className = "news-empty-title";
    h.textContent = cond ? "当前条件下没有匹配的新闻，试试放宽筛选" : todayWord() + "暂无新闻";
    const p = document.createElement("div");
    p.className = "news-empty-desc";
    p.textContent = cond ? "当前条件：" + cond : "请稍后再来，或检查数据文件是否正常";
    li.append(h, p);
    if (cond) {
      const btn = document.createElement("button");
      btn.className = "news-empty-btn";
      btn.type = "button";
      btn.textContent = "清除全部筛选";
      btn.addEventListener("click", resetAllFilters);
      li.appendChild(btn);
    }
    ul.appendChild(li);
    return;
  }
  // 当前视图热度 Top 3 → 大卡片；其余 → 紧凑列表
  const ranked = items
    .filter((n) => typeof n.score === "number")
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(3, items.length));
  // 用对象引用区分 top / rest：不靠 id 反查（id 重复或不透明时 find 会命中错的那条）
  const topSet = new Set(ranked);

  ranked.forEach((n, i) => ul.appendChild(buildNewsCard(n, "top", i + 1)));

  const rest = items.filter((n) => !topSet.has(n));
  if (rest.length) {
    const sep = document.createElement("li");
    sep.className = "list-divider";
    sep.textContent = "更多报道 · " + rest.length + " 条";
    ul.appendChild(sep);
    rest.forEach((n) => ul.appendChild(buildNewsCard(n, "mini")));
  }
}

/* 热度 → 横向进度条百分比（0-10 分制；最低保留 6% 以显示"有热度"） */
function heatPercent(score) {
  const s = typeof score === "number" ? score : 0;
  return Math.max(6, Math.min(100, Math.round(s * 10)));
}

/* ============================================================
   方向一（契约 v3.0）· 卡片上的 AIGC 标识与句级引用
   ------------------------------------------------------------
   summary_meta 任一必填子字段缺失即视为无效：退回原 summary、不显示徽标（T01）。
   [q1] 角标渲染成可点击按钮，点击由 js/lens.js 的委托处理器打开对照抽屉并定位原句。
   ============================================================ */
function hasValidSummaryMeta(n) {
  const m = n && n.summary_meta;
  if (!m || typeof m !== "object") return false;
  if (!nonEmptyStr(m.mode) || !nonEmptyStr(m.model) || !nonEmptyStr(m.prompt_version) || !nonEmptyStr(m.generated_at)) return false;
  if (!m.validation || typeof m.validation !== "object" || typeof m.validation.passed !== "boolean") return false;
  return true;
}

/* 把摘要文本里的 [q#] 渲染成引用按钮，其余部分用文本节点（防注入） */
function appendCiteRefs(container, text, newsId) {
  const re = /\[(q\d+)\]/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) container.appendChild(document.createTextNode(text.slice(last, m.index)));
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cite-ref";
    btn.setAttribute("data-q", m[1]);
    btn.setAttribute("data-id", String(newsId));
    btn.setAttribute("aria-label", "查看引用原句 " + m[1]);
    btn.textContent = m[1];
    container.appendChild(btn);
    last = m.index + m[0].length;
  }
  if (last < text.length) container.appendChild(document.createTextNode(text.slice(last)));
}

/* 单张新闻卡：variant = "top"（大卡）/ "mini"（紧凑行） */
function buildNewsCard(n, variant, rankNo) {
  const li = document.createElement("li");
  li.dataset.id = String(n.id);          // id 原样落 dataset，不做任何解析
  li.className = (variant === "top" ? "news-top" : "news-mini") + " cat-" + n.category;

  const body = document.createElement("div");
  body.className = "nc-body";

  // 大卡顶部：排名 + 领域标签（领域色）
  if (variant === "top" && rankNo) {
    const head = document.createElement("div");
    head.className = "nc-head";
    const no = document.createElement("span");
    no.className = "nc-rank";
    no.textContent = "0" + rankNo;
    const tag = document.createElement("span");
    tag.className = "nc-tag c-" + n.category;
    tag.textContent = n.category;
    const hotLabel = document.createElement("span");
    hotLabel.className = "nc-hotlabel";
    hotLabel.textContent = todayWord() + "焦点";
    head.append(no, tag, hotLabel);
    body.appendChild(head);
  }

  const title = document.createElement("div");
  title.className = "news-title";
  title.textContent = n.title_zh || n.title;   // textContent 防 XSS
  // 翻译未完成的条目：标题去掉 [EN] 前缀，但明确标「原文」，不假装已翻译
  if (n.isEn) {
    const en = document.createElement("span");
    en.className = "nc-en";
    en.textContent = "原文";
    en.title = "该条翻译未完成，标题为英文原文";
    title.appendChild(en);
  }
  body.appendChild(title);

  // 大卡补摘要（1-2 行），小卡不显示以保持紧凑
  const metaOk = hasValidSummaryMeta(n);
  const summaryText = metaOk && nonEmptyStr(n.summary_v2) ? String(n.summary_v2).trim() : (n.summary || "");
  if (variant === "top" && summaryText) {
    const sum = document.createElement("div");
    sum.className = "nc-summary";
    if (metaOk && nonEmptyStr(n.summary_v2)) appendCiteRefs(sum, summaryText, n.id);
    else sum.textContent = summaryText;
    body.appendChild(sum);
  }

  // 热度：横向进度条（颜色随领域），数字退为辅助
  const heat = document.createElement("div");
  heat.className = "nc-heat";
  heat.title = "编辑规则热度 " + (n.score != null ? Number(n.score).toFixed(1) : "—");
  const track = document.createElement("span");
  track.className = "heat-track";
  const fill = document.createElement("span");
  fill.className = "heat-fill";
  fill.style.width = heatPercent(n.score) + "%";
  track.appendChild(fill);
  const num = document.createElement("span");
  num.className = "heat-num";
  num.textContent = n.score != null ? Number(n.score).toFixed(1) : "—";
  heat.append(track, num);
  body.appendChild(heat);

  const info = document.createElement("div");
  info.className = "news-info";
  const cat = document.createElement("span");
  cat.className = "cat c-" + n.category;
  cat.textContent = n.category;
  info.appendChild(cat);
  // 无坐标的新闻：列表照常展示，但不显示任何位置标签（避免误导为有地图位置）
  const hasCoords = n.lat != null && n.lng != null;
  if (hasCoords && n.region) info.append(" · " + n.region);
  info.append(" · " + n.source);
  // 列表内直接给原文入口：卡片点击是"地图联动"，不是打开原文，两者必须分开
  const origin = makeOriginLink(n, "list-link");
  if (origin) info.appendChild(origin);
  body.appendChild(info);

  // 方向一：AI 摘要徽标 +「对照」+「问这条」。
  // 按钮先隐藏，由 js/lens.js 在当期 lens 加载后按 id 显隐（缺数据即隐藏，T02 / T20）。
  // 点击不在这里绑：统一走 document 级事件委托，重渲染不丢监听。
  const actions = document.createElement("div");
  actions.className = "nc-actions";
  if (metaOk) {
    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "aigc-badge";
    badge.setAttribute("data-id", String(n.id));
    badge.setAttribute("aria-expanded", "false");
    badge.setAttribute("aria-label", "AI 摘要，点击查看生成信息");
    badge.title = "AI 摘要 · 点击查看模型、提示词版本与生成时间";
    badge.innerHTML = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg><span>AI 摘要</span>';
    actions.appendChild(badge);
  }
  const lensBtn = document.createElement("button");
  lensBtn.type = "button";
  lensBtn.className = "btn-lens";
  lensBtn.hidden = true;
  lensBtn.setAttribute("data-id", String(n.id));
  lensBtn.setAttribute("aria-haspopup", "dialog");
  lensBtn.setAttribute("aria-expanded", "false");
  lensBtn.textContent = "对照";
  lensBtn.title = "并排查看 AI 摘要、原文关键句与读者评论摘要";
  const chatBtn = document.createElement("button");
  chatBtn.type = "button";
  chatBtn.className = "btn-chat";
  chatBtn.hidden = true;
  chatBtn.setAttribute("data-id", String(n.id));
  chatBtn.setAttribute("aria-haspopup", "dialog");
  chatBtn.textContent = "问这条";
  chatBtn.title = "向 AI 提问这条新闻（回答带引用，不提供投资建议）";
  actions.append(lensBtn, chatBtn);
  body.appendChild(actions);

  // 右：1:1 封面图（无图或加载失败时降级为分类图标占位）
  const thumb = document.createElement("div");
  thumb.className = "nc-thumb";
  const placeholder = () => {
    const ph = document.createElement("span");
    ph.className = "nc-thumb-ph";
    ph.innerHTML = CAT_ICON[n.category] || "";
    thumb.classList.add("no-img");
    thumb.appendChild(ph);
  };
  if (n.image) {
    const img = new Image();
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.onerror = () => { img.remove(); placeholder(); };
    img.src = n.image;
    thumb.appendChild(img);
  } else {
    placeholder();
  }

  li.append(body, thumb);
  li.setAttribute("role", "button");
  li.tabIndex = 0;
  li.addEventListener("click", (e) => {
    // 卡片内的按钮区 / 引用角标由 js/lens.js 的委托处理，不触发地图联动
    if (e.target && e.target.closest && e.target.closest(".nc-actions, .cite-ref")) return;
    focusNews(n.id);
  });
  li.addEventListener("keydown", (e) => {
    if (e.target !== li) return;   // 内部按钮的键盘事件不当作整卡激活
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); focusNews(n.id); }
  });
  // 悬停联动：鼠标掠过列表 → 对应地图点位放大
  li.addEventListener("mouseenter", () => highlightMarker(n.id, true));
  li.addEventListener("mouseleave", () => highlightMarker(n.id, false));
  return li;
}

/* ============================================================
   滚动叙事（Scrollytelling）
   右侧新闻卡片滚动进入视口时，左侧 sticky 地图飞行到该新闻坐标，
   像翻一份会动的报纸。卡片入场带淡入上移动画。
   ============================================================ */
function reobserveNarration() {
  if (narrIO) narrIO.disconnect();
  narrIO = new IntersectionObserver(
    (entries) => {
      entries.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add("in-view");
          narrateTo(e.target.dataset.id);
        }
      });
    },
    { threshold: 0.55 }  // 卡片过半入屏才触发，避免边缘抖动
  );
  document.querySelectorAll("#news-list li[data-id]").forEach((li) => narrIO.observe(li));
}

/* 滚动叙事专用：飞行+高亮，但不 scrollIntoView（不抢滚动）也不 openPopup（不遮挡） */
function narrateTo(id) {
  const n = allNews.find((x) => x.id === id);
  if (!n || narrating) return;
  if (Date.now() < suppressNarrateUntil) return;  // 程序化滚动期间不接管镜头（防循环）
  if (cardPinned) return;                          // 已固定详情阅读中，不被滚动抢镜
  highlightList(id);
  clearRelatedNews();
  if (n.lat != null && n.lng != null && markers[id]) {
    narrating = true;
    focusing = true;                       // 锁住，防止国家悬停抢镜
    map.flyTo([n.lat, n.lng], 5, { duration: 1.0, easeLinearity: 0.25 });
    highlightMarker(id, true);
    setTimeout(() => { focusing = false; narrating = false; }, 1100);
  }
}

/* ---------- 黑白图标系统：18–24px，热度越高略大 ----------
   尺寸显式收紧：图标越小越接近"针尖"，位置才读得出精度；
   旧版 28–34px 的圆盘会盖住整座城市，看起来"点位又大又粗"。 */
function markerSize(n) {
  // 在当日全部新闻的分数区间内相对缩放，统一视觉重量
  const scores = allNews.map((x) => x.score || 0);
  const min = Math.min(...scores), max = Math.max(...scores);
  if (!isFinite(min) || !isFinite(max) || max === min) return 21;
  const t = ((n.score || 0) - min) / (max - min);
  return Math.round(18 + t * 6); // 18px（最低热度）→ 24px（最高热度）
}

/* 定位精度分级：city（城市）> capital（首都/国家级形心）> country（仅国家名）。
   视觉上必须可辨——城市点是实心精确点，国家级是空心环，用户一眼看出可信度。 */
const GEO_LEVEL_ORDER = { city: 0, capital: 1, country: 2 };
function geoLevelOf(n) {
  const lv = n._geo && n._geo.level;
  return lv === "city" || lv === "capital" ? lv : "country";
}

function buildMarkerIcon(n) {
  const hot = hotIds.has(n.id);          // 与右侧今日热点排行同源
  const hotBoost = hot && geoLevelOf(n) === "city" ? 2 : 0;  // 热点只在城市级上略放大
  const size = markerSize(n) + hotBoost;
  const level = geoLevelOf(n);
  return L.divIcon({
    className: "",                       // 去掉 Leaflet 默认样式
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],    // 中心对准坐标
    html: '<div class="np-marker lv-' + level + " " + (CAT_SHAPE[n.category] || "") +
      (hot ? " hot" : "") +
      // B 侧 locate_basis="source"：坐标是按媒体来源推断的（非文中明说），画成虚线半透明
      (n.locate_basis === "source" ? " lb-source" : "") + '" style="width:' + size + "px;height:" + size +
      'px" title="' + escapeAttr(geoLevelLabel(n)) + '">' +
      (CAT_ICON[n.category] || "") + "</div>",
  });
}

/* 精度说明文案（用于 title，鼠标停留即可看到"这个点精确到哪一级"） */
function geoLevelLabel(n) {
  const g = n._geo || {};
  const place = g.place || n.country || "";
  // B 侧 locate_basis="source"：地点是按媒体来源推断的，明确告知用户
  const inferred = n.locate_basis === "source" ? "（按来源推断，非文中明说）" : "";
  if (g.level === "city") return "报道点名地点：" + place + inferred;
  if (g.level === "capital") return "未点名具体城市，按" + (n.country || "") + "首都标注" + inferred;
  return "未点名地点，按" + (n.country || "") + "国家中心标注（非实际发生地）" + inferred;
}

function escapeAttr(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/"/g, "&quot;")
    .replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/* ---------- 多新闻聚合：像素距离聚类，黑白数字标记 ----------
   阈值收紧到 34px（约等于两个图标直径）：同城不同事件能被区分开，
   只有真正重叠在同一像素附近才合并，避免"看起来地点很少" */
const CLUSTER_PX = 34;

function computeClusters(items) {
  const pts = items
    .filter((n) => n.lat != null && n.lng != null)
    .map((n) => ({ n, p: map.latLngToContainerPoint([n.lat, n.lng]) }));
  const clusters = [];
  pts.forEach(({ n, p }) => {
    const hit = clusters.find((c) => Math.hypot(c.x - p.x, c.y - p.y) <= CLUSTER_PX);
    if (hit) hit.items.push(n);
    else clusters.push({ x: p.x, y: p.y, items: [n] });
  });
  // 聚合中心取成员坐标均值
  clusters.forEach((c) => {
    c.lat = c.items.reduce((s, n) => s + n.lat, 0) / c.items.length;
    c.lng = c.items.reduce((s, n) => s + n.lng, 0) / c.items.length;
  });
  return clusters;
}

function buildClusterIcon(count) {
  const size = Math.min(36 + (count - 2) * 3, 48); // 数量越多略大
  return L.divIcon({
    className: "",
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: '<div class="np-cluster" style="width:' + size + "px;height:" + size +
      'px"><span>' + count + "</span></div>",
  });
}

/* 聚合展开列表：列出该位置全部新闻（含分类图标），点击定位到该条 */
function showClusterPanel(items) {
  const panel = document.getElementById("cluster-panel");
  panel.innerHTML = "";
  const head = document.createElement("div");
  head.className = "rp-head";
  const title = document.createElement("b");
  title.textContent = "该位置 · " + items.length + " 条新闻";
  const close = document.createElement("button");
  close.className = "rp-close";
  close.textContent = "×";
  close.addEventListener("click", () => { panel.hidden = true; });
  head.append(title, close);
  panel.appendChild(head);
  items.forEach((n) => {
    const row = document.createElement("div");
    row.className = "cluster-item";
    const icon = document.createElement("span");
    icon.className = "ci-icon c-" + n.category;
    icon.innerHTML = CAT_ICON[n.category] || "";
    const text = document.createElement("span");
    text.textContent = n.title_zh || n.title;
    row.append(icon, text);
    const link = makeOriginLink(n, "cluster-link");
    if (link) row.appendChild(link);
    row.addEventListener("click", () => { panel.hidden = true; focusNews(n.id); });
    panel.appendChild(row);
  });
  panel.hidden = false;
}

function renderMarkers(items, fit) {
  // 清空旧标记（数据量 ≤20，直接重建即可）
  for (const id in markers) {
    if (markers[id]) map.removeLayer(markers[id]);
  }
  markers = Object.create(null);
  clusterMarkers.forEach((m) => map.removeLayer(m));
  clusterMarkers = [];
  document.getElementById("cluster-panel").hidden = true;

  const bounds = [];
  items.forEach((n) => { if (n.lat != null && n.lng != null) bounds.push([n.lat, n.lng]); });

  computeClusters(items).forEach((c) => {
    if (c.items.length === 1) {
      // 单条：正常新闻图标
      const n = c.items[0];
      const marker = L.marker([n.lat, n.lng], {
        icon: buildMarkerIcon(n),
        riseOnHover: true,
      }).addTo(map);
      marker.on("mouseover", () => onMarkerHover(n, marker, true));
      marker.on("mouseout", () => onMarkerHover(n, marker, false));
      marker.on("click", () => pinNewsCard(n, marker));
      marker.on("mouseover", () => highlightList(n.id));
      markers[n.id] = marker;
    } else {
      // 多条：黑白数字聚合标记
      const cm = L.marker([c.lat, c.lng], {
        icon: buildClusterIcon(c.items.length),
        riseOnHover: true,
      }).addTo(map);
      cm.bindTooltip("该位置共 " + c.items.length + " 条新闻，点击展开", {
        direction: "top", className: "np-tooltip", opacity: 1,
      });
      cm.on("click", () => showClusterPanel(c.items));
      clusterMarkers.push(cm);
    }
  });

  // 自动取景：仅在数据/过滤变化时执行（缩放重算时不再取景，防循环）
  if (fit !== false) {
    if (bounds.length > 1) {
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 4 });
    } else if (bounds.length === 1) {
      map.setView(bounds[0], 4);
    }
  }
}

function buildPopup(n) {
  const div = document.createElement("div");
  const cat = document.createElement("div");
  cat.className = "map-cat c-" + n.category;
  cat.textContent = "【" + n.category + "】" + (n.region || "");
  const title = document.createElement("div");
  title.className = "map-title";
  title.textContent = n.title_zh || n.title;      // textContent 防 XSS
  div.append(cat, title);
  return div;
}

/* ============================================================
   新闻图标悬停预览卡片（自定义 HTML，非 Leaflet popup）
   - 悬停 180ms 后显示；鼠标移入卡片不消失
   - 不超出地图容器边界（自动翻边）
   - 点击图标固定详情；点地图空白/关闭按钮退出
   - 点击原文链接打开真实来源
   ============================================================ */
let cardHoverTimer = null;     // 悬停延迟
let cardHideTimer = null;      // 离开延迟（容许鼠标移入卡片）
let cardPinned = false;        // 固定详情状态
let cardEl = null;             // 卡片 DOM

function ensureCardEl() {
  if (cardEl) return cardEl;
  cardEl = document.createElement("div");
  cardEl.className = "news-card";
  cardEl.hidden = true;
  // 鼠标移入卡片 → 取消隐藏，保持显示
  cardEl.addEventListener("mouseenter", () => clearTimeout(cardHideTimer));
  cardEl.addEventListener("mouseleave", () => {
    if (!cardPinned) scheduleHideCard(120);
  });
  document.querySelector(".map-wrap").appendChild(cardEl);
  return cardEl;
}

function onMarkerHover(n, marker, entering) {
  if (cardPinned) return;            // 固定详情时，悬停不改变卡片
  clearTimeout(cardHoverTimer);
  clearTimeout(cardHideTimer);
  if (entering) {
    cardHoverTimer = setTimeout(() => showNewsCard(n, marker, false), 180);
  } else {
    scheduleHideCard(120);          // 给鼠标留时间移入卡片
  }
}

function scheduleHideCard(delay) {
  clearTimeout(cardHideTimer);
  cardHideTimer = setTimeout(() => {
    if (!cardPinned) hideNewsCard();
  }, delay);
}

function showNewsCard(n, marker, pin) {
  const card = ensureCardEl();
  card.innerHTML = "";

  // 领域标签
  const cat = document.createElement("div");
  cat.className = "nc-cat c-" + n.category;
  cat.textContent = n.category + (n.region ? " · " + n.region : "");
  card.appendChild(cat);

  // 标题（明显层级）
  const title = document.createElement("div");
  title.className = "nc-title";
  title.textContent = n.title_zh || n.title;
  if (n.isEn) {
    const en = document.createElement("span");
    en.className = "nc-en";
    en.textContent = "原文";
    en.title = "该条翻译未完成，标题为英文原文";
    title.appendChild(en);
  }
  card.appendChild(title);

  // 摘要（1-2 行，无则用来源 + 地点兜底句；B 侧 summary 可能是空串）
  const summary = document.createElement("div");
  summary.className = "nc-summary";
  summary.textContent = n.summary || ((n.source || "来源") + " 报道" +
    (n.region ? "，" + n.region + "地区动态" : "") + "。");
  card.appendChild(summary);

  // 来源 + 时间（+ 来源推断标注：坐标非文中明说时明示用户）
  const meta = document.createElement("div");
  meta.className = "nc-meta";
  meta.textContent = "来源：" + (n.source || "—") + " · " + fmtTime(n.published_at);
  if (n.locate_basis === "source") {
    const badge = document.createElement("span");
    badge.className = "lb-badge";
    badge.textContent = "地点为来源推断";
    badge.title = "该坐标由媒体来源推断，报道原文未明说发生地";
    meta.appendChild(badge);
  }
  card.appendChild(meta);

  // 查看原文
  const link = makeOriginLink(n, "nc-link");
  if (link) {
    card.appendChild(link);
  } else {
    // 数据侧没有 url：明确说明，而不是给一个点了没反应的死链
    const na = document.createElement("div");
    na.className = "nc-link is-disabled";
    na.textContent = "暂无原文链接";
    card.appendChild(na);
  }

  // 固定态：显示关闭按钮
  if (pin) {
    const close = document.createElement("button");
    close.className = "nc-close";
    close.textContent = "×";
    close.setAttribute("aria-label", "关闭");
    close.addEventListener("click", (e) => { e.stopPropagation(); unpinNewsCard(); });
    card.appendChild(close);
  }

  positionCardAt(marker);
  card.hidden = false;
}

function pinNewsCard(n, marker) {
  cardPinned = true;
  suppressNarration();          // 点击图标引起的列表滚动，不反向触发叙事
  highlightList(n.id);
  // 相关文章高亮并滚动到可视区
  const li = newsLiById(n.id);
  if (li) li.scrollIntoView({ block: "nearest", behavior: "smooth" });
  if (n.lat != null && n.lng != null) {
    // 先飞到位再放卡片，避免卡片跟着镜头一起飘
    focusing = true;
    map.flyTo([n.lat, n.lng], 5, { duration: 1.0, easeLinearity: 0.25 });
    map.once("moveend", () => {
      focusing = false;
      highlightMarker(n.id, true);
      showNewsCard(n, marker, true);
      map.once("click", unpinNewsCard);
    });
  } else {
    showNewsCard(n, marker, true);
    map.once("click", unpinNewsCard);
  }
}

function unpinNewsCard() {
  cardPinned = false;
  hideNewsCard();
}

function hideNewsCard() {
  if (cardEl) cardEl.hidden = true;
}

/* 卡片定位：贴在 marker 右上方，超出地图容器则自动翻边 */
function positionCardAt(marker) {
  const card = cardEl;
  const wrap = document.querySelector(".map-wrap");
  const pt = map.latLngToContainerPoint(marker.getLatLng()); // 相对地图容器坐标
  card.style.visibility = "hidden";
  card.hidden = false;
  const cw = card.offsetWidth, ch = card.offsetHeight;
  const ww = wrap.clientWidth, wh = wrap.clientHeight;
  const gap = 14;
  let left = pt.x + gap;
  let top = pt.y - ch - gap;             // 默认右上方
  if (left + cw > ww - 8) left = pt.x - cw - gap;        // 右溢出 → 翻左
  if (left < 8) left = Math.max(8, pt.x - cw / 2);       // 左溢出 → 居中下移
  if (top < 8) top = pt.y + gap;                          // 上溢出 → 翻下
  if (top + ch > wh - 8) top = Math.max(8, wh - ch - 8); // 下溢出 → 贴底
  card.style.left = left + "px";
  card.style.top = top + "px";
  card.style.visibility = "";
}

function fmtTime(iso) {
  if (!iso) return "—";
  return iso.replace("T", " ").slice(0, 16);
}

/* ---------- 联动：定位 + 高亮（列表 ⇄ 地图） ----------
   缩放级别按地点精度分级：城市 9 / 首都 6 / 国家 4。
   旧版一律 zoom 5，导致"点了没放大、也没居中"——因为 5 级在
   全球视图下几乎是原地不动。 */
function focusNews(id) {
  const n = allNews.find((x) => String(x.id) === String(id));
  if (!n) return;
  suppressNarration();          // 程序化滚动期间暂停滚动叙事，防止互相触发
  highlightList(id);
  const li = newsLiById(id);
  if (li) li.scrollIntoView({ block: "nearest" });
  if (n.lat != null && n.lng != null) {
    const level = typeof geoLevelOf === "function" ? geoLevelOf(n) : "country";
    const zoom = level === "city" ? 9 : level === "capital" ? 6 : 4;
    lastFocusedName = null;     // 解除"同一国家不重复聚焦"的拦截，重复点击也重新居中
    map.flyTo([n.lat, n.lng], zoom, { duration: 0.9 });
    map.once("moveend", () => {
      renderMarkers(getVisibleNews(), false);   // 放大后重算聚合，让目标点露出来
      if (markers[n.id]) highlightMarker(n.id, true);
    });
    highlightCountryOf(n);      // 叠加：所在国家/区域边界高亮
  } else {
    // 无坐标：只高亮列表，不做虚假地图定位，但明确告知原因
    updateRegionStatus(null, 0, "该条新闻缺少地点信息，无法在地图上定位");
  }
}

/* 找到包含该坐标的国家图层（结构化坐标判定，与区域新闻匹配同一套逻辑） */
function countryFeatureAt(lat, lng) {
  if (!countryLayer) return null;
  let hit = null;
  countryLayer.eachLayer((layer) => {
    if (hit) return;
    if (layer.feature && pointInFeature(lng, lat, layer.feature)) hit = layer;
  });
  return hit;
}

/* 列表 → 地图：高亮该新闻所在国家边界（先清掉上一次的） */
function highlightCountryOf(n) {
  if (!countryLayer) return;
  countryLayer.eachLayer((l) => {
    const el = l.getElement();
    if (el) el.classList.remove("country-focus");
  });
  const hit = countryFeatureAt(n.lat, n.lng);
  const el = hit && hit.getElement();
  if (el) el.classList.add("country-focus");
}

/* 抑制滚动叙事：点击列表会导致程序化滚动，不应再反向触发地图飞行 */
function suppressNarration() {
  suppressNarrateUntil = Date.now() + 1200;
}

function highlightList(id) {
  const key = String(id);
  document.querySelectorAll("#news-list li").forEach((li) => {
    li.classList.toggle("active", li.dataset.id === key);
  });
}

function highlightMarker(id, on) {
  const m = markers[id];
  if (!m || !m.getElement()) return;
  const el = m.getElement().querySelector(".np-marker");
  if (el) el.classList.toggle("hl", on);
}

/* ---------- 工具条事件 ---------- */
function bindToolbar() {
  document.querySelectorAll(".filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".filter-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentFilter = btn.dataset.category;
      applyView();
    });
  });
  document.querySelectorAll(".sort-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".sort-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentSort = btn.dataset.sort;
      applyView();
    });
  });
}

/* ============================================================
   三分钟速览模式
   - 点击导航打开浮层，按热度倒序列出当日新闻
   - 每条可点"已读"确认，全部确认后自动关闭
   - 180 秒倒计时，超时自动关闭；关闭按钮 / Esc / 点遮罩均可关闭
   ============================================================ */
const BRIEF_DURATION = 180;
let briefTimerId = null;
let briefSecondsLeft = BRIEF_DURATION;
let briefTotal = 0;

function bindBrief() {
  document.getElementById("brief-btn").addEventListener("click", (e) => {
    e.preventDefault();
    openBrief();
  });
  document.getElementById("brief-close").addEventListener("click", closeBrief);
  // 点遮罩空白处关闭（点内容框不关）
  document.getElementById("brief-overlay").addEventListener("click", (e) => {
    if (e.target.id === "brief-overlay") closeBrief();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !document.getElementById("brief-overlay").hidden) {
      closeBrief();
    }
  });
}

function openBrief() {
  const list = [...allNews].sort((a, b) => (b.score || 0) - (a.score || 0)); // 热度倒序
  briefTotal = list.length;
  briefSecondsLeft = BRIEF_DURATION;

  const ol = document.getElementById("brief-list");
  ol.innerHTML = "";
  list.forEach((n, i) => {
    const li = document.createElement("li");
    li.dataset.id = String(n.id);

    const no = document.createElement("span");
    no.className = "brief-no";
    no.textContent = i + 1;

    const text = document.createElement("span");
    text.className = "brief-text";
    const cat = document.createElement("span");
    cat.className = "brief-cat c-" + n.category;
    cat.textContent = "【" + n.category + "】";
    text.appendChild(cat);
    text.append(n.title_zh || n.title);   // textContent 防 XSS

    const btn = document.createElement("button");
    btn.className = "brief-read-btn";
    btn.textContent = "已读";
    btn.addEventListener("click", () => {
      li.classList.toggle("read-done");
      updateBriefProgress();
    });

    // 速览里直接给原文入口，不必关掉浮层再回列表找
    const link = makeOriginLink(n, "brief-link");

    li.append(no, text);
    if (link) li.appendChild(link);
    li.appendChild(btn);
    ol.appendChild(li);
  });

  updateBriefProgress();
  updateBriefTimerText();
  document.getElementById("brief-overlay").hidden = false;

  clearInterval(briefTimerId); // 防重复开启时叠加计时器
  briefTimerId = setInterval(() => {
    briefSecondsLeft--;
    updateBriefTimerText();
    if (briefSecondsLeft <= 0) closeBrief();
  }, 1000);
}

function updateBriefTimerText() {
  const m = Math.floor(briefSecondsLeft / 60);
  const s = briefSecondsLeft % 60;
  document.getElementById("brief-timer").textContent =
    "剩余 " + m + " 分 " + pad(s) + " 秒";
}

function updateBriefProgress() {
  const done = document.querySelectorAll("#brief-list li.read-done").length;
  document.getElementById("brief-progress").textContent =
    "已读 " + done + " / " + briefTotal;
  // 全部确认 → 提前结束速览
  if (briefTotal > 0 && done === briefTotal) closeBrief();
}

function closeBrief() {
  document.getElementById("brief-overlay").hidden = true;
  clearInterval(briefTimerId);
  briefTimerId = null;
}
