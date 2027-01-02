// ============================================================
// WorldPulse Daily · 方向一「问这条新闻」对话面板（A 侧 / WP6）
// ------------------------------------------------------------
// 职责：
//   1) 对话 UI：消息气泡、引用角标、模式（简明/深入）、发送中禁用
//   2) 只把请求发往无状态网关 POST /api/news-qa，前端不持有任何密钥
//   3) 429 保留对话并显示冷却倒计时（T17）；网关不可用/未配置 → 离线预生成问答（T15）
//      404（news_context_not_found）= 网关可达但未收录该条：只提示本条暂无在线问答，
//      不熔断、不切离线，问题放回输入框，可展开本条离线预生成问答（T23）
//   4) 引用角标点击：关闭对话 → 打开对照抽屉并定位到原句或评论
//   5) 消息只存在内存里，不写 localStorage / sessionStorage
//   6) 双轨三模式：brief/deep 依据本条材料（可定位引用）；open 背景解读
//      （可解释前因后果，材料外内容单独标注、不生成引用角标），按 ai_chat.modes 白名单显隐
// ============================================================
(function () {
  "use strict";

  var DEFAULT_NOTICE = "回答由 AI 生成，可能存在错误，请以原文为准。";
  var MAX_BYTES = 2048;
  var MODE_LIST = ["brief", "deep", "open"];

  var state = {
    id: null,
    date: null,
    messages: [],          // [{role:"user"|"assistant", content}] 仅当前会话
    sending: false,
    mode: "brief",
    modes: ["brief", "deep"],   // ai_chat.modes 声明后才启用 open，避免网关未升级时露出不可用模式
    gateway: "",
    config: null,
    qaItems: [],
    qaLoaded: false,
    staticMode: false,
    cooldownUntil: 0,
    cooldownTimer: null,
    trigger: null,
    token: 0,
    bootedFor: null,
    gwDown: { endpoint: "", until: 0 }   // 网关熔断：同一 endpoint 失败后 60 秒内不再等待超时
  };

  /* ---------------- 小工具 ---------------- */
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, txt) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  }
  function isStr(v) { return typeof v === "string" && v.trim().length > 0; }
  function byteLen(s) {
    try {
      if (window.TextEncoder) return new TextEncoder().encode(s).length;
    } catch (e) {}
    return s.length * 3;
  }
  function isOpen() {
    var p = $("chat-panel");
    return !!(p && !p.hidden);
  }
  function chatNotice() {
    return (state.config && state.config.labels && isStr(state.config.labels.chat_notice))
      ? state.config.labels.chat_notice : DEFAULT_NOTICE;
  }
  // 网关地址：B 侧交付字段为 ai_chat.endpoint（可带访问控制码的完整链接），兼容旧字段 gateway_url
  function resolveGateway(ai) {
    if (!ai || ai.enabled === false) return "";
    if (isStr(ai.endpoint)) return ai.endpoint.trim();
    if (isStr(ai.gateway_url)) return ai.gateway_url.trim();
    return "";
  }
  function isGatewayDown(gw) {
    return !!gw && state.gwDown.endpoint === gw && Date.now() < state.gwDown.until;
  }

  /* ---------------- 开合 ---------------- */
  function open(id) {
    if (!id) return;
    var key = String(id);
    if (state.id !== key) resetConversation(key);
    state.id = key;
    state.date = window.WpdLens && window.WpdLens.date ? window.WpdLens.date() : null;
    var news = window.WpdLens && window.WpdLens.findNews ? window.WpdLens.findNews(key) : null;
    var titleEl = $("chat-title");
    if (titleEl) titleEl.textContent = (news && (news.title_zh || news.title)) || "这条新闻";
    var notice = $("chat-notice");
    if (notice) notice.textContent = chatNotice();

    if (!isOpen()) {
      var ae = document.activeElement;
      state.trigger = (ae && ae !== document.body && document.contains(ae) && ae.focus) ? ae : null;
      var panel = $("chat-panel");
      panel.hidden = false;
      document.documentElement.classList.add("chat-open");
      document.addEventListener("keydown", onKeydown, true);
    }
    var box = $("chat-box");
    if (box) { try { box.focus({ preventScroll: true }); } catch (e) { box.focus(); } }
    // 同一条新闻重复打开：保留当前对话，不重新拉配置、不清空消息
    if (state.bootedFor === key) return;
    state.bootedFor = key;
    boot();
  }

  function resetConversation(id) {
    state.id = String(id);
    state.messages = [];
    state.sending = false;
    state.staticMode = false;
    state.qaItems = [];
    state.qaLoaded = false;
    state.bootedFor = null;
    state.cooldownUntil = 0;
    clearCooldownTimer();
    var msgs = $("chat-msgs");
    if (msgs) msgs.innerHTML = "";
  }

  function close(silent) {
    var panel = $("chat-panel");
    var wasOpen = isOpen();
    if (panel) panel.hidden = true;
    document.documentElement.classList.remove("chat-open");
    document.removeEventListener("keydown", onKeydown, true);
    clearCooldownTimer();
    var trg = state.trigger;
    state.trigger = null;
    if (silent === true || !wasOpen) return;
    // 焦点归还：优先回到该卡片的「问这条」按钮，其次才是触发者
    var target = null;
    if (state.id) {
      var list = $("news-list");
      if (list) {
        var lis = list.querySelectorAll("li[data-id]");
        for (var i = 0; i < lis.length; i++) {
          if (lis[i].getAttribute("data-id") === String(state.id)) {
            target = lis[i].querySelector(".btn-chat");
            break;
          }
        }
      }
    }
    if (!target && trg && document.contains(trg)) target = trg;
    if (target && target.focus && target.offsetParent !== null) {
      try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
    }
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
    var box = $("chat-box");
    if (!box) return;
    var nodes = box.querySelectorAll('button:not([disabled]):not([hidden]), textarea:not([disabled]), input:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])');
    var list = [];
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].hidden) continue;
      if (nodes[i].offsetParent === null && nodes[i] !== document.activeElement) continue;
      list.push(nodes[i]);
    }
    if (!list.length) { e.preventDefault(); box.focus(); return; }
    var first = list[0], last = list[list.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || document.activeElement === box) { e.preventDefault(); last.focus(); }
    } else if (document.activeElement === last) {
      e.preventDefault(); first.focus();
    }
  }

  /* ---------------- 初始化：配置、静态问答、可用性 ---------------- */
  function boot() {
    var token = ++state.token;
    state.staticMode = false;
    var cfgP = (window.WpdLens && window.WpdLens.getConfig)
      ? window.WpdLens.getConfig() : Promise.resolve({ data: null });
    var qaRel = state.date ? ("qa/" + String(state.date).slice(0, 10) + ".json") : null;
    var qaP = (qaRel && window.WpdLens && window.WpdLens.loadFirst)
      ? window.WpdLens.loadFirst(qaRel) : Promise.resolve(null);

    Promise.all([cfgP, qaP]).then(function (res) {
      if (token !== state.token) return;
      var cfgRes = res[0] || {};
      state.config = cfgRes.data || null;
      var qaRes = res[1];
      state.qaLoaded = true;
      state.qaItems = (qaRes && qaRes.data && Array.isArray(qaRes.data.items)) ? qaRes.data.items : [];
      var notice = $("chat-notice");
      if (notice) notice.textContent = chatNotice();

      var ai = state.config && state.config.ai_chat ? state.config.ai_chat : null;
      var gw = resolveGateway(ai);
      state.gateway = gw;
      var declared = ai && Array.isArray(ai.modes)
        ? ai.modes.filter(function (m) { return MODE_LIST.indexOf(m) !== -1; }) : [];
      state.modes = declared.length ? declared : ["brief", "deep"];
      var defMode = ai && ai.default_mode && state.modes.indexOf(ai.default_mode) !== -1 ? ai.default_mode : "brief";
      state.mode = defMode;
      syncModeRadios();

      var msgs = $("chat-msgs");
      if (msgs) msgs.innerHTML = "";

      if (!gw) {
        enterStaticMode("对话网关未配置，当前为离线预生成问答，不能自由提问。");
        return;
      }
      if (isGatewayDown(gw)) {
        enterStaticMode("对话网关刚刚请求失败（503 或网络不可达），暂用离线预生成问答；约 1 分钟后重新打开会再试。");
        return;
      }
      // 有网关：输入可用；把该条的离线问答当“推荐问题”
      setInputEnabled(true, "问问这条新闻：摘要依据是什么？评论怎么看？", "Enter 发送，Shift+Enter 换行。对话只保留在当前页面，不写入本地存储。");
      renderSuggestions();
      appendSystem(modeIntro());
    }).catch(function () {
      if (token !== state.token) return;
      state.qaLoaded = true;
      state.qaItems = [];
      state.gateway = "";
      enterStaticMode("对话服务暂时不可用，请稍后再试。");
    });
  }

  function syncModeRadios() {
    var inputs = document.querySelectorAll('#chat-panel input[name="chat-mode"]');
    for (var i = 0; i < inputs.length; i++) {
      var r = inputs[i];
      var allowed = state.modes.indexOf(r.value) !== -1;
      var lab = r.closest ? r.closest("label") : r.parentNode;
      if (lab) lab.hidden = !allowed;
      r.disabled = !allowed;
      r.checked = r.value === state.mode;
    }
  }

  /* 开场说明：按模式与是否有推荐问题给不同措辞，不误导读者以为下面一定有可点问题 */
  function modeIntro() {
    var has = itemsForArticle().length > 0;
    if (state.mode === "open") {
      return (has ? "背景解读：可以点下面的推荐问题，也可以自己输入。" : "背景解读：可以直接输入问题。")
        + "可结合公开背景解释前因后果；材料外内容会单独标注「背景知识」，不带引用角标。";
    }
    return (has ? "可以这样问下面的问题，也可以自己输入。"
                : "这条新闻暂无预置推荐问题，可以直接输入提问。")
      + "回答只依据这条新闻的原文摘录、摘要与评论摘要。";
  }

  function setInputEnabled(on, placeholder, hint) {
    var input = $("chat-input");
    var send = $("chat-send");
    if (input) {
      input.disabled = !on;
      if (placeholder) input.placeholder = placeholder;
    }
    if (send) {
      send.disabled = !on || state.sending || Date.now() < state.cooldownUntil;
      send.textContent = state.sending ? "发送中…" : "发送";
    }
    var hintEl = $("chat-hint");
    if (hintEl && hint) hintEl.textContent = hint;
  }

  function itemsForArticle() {
    var id = String(state.id || "");
    return state.qaItems.filter(function (it) { return it && String(it.news_id) === id && isStr(it.q) && isStr(it.a); });
  }

  /* 静态降级：只读的预生成问答列表（T15） */
  function enterStaticMode(reason) {
    state.staticMode = true;
    state.gateway = "";
    var msgs = $("chat-msgs");
    if (msgs) msgs.innerHTML = "";
    var bar = el("div", "chat-banner is-static");
    bar.appendChild(el("strong", "", "离线预生成问答"));
    bar.appendChild(el("span", "", reason));
    if (msgs) msgs.appendChild(bar);
    var items = itemsForArticle();
    if (!items.length) {
      if (msgs) msgs.appendChild(el("div", "chat-empty", "这条新闻暂无预生成问答，问答服务当前不可用。"));
    } else {
      var wrap = el("div", "chat-static-list");
      items.forEach(function (it) { wrap.appendChild(staticItem(it)); });
      if (msgs) msgs.appendChild(wrap);
    }
    setInputEnabled(false, "当前为离线预生成问答，输入框已停用", "以上问答为依据同一套提示词离线生成的预置问答，不调用模型接口，也不会上传你的输入。");
    if (msgs) msgs.scrollTop = 0;
  }

  function staticItem(it) {
    var det = el("details", "chat-static-item");
    var sum = el("summary", "", it.q);
    det.appendChild(sum);
    var body = el("div", "chat-static-body");
    var p = el("p", "chat-static-a", it.a);
    body.appendChild(p);
    var cits = citationsRow(it.citations);
    if (cits) body.appendChild(cits);
    det.appendChild(body);
    return det;
  }

  function renderSuggestions() {
    var msgs = $("chat-msgs");
    var items = itemsForArticle();
    if (!msgs || !items.length) return;
    var box = el("div", "chat-suggest");
    box.appendChild(el("div", "chat-suggest-h", "试试这样问"));
    var row = el("div", "chat-suggest-row");
    items.slice(0, 4).forEach(function (it) {
      var b = el("button", "chat-chip", it.q);
      b.type = "button";
      b.addEventListener("click", function () { send(it.q); });
      row.appendChild(b);
    });
    box.appendChild(row);
    msgs.appendChild(box);
  }

  /* ---------------- 消息渲染 ---------------- */
  function scrollBottom() {
    var msgs = $("chat-msgs");
    if (msgs) msgs.scrollTop = msgs.scrollHeight;
  }
  function appendSystem(text, cls) {
    var msgs = $("chat-msgs");
    if (!msgs) return null;
    var n = el("div", "chat-system " + (cls || ""), text);
    msgs.appendChild(n);
    scrollBottom();
    return n;
  }
  function appendUser(text) {
    var msgs = $("chat-msgs");
    if (!msgs) return null;
    var row = el("div", "chat-msg is-user");
    var bubble = el("div", "chat-bubble");
    bubble.appendChild(el("p", "chat-text", text));
    row.appendChild(bubble);
    msgs.appendChild(row);
    scrollBottom();
    return row;
  }
  function citationsRow(citations) {
    if (!Array.isArray(citations) || !citations.length) return null;
    var row = el("div", "chat-cites");
    row.appendChild(el("span", "chat-cites-h", "引用"));
    citations.forEach(function (c) {
      if (!c || !isStr(c.ref)) return;
      var type = c.type === "comment" ? "comment" : "quote";
      var b = el("button", "chat-cite" + (type === "comment" ? " is-comment" : ""));
      b.type = "button";
      b.setAttribute("data-type", type);
      b.setAttribute("data-ref", String(c.ref));
      b.textContent = (type === "comment" ? "评论 " : "原句 ") + c.ref;
      b.title = type === "comment" ? "查看评论原文" : "查看原文关键句";
      row.appendChild(b);
    });
    return row.children.length > 1 ? row : null;
  }
  function appendAssistant(answer, citations, meta, kind) {
    var msgs = $("chat-msgs");
    if (!msgs) return null;
    var isOpen = kind === "open";
    var row = el("div", "chat-msg is-bot" + (isOpen ? " is-open" : ""));
    var av = el("span", "chat-av", "AI");
    av.setAttribute("aria-hidden", "true");
    var bubble = el("div", "chat-bubble");
    if (isOpen) bubble.appendChild(el("div", "chat-open-tag", "背景解读 · 可能含材料外通识"));
    bubble.appendChild(el("p", "chat-text", answer));
    var cits = isOpen ? null : citationsRow(citations);
    if (cits) bubble.appendChild(cits);
    var metaBits = [];
    if (meta && isStr(meta.model)) metaBits.push(meta.model);
    if (meta && typeof meta.latency_ms === "number") metaBits.push((meta.latency_ms / 1000).toFixed(1) + " 秒");
    metaBits.push("AI 生成");
    bubble.appendChild(el("div", "chat-meta", metaBits.join(" · ")));
    row.append(av, bubble);
    msgs.appendChild(row);
    scrollBottom();
    return row;
  }
  function appendError(text, retryText) {
    var msgs = $("chat-msgs");
    if (!msgs) return null;
    var box = el("div", "chat-error");
    box.appendChild(el("span", "chat-error-t", text));
    if (isStr(retryText)) {
      var b = el("button", "chat-retry", "重试");
      b.type = "button";
      b.addEventListener("click", function () {
        if (state.sending || state.staticMode) return;
        if (box.parentNode) box.parentNode.removeChild(box);
        send(retryText);
      });
      box.appendChild(b);
    }
    msgs.appendChild(box);
    scrollBottom();
    return box;
  }

  /* 404：网关可达但未收录该条上下文（news_context_not_found）
     —— 只影响这一条：不熔断、不切离线、不丢问题（T23） */
  function showNotIndexed(raw) {
    var msgs = $("chat-msgs");
    if (!msgs) return;
    var box = el("div", "chat-error is-noctx");
    box.appendChild(el("span", "chat-error-t",
      "这条新闻暂无在线问答（网关未收录该条的上下文，404）。问题已放回输入框：可换一条新闻再问，或查看本条离线预生成问答。"));
    var items = itemsForArticle();
    if (items.length) {
      var b = el("button", "chat-retry", "看本条离线预生成问答");
      b.type = "button";
      b.addEventListener("click", function () {
        if (!box.parentNode) return;
        var wrap = el("div", "chat-static-list");
        items.forEach(function (it) { wrap.appendChild(staticItem(it)); });
        box.parentNode.insertBefore(wrap, box.nextSibling);
        b.disabled = true;
        b.textContent = "已展开离线预生成问答";
        scrollBottom();
      });
      box.appendChild(b);
    }
    msgs.appendChild(box);
    scrollBottom();
    // 问题放回输入框，输入框保持可用（不熔断、不切离线）
    var input = $("chat-input");
    if (input && !input.disabled && !input.value.trim()) input.value = raw;
    var sendBtn = $("chat-send");
    if (sendBtn && input && !input.disabled) sendBtn.disabled = !input.value.trim();
  }

  /* 400 + open：网关尚未升级，不支持背景解读。
     —— 只提示本模式不可用，不熔断、不切离线，问题放回输入框，可一键切回简明 */
  function showModeUnsupported(raw) {
    var msgs = $("chat-msgs");
    if (!msgs) return;
    var box = el("div", "chat-error is-nomode");
    box.appendChild(el("span", "chat-error-t",
      "网关暂不支持「背景解读」（返回 400）。请切回「简明」或「深入」再问；问题已放回输入框。"));
    var b = el("button", "chat-retry", "切回简明");
    b.type = "button";
    b.addEventListener("click", function () {
      state.mode = "brief";
      syncModeRadios();
      appendSystem(modeIntro());
      if (box.parentNode) box.parentNode.removeChild(box);
    });
    box.appendChild(b);
    msgs.appendChild(box);
    scrollBottom();
    var input = $("chat-input");
    if (input && !input.disabled && !input.value.trim()) input.value = raw;
    var sendBtn = $("chat-send");
    if (sendBtn && input && !input.disabled) sendBtn.disabled = !input.value.trim();
  }

  /* ---------------- 发送与网关调用 ---------------- */
  function setSending(on) {
    state.sending = on;
    var input = $("chat-input");
    var sendBtn = $("chat-send");
    if (sendBtn) {
      sendBtn.disabled = on || state.staticMode || !input || input.disabled || Date.now() < state.cooldownUntil;
      sendBtn.textContent = on ? "发送中…" : "发送";
    }
    var form = $("chat-form");
    if (form) form.classList.toggle("is-sending", on);
  }

  function send(text) {
    var input = $("chat-input");
    var raw = String(text != null ? text : (input ? input.value : "")).trim();
    if (!raw || state.sending || state.staticMode) return;
    // boot() 未完成前 gateway 还是空串，直接 fetch("") 会把当前页 HTML 当响应并误进离线熔断
    if (!state.gateway && !state.staticMode) return;
    if (Date.now() < state.cooldownUntil) {
      renderCooldown();
      return;
    }
    if (byteLen(raw) > MAX_BYTES) {
      appendError("问题过长（超过 2KB），请缩短后再试。");
      return;
    }
    state.messages.push({ role: "user", content: raw });
    appendUser(raw);
    if (input) input.value = "";
    setSending(true);

    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var timeoutMs = (state.config && state.config.ai_chat && state.config.ai_chat.timeout_ms) || 20000;
    var timedOut = false;
    var timer = setTimeout(function () {
      timedOut = true;
      if (ctrl) { try { ctrl.abort(); } catch (e) {} }
    }, timeoutMs);
    var payload = {
      date: state.date,
      news_id: String(state.id),
      messages: state.messages.slice(-12),
      mode: state.mode
    };
    var opts = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      cache: "no-store",
      mode: "cors",
      credentials: "omit"
    };
    if (ctrl) opts.signal = ctrl.signal;

    fetch(state.gateway, opts).then(function (res) {
      if (res.status === 429) {
        var ra = parseFloat(res.headers.get("Retry-After"));
        var err = new Error("rate limited");
        err.status = 429;
        err.retryAfter = isFinite(ra) && ra > 0 ? ra : 30;
        throw err;
      }
      if (!res.ok) {
        var e2 = new Error("HTTP " + res.status);
        e2.status = res.status;
        throw e2;
      }
      return res.json();
    }).then(function (data) {
      clearTimeout(timer);
      if (!data || !isStr(data.answer)) throw new Error("bad response");
      var kind = (data.answer_kind === "open" || data.mode === "open" || state.mode === "open") ? "open" : "grounded";
      state.messages.push({ role: "assistant", content: data.answer });
      appendAssistant(data.answer, data.citations, {
        model: data.model,
        latency_ms: data.latency_ms,
        request_id: data.request_id
      }, kind);
      setSending(false);
    }).catch(function (err) {
      clearTimeout(timer);
      // 把本轮用户消息从上下文里撤回：保留气泡可读，重试时不重复发送
      if (state.messages.length && state.messages[state.messages.length - 1].role === "user") state.messages.pop();
      setSending(false);
      var status = err && err.status;
      if (status === 429) {
        state.cooldownUntil = Date.now() + Math.max(5, Math.min(300, err.retryAfter || 30)) * 1000;
        appendError("请求过于频繁（429）：已保留对话内容，请在冷却结束后重试。", null);
        startCooldown();
        return;
      }
      // 网关未升级时 open 会返回 400：只提示本模式不支持，不熔断、不切离线
      if (status === 400 && state.mode === "open") {
        showModeUnsupported(raw);
        return;
      }
      // 404：网关可达但没有这一条的上下文，不是网关故障 → 不熔断、不切离线（T23）
      if (status === 404) {
        showNotIndexed(raw);
        return;
      }
      // 网关不可用：不暴露密钥、不改直连，降级到离线预生成问答（T15）
      if (state.gateway) state.gwDown = { endpoint: state.gateway, until: Date.now() + 60000 };
      state.gateway = "";
      var why = timedOut || (err && err.name === "AbortError")
        ? "对话网关响应超时，已切换为离线预生成问答。"
        : status === 503
          ? "对话网关返回 503（网关或模型暂不可用），已切换为离线预生成问答。"
          : "对话网关暂不可用（503 或网络不可达），已切换为离线预生成问答。";
      enterStaticMode(why + "约 1 分钟后重新打开会再试。");
    });
  }

  /* ---------------- 429 冷却提示 ---------------- */
  function clearCooldownTimer() {
    if (state.cooldownTimer) { clearInterval(state.cooldownTimer); state.cooldownTimer = null; }
  }
  function startCooldown() {
    clearCooldownTimer();
    renderCooldown();
    state.cooldownTimer = setInterval(function () {
      if (Date.now() >= state.cooldownUntil) {
        clearCooldownTimer();
        var bar = document.querySelector(".chat-cool");
        if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
        var input = $("chat-input");
        if (input && !input.disabled) setInputEnabled(true);
        return;
      }
      renderCooldown();
    }, 1000);
  }
  function renderCooldown() {
    var left = Math.max(0, Math.ceil((state.cooldownUntil - Date.now()) / 1000));
    var bar = document.querySelector(".chat-cool");
    if (!bar) {
      bar = el("div", "chat-cool");
      bar.setAttribute("role", "status");
      var msgs = $("chat-msgs");
      if (msgs) { msgs.appendChild(bar); scrollBottom(); }
    }
    bar.textContent = "请求过于频繁，请 " + left + " 秒后再试。";
    var sendBtn = $("chat-send");
    if (sendBtn) sendBtn.disabled = true;
  }

  /* ---------------- 引用跳转 ---------------- */
  function onCitationClick(e) {
    var t = e.target && e.target.closest ? e.target.closest(".chat-cite") : null;
    if (!t) return;
    e.preventDefault();
    var type = t.getAttribute("data-type");
    var ref = t.getAttribute("data-ref");
    var id = state.id;
    if (!id || !window.WpdLens) return;
    close(true);
    if (type === "comment") window.WpdLens.open(id, { focusC: ref });
    else window.WpdLens.open(id, { focusQ: ref });
  }

  /* ---------------- 绑定 ---------------- */
  function init() {
    var panel = $("chat-panel");
    var form = $("chat-form");
    var input = $("chat-input");
    if (!panel) return;
    panel.addEventListener("click", function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest("[data-chat-close]") || t.closest("#chat-close")) { close(); return; }
      var cite = t.closest(".chat-cite");
      if (cite) onCitationClick(e);
    });
    if (form) {
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        send();
      });
    }
    if (input) {
      input.addEventListener("keydown", function (e) {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          send();
        }
      });
    }
    panel.addEventListener("change", function (e) {
      var t = e.target;
      if (!t || t.name !== "chat-mode" || !t.checked) return;
      var v = MODE_LIST.indexOf(t.value) !== -1 && state.modes.indexOf(t.value) !== -1 ? t.value : "brief";
      if (v === state.mode) return;
      state.mode = v;               // 不清空对话，多轮上下文延续
      appendSystem(modeIntro());
    });
    // 输入变化：刷新发送按钮可用态
    if (input) {
      input.addEventListener("input", function () {
        var sendBtn = $("chat-send");
        if (sendBtn) sendBtn.disabled = state.sending || state.staticMode || !input.value.trim() || Date.now() < state.cooldownUntil;
      });
    }
  }

  window.WpdChat = {
    open: open,
    close: close,
    isOpen: isOpen,
    isStatic: function () { return state.staticMode; },
    mode: function () { return state.mode; },
    modes: function () { return state.modes.slice(); }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
