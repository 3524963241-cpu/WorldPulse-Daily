// ============================================================
// WorldPulse Daily · 方向一「三信号对照」模块（A 侧 / WP5）
// ------------------------------------------------------------
// 职责：
//   1) 读取 data/lens/<date>.json（缺失时回退 samples/<date>.json 并显式标注“样例数据”）
//   2) 卡片上的「对照 / 问这条」按钮与 AI 摘要徽标（事件委托，重渲染不丢监听）
//   3) 左侧抽屉：AI 摘要 / 原文关键句 / 读者评论摘要，三种查看模式，引用角标跳转与高亮
//   4) 冲突徽标 + 判定依据、生成信息（summary_meta）、单条与整期指标展示（只展示不重算）
//   5) 证据导出（T21）、概览 refs 与正文定位
//   6) 模态无障碍：焦点陷阱、Esc、遮罩关闭、焦点归还、375px 全屏、reduced-motion
// 本模块不持有任何模型密钥，也不直接调用模型接口（对话在 js/chat.js 里走网关）。
// ============================================================
(function () {
  "use strict";

  var LIVE_BASE = "data/lens/";
  var SAMPLE_BASE = "data/lens/samples/";
  var FETCH_TIMEOUT_MS = 8000;

  // 与文档第 5.4 节表 21 一致；config.json 存在时以其 thresholds 为准（契约里阈值属于 B 侧）
  var DEFAULT_THRESHOLDS = {
    polarity_gap: 0.25, key_fact_coverage: 0.80, unsupported_rate: 0.05,
    opinion_gap: 0.30, stance_support_rate: 1.0, stability: 0.85,
    latency_ms: 20000, cost_cny: 0.01
  };
  var CONFLICT_META = {
    P: { label: "极性偏离", icon: "≠", metric: "polarity_gap", dir: "max", unit: "num" },
    M: { label: "关键事实遗漏", icon: "…", metric: "key_fact_coverage", dir: "min", unit: "pct" },
    U: { label: "无依据表述", icon: "?", metric: "unsupported_rate", dir: "max", unit: "pct" },
    O: { label: "舆情背离", icon: "↯", metric: "opinion_gap", dir: "max", unit: "num" },
    X: { label: "跨源差异", icon: "⇄", metric: "", dir: "max", unit: "" }
  };
  var FACT_LABEL = { who: "主体", what: "事件", when: "时间", where: "地点", number: "数字", why: "原因" };
  var MODE_LABEL = { S0: "S0 抽取式", S1: "S1 单段生成", S2: "S2 结构化生成", S3: "S3 证据绑定" };
  var PERIOD_METRICS = [
    { key: "polarity_gap", label: "摘要—原文极性差", dir: "max", unit: "num" },
    { key: "key_fact_coverage", label: "关键事实覆盖率", dir: "min", unit: "pct" },
    { key: "unsupported_rate", label: "无依据陈述率", dir: "max", unit: "pct" },
    { key: "opinion_gap", label: "摘要—评论极性差", dir: "max", unit: "num" },
    { key: "stance_support_rate", label: "评论理由支撑率", dir: "min", unit: "pct" },
    { key: "stability", label: "生成稳定性", dir: "min", unit: "pct" },
    { key: "conflict_rate", label: "冲突条数占比", dir: "none", unit: "pct" },
    { key: "latency_cost", label: "单条耗时与成本", dir: "none", unit: "lc" }
  ];

  var state = {
    date: null,
    lens: null,
    source: null,          // "live" | "sample" | null
    token: 0,
    config: null,
    configSource: null,
    configPromise: null,
    openId: null,
    lastOpenId: null,
    trigger: null,
    viewMode: "compare",   // "compare" | "summary" | "raw"
    badgePop: null
  };

  /* ---------------- 基础工具 ---------------- */
  function el(tag, cls, txt) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (txt != null) node.textContent = txt;
    return node;
  }
  function setText(id, txt) {
    var node = document.getElementById(id);
    if (node) node.textContent = txt;
  }
  function isStr(v) { return typeof v === "string" && v.trim().length > 0; }
  function isNum(v) { return typeof v === "number" && isFinite(v); }
  function fmtBeijingSafe(iso) {
    if (typeof fmtBeijing === "function") return fmtBeijing(iso) || String(iso || "");
    return String(iso || "").replace("T", " ").slice(0, 16);
  }
  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }
  function fetchJson(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var ctrl = typeof AbortController === "function" ? new AbortController() : null;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        if (ctrl) { try { ctrl.abort(); } catch (e) {} }
        var err = new Error("timeout"); err.timeout = true; reject(err);
      }, timeoutMs || FETCH_TIMEOUT_MS);
      var opts = { cache: "no-store" };
      if (ctrl) opts.signal = ctrl.signal;
      fetch(url, opts).then(function (res) {
        if (!res.ok) { var e = new Error("HTTP " + res.status); e.status = res.status; throw e; }
        return res.json();
      }).then(function (data) {
        if (done) return;
        done = true; clearTimeout(timer); resolve(data);
      }).catch(function (err) {
        if (done) return;
        done = true; clearTimeout(timer); reject(err);
      });
    });
  }
  // 先正式目录，再样例目录；都失败返回 null（调用方据此走降级）
  function fetchFirst(candidates) {
    var i = 0;
    function next() {
      if (i >= candidates.length) return Promise.resolve(null);
      var c = candidates[i++];
      return fetchJson(c.url, c.timeout).then(function (data) {
        return { data: data, source: c.source, url: c.url };
      }).catch(function () { return next(); });
    }
    return next();
  }
  // 供 chat.js 复用：先 data/lens/<rel>，再 data/lens/samples/<rel>
  function loadFirst(rel) {
    return fetchFirst([
      { url: LIVE_BASE + rel, source: "live" },
      { url: SAMPLE_BASE + rel, source: "sample" }
    ]);
  }

  /* ---------------- 配置与阈值 ---------------- */
  function getConfig() {
    if (state.configPromise) return state.configPromise;
    state.configPromise = loadFirst("config.json").then(function (res) {
      if (res && res.data && typeof res.data === "object") {
        state.config = res.data;
        state.configSource = res.source;
        return res;
      }
      return { data: null, source: null };
    });
    return state.configPromise;
  }
  function thresholds() {
    var t = {};
    for (var k in DEFAULT_THRESHOLDS) t[k] = DEFAULT_THRESHOLDS[k];
    var c = state.config && state.config.thresholds;
    if (c && typeof c === "object") {
      Object.keys(c).forEach(function (k) { if (isNum(c[k])) t[k] = c[k]; });
      // 正式 config 用 max_latency_s / max_cost_cny（秒 / 元），统一折算成内部用的毫秒口径
      if (isNum(c.max_latency_s)) t.latency_ms = c.max_latency_s * 1000;
      if (isNum(c.max_cost_cny)) t.cost_cny = c.max_cost_cny;
    }
    return t;
  }

  /* ---------------- 数据访问 ---------------- */
  function lensBase(source) { return source === "sample" ? SAMPLE_BASE : LIVE_BASE; }
  function getArticle(id) {
    if (!state.lens || !Array.isArray(state.lens.articles)) return null;
    var key = String(id);
    for (var i = 0; i < state.lens.articles.length; i++) {
      var a = state.lens.articles[i];
      if (a && String(a.id) === key) return a;
    }
    return null;
  }
  function findNews(id) {
    if (typeof allNews === "undefined" || !Array.isArray(allNews)) return null;
    var key = String(id);
    for (var i = 0; i < allNews.length; i++) {
      if (allNews[i] && String(allNews[i].id) === key) return allNews[i];
    }
    return null;
  }
  function newsIdOf(node) {
    if (!node) return "";
    if (node.getAttribute && node.getAttribute("data-id")) return node.getAttribute("data-id");
    var li = node.closest ? node.closest("li[data-id]") : null;
    return li ? li.getAttribute("data-id") : "";
  }

  /* ---------------- 加载当期 lens ---------------- */
  function load(date) {
    var token = ++state.token;
    close(true);
    state.date = date || null;
    state.lens = null;
    state.source = null;
    syncCardActions();
    if (!date) return Promise.resolve(null);
    var rel = String(date).slice(0, 10) + ".json";
    return loadFirst(rel).then(function (res) {
      if (token !== state.token) return null;
      if (!res || !res.data || !Array.isArray(res.data.articles)) {
        state.lens = null;
        syncCardActions();
        return null;
      }
      state.lens = res.data;
      state.source = res.source;
      // 配置异步加载即可，不阻塞按钮显隐
      getConfig().catch(function () {});
      var after = res.source === "sample" ? applySampleOverlay(token) : Promise.resolve();
      return after.then(function () {
        if (token !== state.token) return null;
        syncCardActions();
        return state.lens;
      });
    });
  }

  // 样例模式：把 samples/news_overlay.json 里的 summary_v2 / summary_meta 补进当期新闻，
  // 用来预览「AI 摘要徽标 + 句级引用角标」。正式模式下 B 把字段写进 news.json，无需本文件。
  function applySampleOverlay(token) {
    return fetchJson(SAMPLE_BASE + "news_overlay.json").then(function (overlay) {
      if (token !== state.token || !overlay || !overlay.items) return;
      if (typeof allNews === "undefined" || !Array.isArray(allNews)) return;
      var patched = false;
      allNews.forEach(function (n) {
        if (!n) return;
        var ov = overlay.items[String(n.id)];
        if (!ov) return;
        if (!n.summary_v2 && isStr(ov.summary_v2)) { n.summary_v2 = ov.summary_v2; patched = true; }
        if (!n.summary_meta && ov.summary_meta) { n.summary_meta = ov.summary_meta; patched = true; }
      });
      // 只有当这次确实补进了字段才重渲染：切回样例期时 allNews 是新读的归档数据，
      // 会再次补一次并重绘；同一次加载内重复调用不会触发第二次重绘。
      if (patched && typeof applyView === "function") {
        // 重渲染卡片，让徽标与引用角标出现；保留当前筛选与排队
        applyView();
      }
    }).catch(function () { /* 没有 overlay 是正常情况 */ });
  }

  /* ---------------- 卡片按钮与徽标 ---------------- */
  function syncCardActions() {
    var list = document.getElementById("news-list");
    if (!list) return;
    var lis = list.querySelectorAll("li[data-id]");
    for (var i = 0; i < lis.length; i++) {
      var li = lis[i];
      var id = li.getAttribute("data-id");
      var has = !!(state.lens && getArticle(id));
      var btns = li.querySelectorAll(".btn-lens, .btn-chat");
      for (var j = 0; j < btns.length; j++) {
        var b = btns[j];
        if (b.classList.contains("btn-lens")) {
          b.hidden = !has;
          b.setAttribute("aria-expanded", has && state.openId === id ? "true" : "false");
        } else {
          b.hidden = !has;
        }
      }
    }
    closeAigcPop();
  }

  /* ---------------- 抽屉开合 ---------------- */
  function setExpanded(id, on) {
    if (!id) return;
    var list = document.getElementById("news-list");
    if (!list) return;
    var lis = list.querySelectorAll("li[data-id]");
    for (var i = 0; i < lis.length; i++) {
      if (lis[i].getAttribute("data-id") !== String(id)) continue;
      var b = lis[i].querySelector(".btn-lens");
      if (b) b.setAttribute("aria-expanded", on ? "true" : "false");
    }
  }

  function open(id, opts) {
    opts = opts || {};
    var article = getArticle(id);
    if (!article) return false;
    var key = String(id);
    // 记住触发者：抽屉关闭时把焦点还回去（T09）
    if (!state.openId) {
      var ae = document.activeElement;
      state.trigger = (ae && ae !== document.body && document.contains(ae) && ae.focus) ? ae : null;
    }
    if (state.openId && state.openId !== key) setExpanded(state.openId, false);
    state.openId = key;
    state.lastOpenId = key;
    closeAigcPop();
    render();
    var layer = document.getElementById("lens-drawer");
    var panel = document.getElementById("lens-panel");
    if (!layer || !panel) return false;
    layer.hidden = false;
    document.documentElement.classList.add("lens-open");
    setExpanded(key, true);
    try { panel.focus({ preventScroll: true }); } catch (e) { panel.focus(); }
    document.addEventListener("keydown", onKeydown, true);
    if (opts.focusQ) jumpQuote(String(opts.focusQ), false);
    if (opts.focusC) jumpComment(String(opts.focusC), false);
    return true;
  }

  // silent = true：只收起 UI，不归还焦点（用于切期、重渲染时）
  function close(silent) {
    var layer = document.getElementById("lens-drawer");
    var wasOpenId = state.openId;
    var wasTrigger = state.trigger;
    if (layer && !layer.hidden) layer.hidden = true;
    document.documentElement.classList.remove("lens-open");
    document.removeEventListener("keydown", onKeydown, true);
    if (wasOpenId) setExpanded(wasOpenId, false);
    state.openId = null;
    state.trigger = null;
    if (silent === true) return;
    // 焦点归还（T09）：优先回到该卡片的「对照」按钮，触发器失效或不在卡片内时也稳定；
    // 卡片被重渲染 / 从引用角标或对话引用进入时，同样能回到卡片上的按钮。
    var target = null;
    if (wasOpenId) {
      var list = document.getElementById("news-list");
      if (list) {
        var lis = list.querySelectorAll("li[data-id]");
        for (var i = 0; i < lis.length; i++) {
          if (lis[i].getAttribute("data-id") === wasOpenId) {
            target = lis[i].querySelector(".btn-lens");
            break;
          }
        }
      }
    }
    if (!target && wasTrigger && document.contains(wasTrigger)) target = wasTrigger;
    if (target && target.focus && target.offsetParent !== null) {
      try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
    }
  }

  function isOpen() {
    var layer = document.getElementById("lens-drawer");
    return !!(layer && !layer.hidden);
  }

  function onKeydown(e) {
    if (!isOpen()) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== "Tab") return;
    var panel = document.getElementById("lens-panel");
    if (!panel) return;
    var nodes = panel.querySelectorAll(
      'a[href], button:not([disabled]):not([hidden]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'
    );
    var focusables = [];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.hidden) continue;
      if (n.offsetParent === null && n !== document.activeElement) continue;
      focusables.push(n);
    }
    if (!focusables.length) { e.preventDefault(); panel.focus(); return; }
    var first = focusables[0];
    var last = focusables[focusables.length - 1];
    var active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || active === panel) { e.preventDefault(); last.focus(); }
    } else if (active === last) {
      e.preventDefault(); first.focus();
    }
  }

  function setViewMode(mode) {
    if (mode !== "compare" && mode !== "summary" && mode !== "raw") return;
    if (state.viewMode === mode) return;
    state.viewMode = mode;
    syncModeRadios();
    if (isOpen()) renderBody();
  }
  function syncModeRadios() {
    var inputs = document.querySelectorAll('#lens-drawer input[name="lens-mode"]');
    for (var i = 0; i < inputs.length; i++) {
      inputs[i].checked = inputs[i].value === state.viewMode;
    }
  }

  /* ---------------- 渲染 ---------------- */
  function render() {
    var article = getArticle(state.openId);
    if (!article) return;
    var news = findNews(state.openId);
    setText("lens-title", (news && (news.title_zh || news.title)) || "新闻对照");
    var tag = document.getElementById("lens-sample-tag");
    if (tag) tag.hidden = state.source !== "sample";
    syncModeRadios();
    renderBody();
    syncFooter(article, news);
  }

  function renderBody() {
    var body = document.getElementById("lens-body");
    if (!body) return;
    var article = getArticle(state.openId);
    if (!article) return;
    var news = findNews(state.openId);
    body.innerHTML = "";
    var mode = state.viewMode;
    if (mode === "compare" || mode === "summary") body.appendChild(blockSummary(article, news));
    if (mode === "compare" || mode === "raw") {
      body.appendChild(blockRaw(article, news));
      body.appendChild(blockOpinion(article, news));
    }
    var pm = blockPeriodMetrics();
    if (pm) body.appendChild(pm);
  }

  function syncFooter(article, news) {
    var chatBtn = document.getElementById("lens-chat-btn");
    if (chatBtn) {
      chatBtn.hidden = !(article && state.openId);
      chatBtn.setAttribute("data-id", state.openId || "");
    }
    var exp = document.getElementById("lens-export-btn");
    if (exp) exp.hidden = !article;
    var origin = document.getElementById("lens-origin-link");
    if (origin) {
      var url = news && typeof news.url === "string" ? news.url : "";
      if (/^https?:\/\//i.test(url)) {
        origin.href = url;
        origin.hidden = false;
      } else {
        origin.removeAttribute("href");
        origin.hidden = true;
      }
    }
  }

  /* ---- 小部件 ---- */
  function citeBtn(qid, id, label) {
    var b = el("button", "cite-ref", qid);
    b.type = "button";
    b.setAttribute("data-q", qid);
    b.setAttribute("data-id", String(id));
    b.setAttribute("aria-label", "定位到原文关键句 " + qid);
    if (label) b.title = label;
    return b;
  }
  function appendTextWithRefs(container, text, id) {
    var re = /\[(q\d+)\]/g;
    var last = 0;
    var m;
    while ((m = re.exec(text))) {
      if (m.index > last) container.appendChild(document.createTextNode(text.slice(last, m.index)));
      container.appendChild(citeBtn(m[1], id));
      last = m.index + m[0].length;
    }
    if (last < text.length) container.appendChild(document.createTextNode(text.slice(last)));
  }
  function quoteIdsIn(text) {
    var out = [];
    var re = /\[(q\d+)\]/g;
    var m;
    while ((m = re.exec(String(text || "")))) if (out.indexOf(m[1]) === -1) out.push(m[1]);
    return out;
  }
  // 摘要里被引用的 qid 集合（claims 优先，退回 summary_v2 的文内角标）
  function citedQids(article, news) {
    var set = Object.create(null);
    if (article && Array.isArray(article.claims)) {
      article.claims.forEach(function (c) {
        if (c && Array.isArray(c.qids)) c.qids.forEach(function (q) { set[String(q)] = true; });
      });
    }
    if (!Object.keys(set).length && news && isStr(news.summary_v2)) {
      quoteIdsIn(news.summary_v2).forEach(function (q) { set[q] = true; });
    }
    return set;
  }
  function getSummaryMeta(article, news) {
    if (news && news.summary_meta && typeof news.summary_meta === "object") return news.summary_meta;
    if (article && article.summary_meta && typeof article.summary_meta === "object") return article.summary_meta;
    return null;
  }
  function fmtNum(v, unit) {
    if (!isNum(v)) return "—";
    if (unit === "pct") return (v * 100).toFixed(v === 1 || v === 0 ? 0 : 1) + "%";
    return v.toFixed(2);
  }
  function targetText(key, t) {
    if (key === "conflict_rate") return "报告值";
    if (key === "latency_cost") return "≤ " + (t.latency_ms / 1000) + " 秒、≤ ¥" + t.cost_cny;
    if (key === "polarity_gap" || key === "opinion_gap") return "≤ " + t[key];
    if (key === "key_fact_coverage" || key === "stability") return "≥ " + Math.round(t[key] * 100) + "%";
    if (key === "unsupported_rate") return "≤ " + Math.round(t[key] * 100) + "%";
    if (key === "stance_support_rate") return "= " + Math.round(t[key] * 100) + "%";
    return "—";
  }
  function valueText(key, v, unit) {
    if (key === "latency_cost") {
      if (v && typeof v === "object") {
        // 兼容 {latency_ms, cost_cny} 与正式数据的 {avg_latency_s, avg_cost_cny}
        var ms = isNum(v.latency_ms) ? v.latency_ms : (isNum(v.avg_latency_s) ? v.avg_latency_s * 1000 : null);
        var cost = isNum(v.cost_cny) ? v.cost_cny : (isNum(v.avg_cost_cny) ? v.avg_cost_cny : null);
        var a = ms != null ? (ms / 1000).toFixed(1) + " 秒" : "—";
        var b = cost != null ? "¥" + cost.toFixed(4) : "—";
        return a + " · " + b;
      }
      return isNum(v) ? v.toFixed(1) + " 秒" : "—";
    }
    return fmtNum(v, unit);
  }

  /* ---- 1) AI 摘要块 ---- */
  function blockSummary(article, news) {
    var wrap = el("section", "ln-block ln-summary");
    wrap.setAttribute("aria-label", "AI 摘要");

    var head = el("div", "ln-block-head");
    head.appendChild(el("h3", "ln-h", "AI 摘要"));
    var modeCode = (article.summary_mode && MODE_LABEL[article.summary_mode])
      ? MODE_LABEL[article.summary_mode] : (article.summary_mode || "");
    if (modeCode) head.appendChild(el("span", "ln-chip mode", modeCode));
    var meta = getSummaryMeta(article, news);
    if (meta) {
      var aigc = el("span", "ln-aigc", "AI 生成");
      aigc.title = "本摘要由模型生成，点击下方「生成信息」查看模型、提示词版本与生成时间";
      head.appendChild(aigc);
    }
    wrap.appendChild(head);

    // 冲突徽标（图标 + 文字，不只靠颜色）
    var flags = Array.isArray(article.conflict_flags) ? article.conflict_flags.filter(function (f) { return CONFLICT_META[f]; }) : [];
    var detail = null;
    if (flags.length) {
      var cfRow = el("div", "cf-row");
      var detailId = "lens-cf-detail";
      var badgeBtns = [];
      flags.forEach(function (f) {
        var cm = CONFLICT_META[f];
        var b = el("button", "cf-badge cf-" + f);
        b.type = "button";
        b.setAttribute("aria-expanded", "false");
        b.setAttribute("aria-controls", detailId);
        var ic = el("span", "cf-ic", cm.icon);
        ic.setAttribute("aria-hidden", "true");
        b.appendChild(ic);
        b.appendChild(el("span", "cf-tx", cm.label));
        cfRow.appendChild(b);
        badgeBtns.push(b);
      });
      detail = el("div", "cf-detail");
      detail.id = detailId;
      detail.hidden = true;
      detail.appendChild(el("div", "cf-detail-title", "判定依据（指标与阈值）"));
      flags.forEach(function (f) {
        detail.appendChild(conflictBasis(f, article, news));
      });
      detail.appendChild(el("p", "cf-detail-note", "阈值口径与指标计算统一由数据文件维护（data/lens/config.json），页面只展示不重算。"));
      badgeBtns.forEach(function (b) {
        b.addEventListener("click", function () {
          var on = detail.hidden;
          detail.hidden = !on;
          badgeBtns.forEach(function (x) { x.setAttribute("aria-expanded", on ? "true" : "false"); });
        });
      });
      wrap.appendChild(cfRow);
      wrap.appendChild(detail);
    }

    // 摘要正文：claims → summary_v2 → 现有 summary
    var claims = Array.isArray(article.claims) ? article.claims.filter(function (c) { return c && isStr(c.text); }) : [];
    if (claims.length) {
      var ol = el("ol", "ln-claims");
      claims.forEach(function (c) {
        var li = el("li", "ln-claim");
        var tx = el("span", "ln-claim-tx", c.text);
        li.appendChild(tx);
        var qids = Array.isArray(c.qids) ? c.qids : [];
        qids.forEach(function (q) { li.appendChild(citeBtn(String(q), article.id)); });
        ol.appendChild(li);
      });
      wrap.appendChild(ol);
    } else if (news && isStr(news.summary_v2)) {
      var p = el("p", "ln-summary-text");
      appendTextWithRefs(p, news.summary_v2, article.id);
      wrap.appendChild(p);
    } else if (news && isStr(news.summary)) {
      wrap.appendChild(el("p", "ln-summary-text", news.summary));
      wrap.appendChild(el("p", "ln-sub", "本期未生成证据绑定摘要，显示既有摘要文本。"));
    } else {
      wrap.appendChild(el("div", "ln-empty", "没有可展示的摘要文本。"));
    }

    // 单条指标（只展示）
    var sm = article.summary_metrics && typeof article.summary_metrics === "object" ? article.summary_metrics : null;
    if (sm) {
      var row = el("div", "ln-metrics-mini");
      [["polarity_gap", "极性差"], ["key_fact_coverage", "关键事实覆盖"], ["unsupported_rate", "无依据率"]].forEach(function (pair) {
        var k = pair[0];
        if (!isNum(sm[k])) return;
        var t = thresholds()[k];
        var ok = k === "key_fact_coverage" ? sm[k] >= t : sm[k] <= t;
        var chip = el("span", "ln-mk " + (ok ? "ok" : "bad"));
        chip.appendChild(el("span", "ln-mk-k", pair[1]));
        chip.appendChild(el("span", "ln-mk-v", fmtNum(sm[k], k === "polarity_gap" ? "num" : "pct")));
        chip.appendChild(el("span", "ln-mk-s", ok ? "达标" : "超阈值"));
        row.appendChild(chip);
      });
      if (row.children.length) wrap.appendChild(row);
    }

    // 生成信息（summary_meta）
    var det = el("details", "ln-meta");
    det.appendChild(el("summary", "", "生成信息"));
    var list = el("dl", "ln-meta-list");
    function metaRow(k, v) {
      if (v == null || v === "") return;
      list.appendChild(el("dt", "", k));
      list.appendChild(el("dd", "", String(v)));
    }
    if (meta) {
      metaRow("档位", (MODE_LABEL[meta.mode] || meta.mode) + (meta.mode_effective && meta.mode_effective !== meta.mode ? " → 实际 " + meta.mode_effective : ""));
      metaRow("模型", meta.model);
      metaRow("提示词版本", meta.prompt_version);
      if (isNum(meta.temperature)) metaRow("温度 / 最大输出", meta.temperature + " / " + (meta.max_tokens != null ? meta.max_tokens : "—"));
      metaRow("生成时间（北京）", fmtBeijingSafe(meta.generated_at));
      if (isNum(meta.input_chars) || isNum(meta.output_tokens)) metaRow("输入字数 / 输出 tokens", (meta.input_chars != null ? meta.input_chars : "—") + " / " + (meta.output_tokens != null ? meta.output_tokens : "—"));
      if (meta.validation) metaRow("程序校验", (meta.validation.passed ? "通过" : "未通过") + (meta.validation.retries != null ? "（重试 " + meta.validation.retries + " 次）" : ""));
      metaRow("人工复核", meta.review_status);
      metaRow("配置哈希", meta.config_hash);
    } else {
      metaRow("档位", (MODE_LABEL[article.summary_mode] || article.summary_mode) || "—");
      metaRow("生成时间（北京）", fmtBeijingSafe(state.lens && state.lens.generated_at));
      metaRow("配置哈希", state.lens && state.lens.config_hash);
      var note = el("dd", "ln-meta-note", "news.json 未提供 summary_meta，生成信息仅显示 lens 侧字段。");
      list.appendChild(note);
    }
    det.appendChild(list);
    wrap.appendChild(det);

    return wrap;
  }

  // 单条冲突的判定依据文本（优先用 B 写入的 conflict_evidence，否则按指标与阈值拼）
  function conflictBasis(flag, article, news) {
    var cm = CONFLICT_META[flag];
    var t = thresholds();
    var ev = article.conflict_evidence && article.conflict_evidence[flag];
    var sm = article.summary_metrics || {};
    var item = el("div", "cf-item cf-item-" + flag);
    var head = el("div", "cf-item-head");
    var ic = el("span", "cf-ic", cm.icon);
    ic.setAttribute("aria-hidden", "true");
    head.appendChild(ic);
    head.appendChild(el("strong", "", cm.label));
    item.appendChild(head);
    if (ev && typeof ev === "object") {
      var vt = valueText(ev.metric || cm.metric, ev.value, cm.unit);
      var tt = ev.metric && t[ev.metric] != null ? targetText(ev.metric, t) : "";
      var line = vt + (tt ? "（阈值 " + tt + "）" : "");
      item.appendChild(el("div", "cf-item-line", line));
      if (isStr(ev.note)) item.appendChild(el("p", "cf-item-note", ev.note));
      return item;
    }
    if (cm.metric && isNum(sm[cm.metric])) {
      item.appendChild(el("div", "cf-item-line", valueText(cm.metric, sm[cm.metric], cm.unit) + "（阈值 " + targetText(cm.metric, t) + "）"));
      return item;
    }
    if (flag === "X") {
      item.appendChild(el("div", "cf-item-line", "不同来源对同一事件的叙述存在明显差异。"));
    } else {
      item.appendChild(el("div", "cf-item-line", "本期数据未附该项指标数值，仅展示标签。"));
    }
    return item;
  }

  /* ---- 2) 原文关键句块 ---- */
  function blockRaw(article, news) {
    var wrap = el("section", "ln-block ln-raw");
    wrap.setAttribute("aria-label", "原文关键句");
    var quotes = Array.isArray(article.source_quotes) ? article.source_quotes.filter(function (q) { return q && isStr(q.text); }) : [];
    var cited = citedQids(article, news);

    var head = el("div", "ln-block-head");
    head.appendChild(el("h3", "ln-h", "原文关键句"));
    head.appendChild(el("span", "ln-chip", "共 " + quotes.length + " 句"));
    wrap.appendChild(head);

    var am = article.article_meta && typeof article.article_meta === "object" ? article.article_meta : {};
    var metaBits = [];
    if (isStr(am.site)) metaBits.push(am.site);
    if (isStr(am.published_at)) metaBits.push("发布 " + fmtBeijingSafe(am.published_at));
    if (isStr(am.fetched_at)) metaBits.push("抓取 " + fmtBeijingSafe(am.fetched_at));
    if (metaBits.length) wrap.appendChild(el("p", "ln-sub", metaBits.join(" · ")));

    if (!quotes.length) {
      wrap.appendChild(el("div", "ln-empty", "本篇暂无原文摘录。"));
    } else {
      var ol = el("ol", "ln-quotes");
      quotes.forEach(function (q) {
        var qid = String(q.qid || "");
        var li = el("li", "ln-quote" + (cited[qid] ? " is-cited" : ""));
        li.id = "lens-q-" + qid;
        li.setAttribute("data-qid", qid);
        li.tabIndex = -1;
        var tag = el("span", "q-tag", qid);
        tag.title = "原文关键句 " + qid;
        li.appendChild(tag);
        var tx = el("span", "q-text", q.text);
        li.appendChild(tx);
        if (isNum(q.para_index)) li.appendChild(el("span", "q-para", "第 " + (q.para_index + 1) + " 段"));
        if (cited[qid]) li.appendChild(el("span", "q-cited-mark", "被摘要引用"));
        ol.appendChild(li);
      });
      wrap.appendChild(ol);
    }

    var facts = Array.isArray(article.key_facts) ? article.key_facts.filter(function (f) { return f && isStr(f.value); }) : [];
    var det = el("details", "ln-facts");
    det.appendChild(el("summary", "", "关键事实（" + facts.length + " 项）"));
    if (!facts.length) {
      det.appendChild(el("div", "ln-empty", "本篇未结构化关键事实。"));
    } else {
      var ul = el("ul", "ln-fact-list");
      facts.forEach(function (f) {
        var li = el("li", "ln-fact");
        li.appendChild(el("span", "ln-fact-t", FACT_LABEL[f.type] || f.type || "事实"));
        li.appendChild(el("span", "ln-fact-v", String(f.value)));
        if (isStr(f.qid)) li.appendChild(citeBtn(String(f.qid), article.id));
        ul.appendChild(li);
      });
      det.appendChild(ul);
    }
    wrap.appendChild(det);
    return wrap;
  }

  /* ---- 3) 读者评论摘要块 ---- */
  function blockOpinion(article, news) {
    var wrap = el("section", "ln-block ln-opinion");
    wrap.setAttribute("aria-label", "读者评论摘要");
    var stats = article.comment_stats && typeof article.comment_stats === "object" ? article.comment_stats : {};
    var cs = isStr(stats.status) ? stats.status : "";
    var op = article.opinion_summary && typeof article.opinion_summary === "object" ? article.opinion_summary : null;
    if (op && isStr(op.comment_status)) cs = op.comment_status;
    if (!cs) cs = op ? "ok" : "none";
    var total = isNum(stats.total) ? stats.total : (op && op.volume && isNum(op.volume.total) ? op.volume.total : (Array.isArray(article.comments) ? article.comments.length : 0));

    var head = el("div", "ln-block-head");
    head.appendChild(el("h3", "ln-h", "读者评论 AI 摘要"));
    if (op && cs === "ok") head.appendChild(el("span", "ln-aigc", "AI 生成"));
    wrap.appendChild(head);

    if (cs !== "ok" || !op) {
      // T07：不足 5 条不生成摘要，仍需显示样本量
      var box = el("div", "ln-empty");
      box.appendChild(el("div", "ln-empty-t", cs === "insufficient" ? "公开评论不足，暂不生成摘要" : "暂无公开评论，暂不生成摘要"));
      box.appendChild(el("div", "ln-empty-d", "已采集公开评论 " + total + " 条" +
        (cs === "insufficient" ? "（少于 5 条，按规则不生成评论摘要）" : "")));
      wrap.appendChild(box);
      appendCommentList(wrap, article, "已采集评论（" + (Array.isArray(article.comments) ? article.comments.length : 0) + " 条）", false);
      wrap.appendChild(el("p", "ln-sub", "评论摘要基于公开评论自动生成，不代表本台立场。"));
      return wrap;
    }

    var vol = op.volume && typeof op.volume === "object" ? op.volume : {};
    var volTotal = isNum(vol.total) ? vol.total : total;
    wrap.appendChild(el("p", "ln-volume", "基于 " + volTotal + " 条公开评论" +
      (Array.isArray(vol.platforms) && vol.platforms.length ? "（" + vol.platforms.join("、") + "）" : "")));

    // 情感分布条：颜色 + 文字 + 百分比，不只靠颜色区分
    var sent = op.sentiment && typeof op.sentiment === "object" ? op.sentiment : null;
    if (sent && (isNum(sent.pos) || isNum(sent.neg) || isNum(sent.neu))) {
      var pos = isNum(sent.pos) ? sent.pos : 0;
      var neg = isNum(sent.neg) ? sent.neg : 0;
      var neu = isNum(sent.neu) ? sent.neu : 0;
      var sum = pos + neg + neu;
      if (sum > 0) {
        var pct = function (v) { return Math.round((v / sum) * 100); };
        var barWrap = el("div", "sent-wrap");
        var bar = el("div", "sent-bar");
        bar.setAttribute("role", "img");
        bar.setAttribute("aria-label", "评论情感分布：正面 " + pct(pos) + "%，负面 " + pct(neg) + "%，中性 " + pct(neu) + "%");
        [["pos", "正面", pos], ["neg", "负面", neg], ["neu", "中性", neu]].forEach(function (seg) {
          var s = el("span", "sent-seg sent-" + seg[0]);
          s.style.width = pct(seg[2]) + "%";
          if (pct(seg[2]) > 0) s.title = seg[1] + " " + pct(seg[2]) + "%";
          bar.appendChild(s);
        });
        barWrap.appendChild(bar);
        var legend = el("div", "sent-legend");
        [["pos", "正面"], ["neg", "负面"], ["neu", "中性"]].forEach(function (seg) {
          var item = el("span", "sent-lg-item");
          var dot = el("i", "sent-dot sent-" + seg[0]);
          dot.setAttribute("aria-hidden", "true");
          item.appendChild(dot);
          item.appendChild(document.createTextNode(seg[1] + " " + pct(sent[seg[0]] || 0) + "%"));
          legend.appendChild(item);
        });
        if (isNum(sent.score)) legend.appendChild(el("span", "sent-score", "情感分 " + (sent.score > 0 ? "+" : "") + sent.score.toFixed(2)));
        barWrap.appendChild(legend);
        wrap.appendChild(barWrap);
      }
    }

    if (isStr(op.text)) wrap.appendChild(el("p", "ln-op-text", op.text));

    // 主要理由与支撑评论
    var stances = Array.isArray(op.stances) ? op.stances.filter(function (s) { return s && isStr(s.label); }) : [];
    if (stances.length) {
      wrap.appendChild(el("div", "ln-sub-h", "主要观点与支撑"));
      var ul = el("ul", "ln-stances");
      var byCid = commentIndex(article);
      stances.forEach(function (s) {
        var li = el("li", "ln-stance");
        var top = el("div", "ln-stance-top");
        top.appendChild(el("span", "ln-stance-lb", s.label));
        var n = isNum(s.support_count) ? s.support_count : (Array.isArray(s.support_cids) ? s.support_cids.length : 0);
        top.appendChild(el("span", "ln-stance-n", n + " 条评论支撑"));
        li.appendChild(top);
        var cids = Array.isArray(s.support_cids) ? s.support_cids : [];
        if (cids.length) {
          var det = el("details", "ln-support");
          det.appendChild(el("summary", "", "查看支撑评论（" + cids.length + " 条）"));
          var sul = el("ul", "ln-support-list");
          cids.forEach(function (cid) {
            var c = byCid[String(cid)];
            sul.appendChild(commentLi(cid, c));
          });
          det.appendChild(sul);
          li.appendChild(det);
        }
        ul.appendChild(li);
      });
      wrap.appendChild(ul);
    }

    // 代表评论
    var reps = Array.isArray(op.representative_cids) ? op.representative_cids : [];
    if (reps.length) {
      var byCid2 = commentIndex(article);
      var det2 = el("details", "ln-reps");
      det2.appendChild(el("summary", "", "代表评论（" + reps.length + " 条）"));
      var rul = el("ul", "ln-comment-list");
      reps.forEach(function (cid) { rul.appendChild(commentLi(cid, byCid2[String(cid)])); });
      det2.appendChild(rul);
      wrap.appendChild(det2);
    }

    appendCommentList(wrap, article, "全部已采集评论（" + (Array.isArray(article.comments) ? article.comments.length : 0) + " 条）", true);

    var v = op.validation && typeof op.validation === "object" ? op.validation : null;
    if (v) {
      wrap.appendChild(el("p", "ln-sub", "支撑校验：" + (v.passed ? "通过" : "未通过") +
        (isNum(v.supported_ratio) ? "（有支撑理由比例 " + Math.round(v.supported_ratio * 100) + "%）" : "")));
    }
    if (isStr(op.coverage_note)) wrap.appendChild(el("p", "ln-sub ln-coverage", op.coverage_note));
    wrap.appendChild(el("p", "ln-sub", "评论摘要基于公开评论自动生成，不代表本台立场；生成时间 " + fmtBeijingSafe(state.lens && state.lens.generated_at) + "。"));
    return wrap;
  }

  function commentIndex(article) {
    var map = Object.create(null);
    if (article && Array.isArray(article.comments)) {
      article.comments.forEach(function (c) { if (c && c.cid != null) map[String(c.cid)] = c; });
    }
    return map;
  }
  function commentLi(cid, c) {
    var li = el("li", "ln-comment");
    li.id = "lens-c-" + String(cid);
    li.tabIndex = -1;
    li.setAttribute("data-cid", String(cid));
    var head = el("div", "ln-comment-head");
    head.appendChild(el("span", "ln-cid", String(cid)));
    if (c) {
      if (isStr(c.platform)) head.appendChild(el("span", "ln-cmeta", c.platform));
      if (isNum(c.likes)) head.appendChild(el("span", "ln-cmeta", "赞 " + c.likes));
      if (isStr(c.created_at)) head.appendChild(el("span", "ln-cmeta", fmtBeijingSafe(c.created_at)));
    }
    li.appendChild(head);
    li.appendChild(el("p", "ln-ctext", c && isStr(c.text) ? c.text : "（未找到该评论原文）"));
    return li;
  }
  function appendCommentList(parent, article, title, open) {
    var list = Array.isArray(article.comments) ? article.comments : [];
    if (!list.length) return;
    var det = el("details", "ln-all-comments");
    if (open) det.open = false;
    det.appendChild(el("summary", "", title));
    var ul = el("ul", "ln-comment-list");
    list.forEach(function (c) { if (c) ul.appendChild(commentLi(c.cid, c)); });
    det.appendChild(ul);
    parent.appendChild(det);
  }

  /* ---- 4) 整期指标（只展示） ---- */
  function blockPeriodMetrics() {
    var metrics = state.lens && state.lens.metrics && typeof state.lens.metrics === "object" ? state.lens.metrics : null;
    if (!metrics) return null;   // 指标字段缺失：整块不渲染（表 30）
    var wrap = el("section", "ln-block ln-period");
    wrap.setAttribute("aria-label", "本期对照指标");
    var det = el("details", "pm-details");
    var n = isNum(metrics.n_articles) ? metrics.n_articles : (Array.isArray(state.lens.articles) ? state.lens.articles.length : 0);
    det.appendChild(el("summary", "", "本期对照指标（" + n + " 篇已对照）"));
    var t = thresholds();
    var list = el("div", "pm-list");
    PERIOD_METRICS.forEach(function (m) {
      var item = metrics[m.key];
      if (!item || typeof item !== "object" || !("value" in item)) return;
      var row = el("div", "pm-row");
      row.appendChild(el("span", "pm-name", m.label));
      row.appendChild(el("span", "pm-val", valueText(m.key, item.value, m.unit)));
      row.appendChild(el("span", "pm-target", "目标 " + targetText(m.key, t)));
      var na = item.value == null;
      var pass = na ? "样本不足" : (item.pass === true ? "达标" : (item.pass === false ? "未达标" : "报告值"));
      var st = el("span", "pm-pass " + (item.pass === true ? "is-ok" : (item.pass === false ? "is-bad" : "is-na")), pass);
      row.appendChild(st);
      list.appendChild(row);
    });
    // 逐条证据核对：兼容 metrics.agreement 与 metrics.review_sample.agreement 两种写法
    var rs = metrics.review_sample;
    var rsNum = isNum(rs) ? rs : (rs && typeof rs === "object" && isNum(rs.reviewed) ? rs.reviewed : null);
    var agree = isNum(metrics.agreement) ? metrics.agreement : (rs && typeof rs === "object" && isNum(rs.agreement) ? rs.agreement : null);
    if (rsNum != null || agree != null) {
      var noteText;
      if (rsNum === 0 && agree == null) {
        noteText = "本期未逐条证据核对，不虚报一致率。";
      } else {
        noteText = "逐条证据核对 " + (rsNum != null ? rsNum + " 条" : "—") +
          (agree != null ? "，一致率 " + Math.round(agree * 100) + "%（证据核对口径）" : "") + "。";
      }
      var note = el("p", "pm-note", noteText);
      list.appendChild(note);
    }
    det.appendChild(list);
    wrap.appendChild(det);
    return wrap;
  }

  /* ---------------- 引用 / 评论跳转 ---------------- */
  function openAncestorDetails(node) {
    var p = node ? node.parentNode : null;
    while (p && p !== document.body) {
      if (p.tagName === "DETAILS") p.open = true;
      p = p.parentNode;
    }
  }
  function flash(node) {
    if (!node) return;
    node.classList.remove("is-flash");
    // 重启动画（reduced-motion 下由 CSS 改为静态边框）
    /* eslint-disable no-unused-expressions */
    node.offsetWidth;
    node.classList.add("is-flash");
    if (node._wpdFlashTimer) clearTimeout(node._wpdFlashTimer);
    node._wpdFlashTimer = setTimeout(function () { node.classList.remove("is-flash"); }, 2200);
  }
  function scrollAndFocus(node, smooth) {
    if (!node) return false;
    openAncestorDetails(node);
    try {
      node.scrollIntoView({ block: "center", behavior: (smooth && !reducedMotion()) ? "smooth" : "auto" });
    } catch (e) { node.scrollIntoView(); }
    flash(node);
    try { node.focus({ preventScroll: true }); } catch (e2) { node.focus(); }
    var live = document.getElementById("lens-live");
    if (live) {
      live.textContent = node.id.indexOf("lens-q-") === 0
        ? "已定位到原文关键句 " + node.getAttribute("data-qid")
        : "已定位到评论 " + node.getAttribute("data-cid");
    }
    return true;
  }
  function jumpQuote(qid, smooth) {
    if (!qid) return false;
    var node = document.getElementById("lens-q-" + qid);
    if (!node && state.viewMode === "summary") {
      setViewMode("compare");
      node = document.getElementById("lens-q-" + qid);
    }
    return scrollAndFocus(node, smooth);
  }
  function jumpComment(cid, smooth) {
    if (!cid) return false;
    var node = document.getElementById("lens-c-" + cid);
    if (!node && state.viewMode === "summary") {
      setViewMode("compare");
      node = document.getElementById("lens-c-" + cid);
    }
    return scrollAndFocus(node, smooth);
  }
  // 概览 refs：定位到列表里的对应卡片
  function jumpCard(id) {
    var list = document.getElementById("news-list");
    if (!list || !id) return false;
    var lis = list.querySelectorAll("li[data-id]");
    for (var i = 0; i < lis.length; i++) {
      if (lis[i].getAttribute("data-id") !== String(id)) continue;
      var li = lis[i];
      try { li.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" }); } catch (e) { li.scrollIntoView(); }
      li.classList.remove("is-ref-flash");
      /* eslint-disable no-unused-expressions */
      li.offsetWidth;
      li.classList.add("is-ref-flash");
      if (li._wpdRefTimer) clearTimeout(li._wpdRefTimer);
      li._wpdRefTimer = setTimeout(function () { li.classList.remove("is-ref-flash"); }, 2000);
      try { li.focus({ preventScroll: true }); } catch (e2) {}
      return true;
    }
    return false;
  }

  /* ---------------- 证据导出（T21） ---------------- */
  function exportEvidence() {
    var article = getArticle(state.openId);
    if (!article) return;
    var news = findNews(state.openId);
    var meta = getSummaryMeta(article, news);
    var base = state.source === "sample" ? SAMPLE_BASE : LIVE_BASE;
    var payload = {
      export_type: "wpd_lens_evidence",
      schema_version: "3.0",
      exported_at: new Date().toISOString(),
      date: state.date,
      article_id: String(article.id),
      title: (news && (news.title_zh || news.title)) || "",
      url: (news && news.url) || "",
      data_source: state.source,
      source_file: base + String(state.date).slice(0, 10) + ".json",
      config_hash: (meta && meta.config_hash) || (state.lens && state.lens.config_hash) || null,
      summary: {
        summary_v2: (news && news.summary_v2) || null,
        claims: article.claims || [],
        summary_mode: article.summary_mode || null,
        summary_metrics: article.summary_metrics || {},
        summary_meta: meta
      },
      source_quotes: article.source_quotes || [],
      key_facts: article.key_facts || [],
      article_meta: article.article_meta || {},
      comments: article.comments || [],
      comment_stats: article.comment_stats || {},
      opinion_summary: article.opinion_summary || null,
      conflict_flags: article.conflict_flags || [],
      conflict_evidence: article.conflict_evidence || null,
      period_metrics: (state.lens && state.lens.metrics) || null,
      thresholds: thresholds(),
      generated_at: (state.lens && state.lens.generated_at) || null
    };
    var text = JSON.stringify(payload, null, 2);
    var name = "wpd-evidence-" + String(state.date || "date").slice(0, 10) + "-" + String(article.id).replace(/[^A-Za-z0-9_-]/g, "_") + ".json";
    try {
      var blob = new Blob([text], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(function () {
        try { document.body.removeChild(a); } catch (e) {}
        URL.revokeObjectURL(url);
      }, 400);
    } catch (e) {
      // 极老浏览器兜底：新窗口显示，可手动另存
      var w = window.open("", "_blank");
      if (w) { w.document.write("<pre>" + text.replace(/</g, "&lt;") + "</pre>"); w.document.close(); }
    }
    announce("已导出该条证据 JSON：" + name);
  }
  function announce(msg) {
    var live = document.getElementById("lens-live");
    if (live) live.textContent = msg;
  }

  /* ---------------- 卡片徽标浮层 ---------------- */
  function closeAigcPop() {
    if (state.badgePop && state.badgePop.parentNode) state.badgePop.parentNode.removeChild(state.badgePop);
    state.badgePop = null;
    var badges = document.querySelectorAll(".aigc-badge[aria-expanded='true']");
    for (var i = 0; i < badges.length; i++) badges[i].setAttribute("aria-expanded", "false");
  }
  function toggleAigcPop(badge) {
    var id = newsIdOf(badge);
    var same = state.badgePop && state.badgePop.getAttribute("data-for") === id;
    closeAigcPop();
    if (same) return;
    var news = findNews(id);
    var meta = news && news.summary_meta && typeof news.summary_meta === "object" ? news.summary_meta : null;
    var acts = badge.parentNode;
    if (!acts) return;
    var pop = el("div", "aigc-pop");
    pop.setAttribute("data-for", id);
    pop.setAttribute("role", "note");
    var rows = meta ? [
      ["模型", meta.model],
      ["提示词版本", meta.prompt_version],
      ["生成时间", fmtBeijingSafe(meta.generated_at)],
      ["档位", (MODE_LABEL[meta.mode] || meta.mode || "") + (meta.mode_effective && meta.mode_effective !== meta.mode ? " → " + meta.mode_effective : "")]
    ] : [["生成信息", "缺失或不完整，不显示为 AI 摘要"]];
    rows.forEach(function (r) {
      if (!isStr(String(r[1] || ""))) return;
      var row = el("div", "aigc-pop-row");
      row.appendChild(el("span", "aigc-pop-k", r[0]));
      row.appendChild(el("span", "aigc-pop-v", String(r[1])));
      pop.appendChild(row);
    });
    acts.appendChild(pop);
    badge.setAttribute("aria-expanded", "true");
    state.badgePop = pop;
  }

  /* ---------------- 事件委托（重渲染不丢监听） ---------------- */
  function onClickDoc(e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var lensBtn = t.closest(".btn-lens");
    if (lensBtn) {
      e.preventDefault();
      closeAigcPop();
      open(newsIdOf(lensBtn));
      return;
    }
    var chatBtn = t.closest(".btn-chat");
    if (chatBtn) {
      e.preventDefault();
      closeAigcPop();
      if (state.openId) close(true);
      if (window.WpdChat) window.WpdChat.open(newsIdOf(chatBtn));
      return;
    }
    var cite = t.closest(".cite-ref");
    if (cite) {
      e.preventDefault();
      closeAigcPop();
      open(newsIdOf(cite), { focusQ: cite.getAttribute("data-q") });
      return;
    }
    var badge = t.closest(".aigc-badge");
    if (badge) {
      e.preventDefault();
      toggleAigcPop(badge);
      return;
    }
    var dref = t.closest(".digest-ref");
    if (dref) {
      e.preventDefault();
      jumpCard(dref.getAttribute("data-id"));
      return;
    }
    if (state.badgePop && !t.closest(".aigc-pop") && !t.closest(".aigc-badge")) closeAigcPop();
  }

  function onLayerClick(e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest("[data-lens-close]")) { close(); return; }
    if (t.closest("#lens-close")) { close(); return; }
    var chat = t.closest("#lens-chat-btn");
    if (chat) {
      var id = state.openId;
      if (id && window.WpdChat) {
        close(true);
        window.WpdChat.open(id);
      }
      return;
    }
    if (t.closest("#lens-export-btn")) { exportEvidence(); return; }
  }

  function init() {
    document.addEventListener("click", onClickDoc);
    var layer = document.getElementById("lens-drawer");
    if (layer) {
      layer.addEventListener("click", onLayerClick);
      layer.addEventListener("change", function (e) {
        var t = e.target;
        if (t && t.name === "lens-mode" && t.checked) setViewMode(t.value);
      });
    }
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.badgePop) { closeAigcPop(); }
    });
    // 主题切换不改数据；窗口尺寸变化时无需重排（纯 CSS 响应式）
  }

  window.WpdLens = {
    load: load,
    open: open,
    close: close,
    date: function () { return state.date; },
    source: function () { return state.source; },
    getConfig: getConfig,
    loadFirst: loadFirst,
    thresholds: thresholds,
    article: getArticle,
    findNews: findNews,
    jumpCard: jumpCard,
    openQuote: function (id, qid) { return open(id, { focusQ: qid }); }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
