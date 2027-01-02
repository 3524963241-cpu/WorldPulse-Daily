/* ============================================================
   WorldPulse Daily · 报纸翻开式开场（任务书 V1.0）
   自包含脚本：紧跟覆盖层 DOM 同步执行，不等 Leaflet/数据。
   状态机：idle → playing → (finishing) → finished | skipped
   播放规则：每会话自动一次；跳过按钮 / Esc / 点击任意处可跳过；
             首页「重播开场」可手动重播；4s 超时兜底防遮罩永挂。
   与 app.js 的唯一耦合：监听 window 事件 "wpd:news-loaded"
   （app.js 数据到位后派发），尽力把真实头条/日期搬上报纸封面。
   ============================================================ */
(function () {
  "use strict";

  var KEY = "wpd-intro-played";
  var TOTAL_MS = 4500;          // 与 css/intro.css 时间轴一致（整体放慢 ~1.6x）
  var FAILSAFE_MS = 6000;       // 任务书 §6：遮罩绝不能永久盖住网站
  var state = "idle";

  /* ---------- 覆盖层 DOM（模板化，重播时重建） ---------- */
  function buildVeil() {
    var veil = document.createElement("div");
    veil.id = "newspaper-intro";
    veil.className = "np-intro";
    veil.setAttribute("aria-label", "世界脉搏日报开场动画");
    veil.innerHTML =
      '<button id="skip-intro" type="button" class="np-skip">跳过动画</button>' +
      '<div class="np-stage">' +
        '<div class="np-paper">' +
          '<div class="np-half np-half-l">' +
            '<div class="np-face np-face-l">' +
              '<div class="np-col-label">THE WORLD TODAY</div>' +
              '<div class="np-col-rule"></div>' +
              '<div class="np-headline is-generic">今日世界</div>' +
              '<div class="np-text-lines"><i></i><i></i><i></i><i></i></div>' +
            '</div>' +
          '</div>' +
          '<div class="np-half np-half-r">' +
            '<div class="np-face np-face-r">' +
              '<span class="np-col-vertical">GLOBAL EDITION</span>' +
            '</div>' +
            '<div class="np-face np-back"></div>' +   /* 对折时的封面 = 右页纸背 */
          '</div>' +
          '<div class="np-crease"></div>' +
        '</div>' +
        '<div class="np-mast">' +
          '<div class="np-mast-edition">GLOBAL EDITION</div>' +
          '<div class="np-mast-title">WORLD PULSE DAILY</div>' +
          '<div class="np-mast-sub">世界脉搏日报</div>' +
          '<div class="np-mast-rule"></div>' +
          '<div class="np-mast-date"></div>' +
        '</div>' +
      '</div>';
    return veil;
  }

  /* 北京时间 YYYY-MM-DD（与全站口径一致，不依赖 app.js） */
  function beijingDayOf(d) {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Shanghai",
        year: "numeric", month: "2-digit", day: "2-digit",
      }).format(d || new Date());
    } catch (e) { return ""; }
  }

  /* ---------- 幂等清理（播放结束与跳过共用同一条路径） ---------- */
  var current = null;           // { veil, timers: [] }
  function finish(kind) {
    if (!current || state === "finished" || state === "skipped") return;
    state = (kind === "skip") ? "skipped" : "finished";
    current.timers.forEach(clearTimeout);
    var veil = current.veil;
    // 焦点管理：焦点若在即将移除的覆盖层内，先归还 body
    if (veil.contains(document.activeElement)) {
      if (document.activeElement && document.activeElement.blur) {
        document.activeElement.blur();
      }
    }
    veil.parentNode && veil.parentNode.removeChild(veil);
    document.body.classList.remove("wpd-enter");
    document.removeEventListener("keydown", onKey, true);
    current = null;
    try { sessionStorage.setItem(KEY, "1"); } catch (e) {}
  }
  function onKey(e) { if (e.key === "Escape") finish("skip"); }

  /* ---------- 播放 ---------- */
  function play() {
    if (current) return;                      // 幂等：正在播就不再叠一层
    state = "playing";
    var veil = buildVeil();
    document.body.appendChild(veil);

    var dateEl = veil.querySelector(".np-mast-date");
    if (dateEl) dateEl.textContent = beijingDayOf() + " · 全球新闻地图报";

    current = { veil: veil, timers: [] };
    document.body.classList.add("wpd-enter"); // 正文错峰落位

    // 事件接线：跳过按钮（可 Tab 聚焦）/ 点击任意处 / Esc
    veil.querySelector("#skip-intro").addEventListener("click", function () {
      finish("skip");
    });
    veil.addEventListener("click", function () { finish("skip"); }, { once: true });
    document.addEventListener("keydown", onKey, true);
    // 焦点交给跳过按钮：键盘用户第一下 Tab 就能落到有意义的位置
    var skipBtn = veil.querySelector("#skip-intro");
    if (skipBtn && skipBtn.focus) skipBtn.focus({ preventScroll: true });

    // 数据若已到达（重播场景），立即补头条；未到达则等事件
    if (window.__wpdNews && window.__wpdNews.top) applyNews(window.__wpdNews);

    // 收尾：放大淡出 → 摘除（媒体查询若禁了动画，直接移除也不出错）
    current.timers.push(setTimeout(function () {
      var stage = veil.querySelector(".np-stage");
      if (stage) stage.classList.add("is-leaving");
    }, 3600));
    current.timers.push(setTimeout(function () { finish("auto"); }, TOTAL_MS));
    current.timers.push(setTimeout(function () { finish("failsafe"); }, FAILSAFE_MS));
  }

  /* ---------- 真实头条联动（app.js 派发 wpd:news-loaded） ---------- */
  function applyNews(d) {
    if (!current) return;
    var head = current.veil.querySelector(".np-headline");
    if (head && d.top) {
      head.textContent = d.top;
      head.classList.remove("is-generic");
      head.title = d.top;
    }
    var dateEl = current.veil.querySelector(".np-mast-date");
    if (dateEl && d.date) dateEl.textContent = d.date + " · 全球新闻地图报";
  }
  window.addEventListener("wpd:news-loaded", function (e) {
    window.__wpdNews = e.detail || {};
    applyNews(window.__wpdNews);
  });

  /* ---------- 对外接口：首页「重播开场」 ---------- */
  window.WpdIntro = {
    replay: function () {
      // 重播不读、不写会话标记；状态机保证不会叠层
      if (current) return;
      play();
    },
  };
  // 事件委托：intro.js 执行时页脚还没解析出来，委托到 document 最稳
  document.addEventListener("click", function (e) {
    var t = e.target;
    if (t && t.closest && t.closest("#replay-intro")) {
      e.preventDefault();
      window.WpdIntro.replay();
    }
  });

  /* ---------- 自动播放：仅每会话首次 ---------- */
  var played = false;
  try { played = !!sessionStorage.getItem(KEY); } catch (e) {}
  if (played) return;
  if (window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    try { sessionStorage.setItem(KEY, "1"); } catch (e) {}
    return;                                   // 减动效：直接静态进入首页
  }
  play();
})();
