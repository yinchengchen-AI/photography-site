/* ==========================================================================
   main.js —— 交互层
   --------------------------------------------------------------------------
   一份脚本服务全部页面，每个模块都会先检查自己负责的 DOM 是否存在，
   不存在就直接返回。因此不需要按页拆分打包，也不需要构建工具。

   模块清单：
     01 站点配置        06 画廊筛选
     02 顶栏与抽屉      07 灯箱
     03 入场序列        08 取景器光标
     04 显影与懒加载    09 返回顶部
     05 跑马灯
   ========================================================================== */

(function () {
  "use strict";

  var doc = document;
  var root = doc.documentElement;

  root.classList.add("js");

  var mqReduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  var mqPrecise = window.matchMedia("(hover: hover) and (pointer: fine)");
  var supportsIO = "IntersectionObserver" in window;

  function $(sel, ctx) {
    return (ctx || doc).querySelector(sel);
  }

  function $$(sel, ctx) {
    return Array.prototype.slice.call((ctx || doc).querySelectorAll(sel));
  }

  /* 等两帧再执行：确保上一步的样式已经真正绘制出来，
     否则 CSS 过渡的起始态会被浏览器合并掉，动效看起来像没有。 */
  function afterPaint(fn) {
    requestAnimationFrame(function () {
      requestAnimationFrame(fn);
    });
  }

  function prefersReduce() {
    return mqReduce.matches;
  }

  /* ======================================================================
     01 站点配置
     署名、邮箱、社交链接现在由服务端从数据库渲染进 HTML（见 server/views），
     前端不再需要注入。想加新的站点级配置，改
     server/src/models/settings.js 里的 SETTING_DEFAULTS。
     ====================================================================== */

  /* ======================================================================
     02 顶栏与移动端抽屉
     ====================================================================== */

  function initHeader() {
    var header = $(".site-header");
    var toggle = $(".nav-toggle");
    var drawer = $("#nav-drawer");

    if (header) {
      var sync = function () {
        header.classList.toggle("is-stuck", window.scrollY > 24);
      };
      sync();
      window.addEventListener("scroll", sync, { passive: true });
    }

    if (!toggle || !drawer) return;

    var setOpen = function (open) {
      toggle.setAttribute("aria-expanded", String(open));
      drawer.classList.toggle("is-open", open);
      if (open) {
        var first = drawer.querySelector("a");
        if (first) first.focus();
      }
    };

    toggle.addEventListener("click", function () {
      setOpen(toggle.getAttribute("aria-expanded") !== "true");
    });

    doc.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && drawer.classList.contains("is-open")) {
        setOpen(false);
        toggle.focus();
      }
    });

    // 点击抽屉里的链接后收起，否则跳转过去抽屉还盖着
    drawer.addEventListener("click", function (e) {
      if (e.target.closest("a")) setOpen(false);
    });
  }

  /* ======================================================================
     03 入场序列
     同一容器内的兄弟元素自动编号错峰（间隔 90ms，最多 6 档），
     不需要在 HTML 里手写 --i。
     ====================================================================== */

  function initReveal() {
    var items = $$(".reveal, .reveal-veil");
    if (!items.length) return;

    items.forEach(function (el) {
      if (el.style.getPropertyValue("--i")) return;
      var parent = el.parentElement;
      if (!parent) return;
      var siblings = $$(".reveal, .reveal-veil", parent);
      var idx = siblings.indexOf(el);
      if (idx > 0) el.style.setProperty("--i", String(Math.min(idx, 5)));
    });

    if (!supportsIO || prefersReduce()) {
      items.forEach(function (el) {
        el.classList.add("is-in");
      });
      return;
    }

    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px -10% 0px", threshold: 0.05 }
    );

    items.forEach(function (el) {
      io.observe(el);
    });
  }

  /* ======================================================================
     04 显影与图片懒加载
     --------------------------------------------------------------------
     照片进入视口前 400px 才开始下载，下载完成的瞬间播放「显影」动效。
     首帧由 styles/lqip.css 提供的模糊占位图兜底，所以永远不会白块。
     ====================================================================== */

  function developFrame(frame, img) {
    if (frame.dataset.developState === "done") return;
    frame.dataset.developState = "done";

    var finish = function () {
      afterPaint(function () {
        frame.classList.add("is-developed");
      });
    };

    if (!img || img.complete) {
      finish();
      return;
    }

    img.addEventListener("load", finish, { once: true });
    img.addEventListener("error", finish, { once: true });
  }

  function loadFrame(frame) {
    var img = frame.querySelector("img[data-src]");
    if (img) {
      // 先让安全灯扫过，再交替换上清晰影像
      if (!prefersReduce()) frame.classList.add("is-developing");
      if (img.dataset.srcset) img.srcset = img.dataset.srcset;
      img.src = img.dataset.src;
      img.removeAttribute("data-src");
      img.removeAttribute("data-srcset");
    }
    developFrame(frame, img);
  }

  function initDevelop() {
    var frames = $$("[data-develop]");
    if (!frames.length) return;

    if (!supportsIO || prefersReduce()) {
      frames.forEach(loadFrame);
      return;
    }

    var io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          io.unobserve(entry.target);
          loadFrame(entry.target);
        });
      },
      // 提前一屏开始加载，滚动到跟前时已经准备好，动效才能连贯
      { rootMargin: "400px 0px", threshold: 0 }
    );

    frames.forEach(function (frame) {
      io.observe(frame);
    });
  }

  /* ======================================================================
     05 跑马灯
     复制一份内容，配合 translateX(-50%) 实现无缝循环。
     ====================================================================== */

  function initMarquee() {
    $$(".marquee__track").forEach(function (track) {
      if (track.dataset.looped === "1") return;
      track.dataset.looped = "1";
      var clone = track.cloneNode(true);
      while (clone.firstChild) track.appendChild(clone.firstChild);
    });
  }

  /* ======================================================================
     06 画廊筛选
     ====================================================================== */

  function initFilters() {
    var bar = $("[data-filter-bar]");
    var gallery = $("[data-gallery]");
    if (!bar || !gallery) return;

    var shots = $$("[data-cat]", gallery);
    var buttons = $$(".filter", bar);
    var empty = $("[data-gallery-empty]");
    var url = new URL(window.location.href);

    // 统计各分类数量并写进按钮角标
    buttons.forEach(function (btn) {
      var cat = btn.dataset.filter;
      var badge = btn.querySelector(".filter__count");
      if (!badge) return;
      badge.textContent =
        cat === "all"
          ? String(shots.length)
          : String(shots.filter(function (s) {
              return s.dataset.cat === cat;
            }).length);
    });

    function apply(cat, animate) {
      var shown = 0;

      shots.forEach(function (shot, i) {
        var match = cat === "all" || shot.dataset.cat === cat;
        shot.classList.toggle("is-filtered-out", !match);
        if (!match) return;
        shown += 1;
        if (animate) {
          // 重新走一遍入场，让筛选结果有节奏地浮现，而不是硬切
          shot.classList.remove("is-in");
          shot.style.setProperty("--i", String(i % 6));
          afterPaint(function () {
            shot.classList.add("is-in");
          });
        }
      });

      buttons.forEach(function (btn) {
        btn.setAttribute("aria-pressed", String(btn.dataset.filter === cat));
      });

      if (empty) empty.hidden = shown !== 0;

      url.searchParams.set("cat", cat);
      window.history.replaceState({}, "", url);
    }

    buttons.forEach(function (btn) {
      btn.addEventListener("click", function () {
        apply(btn.dataset.filter, !prefersReduce());
      });
    });

    // 支持 /gallery.html?cat=street 直达某个分类，方便分享单一系列
    var initial = url.searchParams.get("cat");
    var valid = buttons.some(function (b) {
      return b.dataset.filter === initial;
    });
    if (initial && valid && initial !== "all") apply(initial, false);
  }

  /* ======================================================================
     07 灯箱
     --------------------------------------------------------------------
     数据直接读 DOM 上的 data-* 属性，HTML 里那份才是唯一真相。
     这样没有 JS 时页面依然完整可读，搜索引擎也能抓到全部作品信息。
     ====================================================================== */

  var EXIF_FIELDS = [
    ["camera", "机身"],
    ["lens", "镜头"],
    ["focal", "焦距"],
    ["aperture", "光圈"],
    ["shutter", "快门"],
    ["iso", "ISO"],
    ["date", "拍摄日期"],
    ["place", "拍摄地"],
  ];

  function initLightbox() {
    var box = $("#lightbox");
    var items = $$("[data-lightbox-item]");
    if (!box || !items.length) return;

    var figure = $(".lightbox__figure", box);
    var img = $(".lightbox__img", box);
    var elTitle = $("[data-lb-title]", box);
    var elCat = $("[data-lb-cat]", box);
    var elCounter = $("[data-lb-counter]", box);
    var elCaption = $("[data-lb-caption]", box);
    var elExif = $("[data-lb-exif]", box);
    var btnPrev = $("[data-lb-prev]", box);
    var btnNext = $("[data-lb-next]", box);

    var index = -1;
    var lastFocused = null;
    var scrollLock = 0;

    function lockScroll() {
      // 补偿滚动条宽度，否则开灯箱时页面会整体横移一下
      scrollLock = window.innerWidth - doc.documentElement.clientWidth;
      doc.body.style.overflow = "hidden";
      if (scrollLock > 0) doc.body.style.paddingRight = scrollLock + "px";
    }

    function unlockScroll() {
      doc.body.style.overflow = "";
      doc.body.style.paddingRight = "";
    }

    function preload(i) {
      var el = items[(i + items.length) % items.length];
      if (!el) return;
      var pre = new Image();
      pre.src = "/assets/images/" + el.dataset.slug + ".jpg";
    }

    function renderExif(el) {
      if (!elExif) return;
      elExif.innerHTML = "";
      EXIF_FIELDS.forEach(function (pair) {
        var value = el.dataset[pair[0]];
        if (!value) return;
        var dt = doc.createElement("dt");
        dt.textContent = pair[1];
        var dd = doc.createElement("dd");
        dd.textContent = value;
        elExif.appendChild(dt);
        elExif.appendChild(dd);
      });
    }

    function show(i) {
      index = (i + items.length) % items.length;
      var el = items[index];
      var slug = el.dataset.slug;

      if (elTitle) elTitle.textContent = el.dataset.title || "";
      if (elCat) elCat.textContent = el.dataset.catLabel || "";
      if (elCaption) elCaption.textContent = el.dataset.caption || "";
      if (elCounter) {
        elCounter.innerHTML =
          "<b>" + String(index + 1).padStart(2, "0") + "</b> / " +
          String(items.length).padStart(2, "0");
      }
      renderExif(el);

      if (btnPrev) btnPrev.disabled = items.length < 2;
      if (btnNext) btnNext.disabled = items.length < 2;

      // 重置显影状态，让每次翻页都重新「洗」一遍
      figure.classList.remove("is-developed", "is-developing");
      figure.setAttribute("data-lqip", slug);
      void figure.offsetWidth; // 强制重排，安全灯扫描动画才能重播

      if (!prefersReduce()) figure.classList.add("is-developing");

      img.alt = (el.dataset.title || "摄影作品") + " —— " + (el.dataset.catLabel || "");
      img.removeAttribute("srcset");

      var settle = function () {
        afterPaint(function () {
          figure.classList.add("is-developed");
        });
      };

      img.onload = settle;
      img.onerror = settle;
      // 必须用站点根绝对路径：灯箱将来可能出现在 /journal/:slug 这类
      // 子路径页面上，相对路径会解析成 /journal/assets/... 直接 404
      img.src = "/assets/images/" + slug + ".jpg";
      if (img.complete) settle();

      preload(index + 1);
      preload(index - 1);
    }

    function open(el) {
      lastFocused = doc.activeElement;
      lockScroll();
      box.classList.add("is-open");
      box.setAttribute("aria-hidden", "false");
      show(items.indexOf(el));
      afterPaint(function () {
        var target = btnNext && !btnNext.disabled ? btnNext : $("[data-lb-close]", box);
        if (target) target.focus();
      });
    }

    function close() {
      box.classList.remove("is-open");
      box.setAttribute("aria-hidden", "true");
      unlockScroll();
      if (lastFocused && typeof lastFocused.focus === "function") lastFocused.focus();
    }

    function step(delta) {
      show(index + delta);
    }

    // ── 事件绑定 ────────────────────────────────────────────────────────
    items.forEach(function (el) {
      var trigger = el.matches("a, button") ? el : el.querySelector("a, button");
      if (!trigger) return;
      trigger.addEventListener("click", function (e) {
        e.preventDefault();
        open(el);
      });
    });

    box.addEventListener("click", function (e) {
      if (e.target.closest("[data-lb-close]")) close();
      if (e.target.closest("[data-lb-prev]")) step(-1);
      if (e.target.closest("[data-lb-next]")) step(1);
      // 点击图片以外的空白区域也可以关闭
      if (e.target === box || e.target.classList.contains("lightbox__stage")) close();
    });

    doc.addEventListener("keydown", function (e) {
      if (!box.classList.contains("is-open")) return;

      if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        step(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        step(1);
      } else if (e.key === "Home") {
        e.preventDefault();
        show(0);
      } else if (e.key === "End") {
        e.preventDefault();
        show(items.length - 1);
      } else if (e.key === "Tab") {
        // 焦点锁在灯箱内，不让 Tab 跑到背后的页面内容上
        var focusables = $$("button:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])", box);
        if (!focusables.length) return;
        var first = focusables[0];
        var last = focusables[focusables.length - 1];
        if (e.shiftKey && doc.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && doc.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    // 触屏左右滑动翻页
    var touchX = null;
    box.addEventListener(
      "touchstart",
      function (e) {
        touchX = e.changedTouches[0].clientX;
      },
      { passive: true }
    );
    box.addEventListener(
      "touchend",
      function (e) {
        if (touchX === null) return;
        var delta = e.changedTouches[0].clientX - touchX;
        touchX = null;
        if (Math.abs(delta) < 56) return;
        step(delta < 0 ? 1 : -1);
      },
      { passive: true }
    );

    box.setAttribute("aria-hidden", "true");
  }

  /* ======================================================================
     08 取景器光标
     --------------------------------------------------------------------
     指针悬停作品时，红色对焦框「锁定」到照片边界，并浮出该张的拍摄参数。
     只在有精确指针的设备上启用；触屏与「减弱动态效果」下整体关闭。
     ====================================================================== */

  function initViewfinder() {
    if (prefersReduce() || !mqPrecise.matches) return;

    var targets = $$("[data-lightbox-item]");
    if (!targets.length) return;

    var vf = doc.createElement("div");
    vf.className = "viewfinder";
    vf.setAttribute("aria-hidden", "true");
    var readout = doc.createElement("span");
    readout.className = "viewfinder__readout";
    vf.appendChild(readout);
    doc.body.appendChild(vf);

    var current = null;
    var scrollQueued = false;

    // 对焦框套在照片本体上，而不是整张卡片（卡片下方还有标题和参数）
    function visualOf(el) {
      return el.querySelector("[data-develop]") || el;
    }

    function place(rect, instant) {
      if (instant) vf.classList.remove("is-tracking");
      vf.style.transform = "translate(" + rect.left + "px," + rect.top + "px)";
      vf.style.width = rect.width + "px";
      vf.style.height = rect.height + "px";
      vf.classList.toggle("is-flipped", rect.bottom > window.innerHeight - 64);
      if (instant) {
        void vf.offsetWidth;
        vf.classList.add("is-tracking");
      }
    }

    function enter(el) {
      current = el;
      var bits = [el.dataset.focal, el.dataset.aperture, el.dataset.shutter, el.dataset.iso]
        .filter(Boolean)
        .join(" · ");
      readout.textContent = bits || el.dataset.title || "";
      place(visualOf(el).getBoundingClientRect(), true);
      vf.classList.add("is-active");
    }

    function leave() {
      current = null;
      vf.classList.remove("is-active");
    }

    targets.forEach(function (el) {
      el.addEventListener("mouseenter", function () {
        enter(el);
      });
      el.addEventListener("mouseleave", leave);
      el.addEventListener("focusin", function () {
        enter(el);
      });
      el.addEventListener("focusout", leave);
    });

    // 滚动时让对焦框跟着照片走，而不是直接消失。
    // 每帧最多重排一次，避免滚动过程中反复触发布局计算。
    window.addEventListener(
      "scroll",
      function () {
        if (!current || scrollQueued) return;
        scrollQueued = true;
        requestAnimationFrame(function () {
          scrollQueued = false;
          if (current) place(visualOf(current).getBoundingClientRect(), true);
        });
      },
      { passive: true }
    );
  }

  /* ======================================================================
     09 返回顶部
     ====================================================================== */

  function initToTop() {
    var btn = $("[data-to-top]");
    if (!btn) return;

    var sync = function () {
      btn.classList.toggle("is-visible", window.scrollY > window.innerHeight * 1.5);
    };

    sync();
    window.addEventListener("scroll", sync, { passive: true });

    btn.addEventListener("click", function () {
      window.scrollTo({ top: 0, behavior: prefersReduce() ? "auto" : "smooth" });
    });
  }

  /* ======================================================================
     启动
     ====================================================================== */

  function boot() {
    initHeader();
    initReveal();
    initDevelop();
    initMarquee();
    initFilters();
    initLightbox();
    initViewfinder();
    initToTop();
  }

  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  // 用户在系统设置里临时切换「减弱动态效果」时，把还在等待的照片直接显影，
  // 避免它们卡在半透明的初始态。
  var onReduceChange = function () {
    if (!mqReduce.matches) return;
    $$("[data-develop]").forEach(function (frame) {
      frame.classList.remove("is-developing");
      frame.classList.add("is-developed");
      var pending = frame.querySelector("img[data-src]");
      if (pending) loadFrame(frame);
    });
  };

  if (typeof mqReduce.addEventListener === "function") {
    mqReduce.addEventListener("change", onReduceChange);
  } else if (typeof mqReduce.addListener === "function") {
    mqReduce.addListener(onReduceChange);
  }
})();
