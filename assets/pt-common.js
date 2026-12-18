/* pt.html — interactions (theme, drawer, hero slider, check-in demo, filters, OHSA tabs, SVG charts, lightbox) */
(function () {
  "use strict";

  var root = document.documentElement;
  var CHART_DATA = {"META": {"aria": "4개월 대사회복 체성분 변화 그래프 (체중·체지방·골격근)", "labels": ["8월 5일", "8월 8일", "9월 29일", "11월 17일", "11월 24일", "12월 10일"], "tips": ["8월 5일", "8월 8일", "9월 29일", "11월 17일", "11월 24일", "12월 10일"], "weight": [73.1, 72.8, 71.5, 70.0, 69.5, 68.1], "muscle": [24.2, 24.4, 23.7, 24.7, 25.1, 24.3], "fat": [29.0, 28.4, 28.2, 25.0, 23.9, 23.9], "fatPct": [39.7, 39.0, 39.4, 35.7, 34.4, 35.1]}};

  /* ------------------------------------------------------------ theme */
  var themeBtns = Array.prototype.slice.call(document.querySelectorAll(".js-theme"));
  function syncTheme() {
    var isDark = root.getAttribute("data-theme") === "dark";
    themeBtns.forEach(function (btn) {
      btn.setAttribute("aria-pressed", isDark ? "false" : "true");
      btn.setAttribute("aria-label", isDark ? "라이트 모드로 전환 (현재 다크 모드)" : "다크 모드로 전환 (현재 라이트 모드)");
      btn.setAttribute("title", isDark ? "라이트 모드로 전환" : "다크 모드로 전환");
      var icon = btn.querySelector(".theme-icon");
      var label = btn.querySelector(".theme-label");
      if (icon) icon.textContent = isDark ? "☀" : "☾";
      if (label) label.textContent = isDark ? "라이트" : "다크";
    });
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", isDark ? "#101310" : "#f6f7f5");
  }
  function applyTheme(next) {
    root.setAttribute("data-theme", next);
    try { localStorage.setItem("mct-pt-theme", next); } catch (e) {}
    syncTheme();
  }
  themeBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      applyTheme(root.getAttribute("data-theme") === "dark" ? "light" : "dark");
    });
  });
  syncTheme();

  /* ------------------------------------------------------------ mobile drawer */
  var menuToggle = document.getElementById("menuToggle");
  var drawer = document.getElementById("mobileDrawer");
  function setDrawer(open) {
    if (!drawer || !menuToggle) return;
    drawer.classList.toggle("open", open);
    menuToggle.setAttribute("aria-expanded", open ? "true" : "false");
  }
  if (menuToggle && drawer) {
    menuToggle.addEventListener("click", function () {
      setDrawer(!drawer.classList.contains("open"));
    });
    drawer.querySelectorAll("a, button").forEach(function (el) {
      el.addEventListener("click", function () { setDrawer(false); });
    });
  }

  /* ------------------------------------------------------------ hero slider */
  var heroSlides = Array.prototype.slice.call(document.querySelectorAll(".hero-slide"));
  var heroDots = Array.prototype.slice.call(document.querySelectorAll(".hero-dot"));
  var heroIdx = 0;
  var heroTimer = null;
  var reduceMotion = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  function heroGo(i) {
    if (!heroSlides.length) return;
    heroIdx = (i + heroSlides.length) % heroSlides.length;
    heroSlides.forEach(function (s, k) { s.classList.toggle("is-active", k === heroIdx); });
    heroDots.forEach(function (d, k) {
      d.classList.toggle("is-active", k === heroIdx);
      d.setAttribute("aria-current", k === heroIdx ? "true" : "false");
    });
  }
  function heroRestart() {
    if (reduceMotion || heroSlides.length < 2) return;
    clearInterval(heroTimer);
    heroTimer = setInterval(function () {
      if (!document.hidden) heroGo(heroIdx + 1);
    }, 6000);
  }
  heroDots.forEach(function (dot, k) {
    dot.addEventListener("click", function () { heroGo(k); heroRestart(); });
  });
  heroGo(0);
  heroRestart();

  /* ------------------------------------------------------------ 10초 체크인 데모 */
  var checkinState = { cond: "보통", sleep: "6~7시간", habit: "가이드 유지" };
  var summaryEl = document.getElementById("checkinSummary");
  function updateCheckinSummary() {
    if (!summaryEl) return;
    var guide = (checkinState.cond === "피곤함" || checkinState.sleep === "5시간 이하")
      ? "당일 컨디션 고려 → 강도·볼륨 조절 권장"
      : "계획된 본운동 볼륨 진행 권장";
    summaryEl.textContent = "상태 요약: " + checkinState.cond + " 컨디션 · 수면 " + checkinState.sleep + " · " + checkinState.habit + " → " + guide;
  }
  Array.prototype.slice.call(document.querySelectorAll(".pill-group")).forEach(function (group) {
    var key = group.getAttribute("data-group");
    var btns = Array.prototype.slice.call(group.querySelectorAll(".pill-btn"));
    btns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        btns.forEach(function (b) { b.setAttribute("aria-pressed", "false"); });
        btn.setAttribute("aria-pressed", "true");
        checkinState[key] = btn.textContent.trim();
        updateCheckinSummary();
      });
    });
  });
  updateCheckinSummary();

  /* ------------------------------------------------------------ 후기 더 보기 토글 */
  var reviewToggle = document.getElementById("reviewToggle");
  var extraReviews = Array.prototype.slice.call(document.querySelectorAll("#reviewGrid .review-card.is-extra"));
  if (reviewToggle && extraReviews.length) {
    reviewToggle.addEventListener("click", function () {
      var expanded = reviewToggle.getAttribute("aria-expanded") === "true";
      var next = !expanded;
      extraReviews.forEach(function (card) { card.hidden = !next; });
      reviewToggle.setAttribute("aria-expanded", next ? "true" : "false");
      reviewToggle.textContent = next ? "− 후기 접기" : "+ 후기 " + extraReviews.length + "건 더 보기";
    });
  }

  /* ------------------------------------------------------------ cases filter */
  var caseBtns = Array.prototype.slice.call(document.querySelectorAll("#caseFilters .filter-btn"));
  var caseCards = Array.prototype.slice.call(document.querySelectorAll("#caseGrid .case-card"));
  var caseCount = document.getElementById("caseCount");
  var caseEmpty = document.getElementById("caseEmpty");
  function filterCases(filter) {
    var shown = 0;
    caseCards.forEach(function (card) {
      var cats = (card.getAttribute("data-cats") || "").split(/\s+/);
      var match = filter === "all" || cats.indexOf(filter) !== -1;
      card.hidden = !match;
      if (match) shown += 1;
    });
    if (caseCount) caseCount.textContent = String(shown);
    if (caseEmpty) caseEmpty.style.display = shown === 0 ? "block" : "none";
  }
  caseBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      caseBtns.forEach(function (b) {
        b.classList.remove("is-active");
        b.setAttribute("aria-pressed", "false");
      });
      btn.classList.add("is-active");
      btn.setAttribute("aria-pressed", "true");
      filterCases(btn.getAttribute("data-filter"));
    });
  });
  filterCases("all");

  /* ------------------------------------------------------------ OHSA member / view tabs */
  var memberBtns = Array.prototype.slice.call(document.querySelectorAll(".ohsa-member-btn"));
  var memberPanels = Array.prototype.slice.call(document.querySelectorAll(".ohsa-panel"));
  memberBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      var id = btn.getAttribute("data-member");
      memberBtns.forEach(function (b) { b.setAttribute("aria-selected", b === btn ? "true" : "false"); });
      memberPanels.forEach(function (p) {
        var on = p.getAttribute("data-member-panel") === id;
        p.hidden = !on;
      });
    });
  });
  memberPanels.forEach(function (panel) {
    var viewBtns = Array.prototype.slice.call(panel.querySelectorAll(".ohsa-view-btn"));
    var views = Array.prototype.slice.call(panel.querySelectorAll(".ohsa-view"));
    viewBtns.forEach(function (btn) {
      btn.addEventListener("click", function () {
        var view = btn.getAttribute("data-view");
        viewBtns.forEach(function (b) { b.setAttribute("aria-selected", b === btn ? "true" : "false"); });
        views.forEach(function (v) {
          v.hidden = v.getAttribute("data-view") !== view;
        });
      });
    });
  });

  /* ------------------------------------------------------------ SVG line charts */
  function fmt(v) { return v == null ? "—" : (Math.round(v * 10) / 10).toFixed(1); }
  function nice(v) { return Math.round(v * 10) / 10; }
  var SVG_NS = "http://www.w3.org/2000/svg";
  function svgEl(tag, attrs) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) { node.setAttribute(k, String(attrs[k])); });
    }
    return node;
  }
  function buildChart(container, data, series) {
    if (!container || !data) return;
    var W = 640, H = 220, padL = 42, padR = 14, padT = 18, padB = 30;
    var labels = data.labels || [];
    var n = labels.length;
    if (!n) return;
    var all = [];
    series.forEach(function (s) {
      (data[s.key] || []).forEach(function (v) { if (v != null) all.push(v); });
    });
    if (!all.length) return;
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all);
    var span = hi - lo || 1;
    lo -= span * 0.14; hi += span * 0.12;
    function X(i) { return n === 1 ? padL + (W - padL - padR) / 2 : padL + (i * (W - padL - padR)) / (n - 1); }
    function Y(v) { return padT + ((hi - v) * (H - padT - padB)) / (hi - lo); }

    var svg = svgEl("svg", {
      viewBox: "0 0 " + W + " " + H,
      role: "img",
      "aria-label": data.aria || "추이 그래프",
      preserveAspectRatio: "xMidYMid meet"
    });
    // grid + y axis labels
    [0, 0.5, 1].forEach(function (t) {
      var val = hi - (hi - lo) * t;
      var y = Y(val).toFixed(1);
      var lineAttrs = { "class": "chart-grid", x1: padL, y1: y, x2: W - padR, y2: y };
      if (t === 1) lineAttrs["stroke-opacity"] = "0";
      svg.appendChild(svgEl("line", lineAttrs));
      var yText = svgEl("text", { "class": "chart-axis", x: padL - 7, y: (Number(y) + 3.5).toFixed(1), "text-anchor": "end" });
      yText.textContent = String(nice(val));
      svg.appendChild(yText);
    });
    // x labels: first / middle / last
    var xIdx = n > 2 ? [0, Math.floor((n - 1) / 2), n - 1] : (n === 2 ? [0, 1] : [0]);
    xIdx.forEach(function (i) {
      var anchor = i === 0 && n > 1 ? "start" : (i === n - 1 && n > 1 ? "end" : "middle");
      var xText = svgEl("text", { "class": "chart-axis", x: X(i).toFixed(1), y: H - 8, "text-anchor": anchor });
      xText.textContent = String(labels[i]);
      svg.appendChild(xText);
    });
    // lines + dots
    series.forEach(function (s) {
      var vals = data[s.key] || [];
      // path (break on null)
      var d = "";
      var open = false;
      vals.forEach(function (v, i) {
        if (v == null) { open = false; return; }
        d += (open ? "L" : "M") + X(i).toFixed(1) + " " + Y(v).toFixed(1) + " ";
        open = true;
      });
      if (d) svg.appendChild(svgEl("path", { "class": s.lineCls, d: d.trim() }));
      vals.forEach(function (v, i) {
        if (v == null) return;
        var tip = (data.tips && data.tips[i] ? data.tips[i] + " · " : "") + s.name + " " + fmt(v) + s.unit;
        var circle = svgEl("circle", {
          "class": s.dotCls, cx: X(i).toFixed(1), cy: Y(v).toFixed(1),
          r: n > 20 ? 2.6 : (n > 8 ? 3.4 : 4.4)
        });
        var title = svgEl("title", null);
        title.textContent = tip;
        circle.appendChild(title);
        svg.appendChild(circle);
      });
    });
    container.textContent = "";
    container.appendChild(svg);
  }

  function buildAllCharts() {
    Array.prototype.slice.call(document.querySelectorAll("[data-chart]")).forEach(function (el) {
      var id = el.getAttribute("data-chart");
      var data = CHART_DATA[id];
      if (!data) return;
      if (id === "META") {
        buildChart(el, data, [
          { key: "weight", name: "체중", unit: "kg", lineCls: "chart-line", dotCls: "chart-dot" },
          { key: "fat", name: "체지방", unit: "kg", lineCls: "chart-line-2", dotCls: "chart-dot-2" },
          { key: "muscle", name: "골격근", unit: "kg", lineCls: "chart-line-3", dotCls: "chart-dot-3" }
        ]);
      } else {
        buildChart(el, data, [
          { key: "weight", name: "체중", unit: "kg", lineCls: "chart-line", dotCls: "chart-dot" }
        ]);
      }
    });
  }
  buildAllCharts();

  /* ------------------------------------------------------------ lightbox */
  var lb = document.getElementById("lightbox");
  var lbImg = document.getElementById("lightboxImg");
  var lbCap = document.getElementById("lightboxCap");
  var lastFocus = null;
  function openLightbox(targetId, caption) {
    if (!lb || !lbImg) return;
    var srcEl = document.getElementById(targetId);
    if (!srcEl) return;
    lbImg.setAttribute("src", srcEl.getAttribute("src") || srcEl.src || "");
    lbImg.alt = srcEl.alt || "";
    if (lbCap) lbCap.textContent = caption || srcEl.alt || "";
    lb.classList.add("open");
    lb.setAttribute("aria-hidden", "false");
    lastFocus = document.activeElement;
    var closeBtn = lb.querySelector(".lightbox-close");
    if (closeBtn) closeBtn.focus();
  }
  function closeLightbox() {
    if (!lb) return;
    lb.classList.remove("open");
    lb.setAttribute("aria-hidden", "true");
    if (lbImg) { lbImg.removeAttribute("src"); lbImg.alt = ""; }
    if (lbCap) lbCap.textContent = "";
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  Array.prototype.slice.call(document.querySelectorAll("[data-zoom]")).forEach(function (btn) {
    btn.addEventListener("click", function () {
      openLightbox(btn.getAttribute("data-zoom"), btn.getAttribute("data-cap"));
    });
  });
  if (lb) {
    lb.addEventListener("click", function (e) {
      if (e.target === lb || e.target.classList.contains("lightbox-close")) closeLightbox();
    });
  }
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { closeLightbox(); setDrawer(false); }
  });

  /* ------------------------------------------------------------ footer year */
  var yearEl = document.getElementById("year");
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());
})();
