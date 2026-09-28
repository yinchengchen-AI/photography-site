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

    // 焦点陷阱：抽屉打开时 Tab 只在抽屉链接与开关按钮之间循环，
    // 不许落到被抽屉盖住的页面内容上
    doc.addEventListener("keydown", function (e) {
      if (e.key !== "Tab" || !drawer.classList.contains("is-open")) return;
      var focusables = $$("a[href], button:not(:disabled)", drawer);
      if (!focusables.length) return;
      var first = toggle; // 开关按钮是抽屉的「门框」，参与循环
      var last = focusables[focusables.length - 1];
      if (e.shiftKey && doc.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && doc.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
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

  /* 观察器做成可复用的：画廊无缝加载/筛选会往 DOM 里追加新卡片，
     那些节点不在首次扫描里，需要重新挂观察才会显影。 */
  var frameObserver = null;

  function observeFrames(frames) {
    if (!frames.length) return;
    if (!supportsIO || prefersReduce()) {
      frames.forEach(loadFrame);
      return;
    }
    if (!frameObserver) {
      frameObserver = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            frameObserver.unobserve(entry.target);
            loadFrame(entry.target);
          });
        },
        // 提前一屏开始加载，滚动到跟前时已经准备好，动效才能连贯
        { rootMargin: "400px 0px", threshold: 0 }
      );
    }
    frames.forEach(function (frame) {
      if (!frame.dataset.developState) frameObserver.observe(frame);
    });
  }

  function initDevelop() {
    observeFrames($$("[data-develop]"));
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
     05b 胶片条：桌面拖拽 + 箭头
     --------------------------------------------------------------------
     触屏天然会滑，桌面端鼠标拖不动横向滚动条是个明显的体验缺口。
     拖拽用 Pointer Events；拖拽后松手跟出的那次 click 必须拦掉，
     否则用户只是想滚动却开了一张灯箱。
     ====================================================================== */

  function initStrip() {
    var wrap = $("[data-strip-wrap]");
    if (!wrap) return;
    var strip = $("[data-strip]", wrap);
    var prev = $("[data-strip-prev]", wrap);
    var next = $("[data-strip-next]", wrap);
    if (!strip || !prev || !next) return;

    function syncArrows() {
      var max = strip.scrollWidth - strip.clientWidth;
      // 内容不足一屏时箭头没有意义，整体隐藏
      var noOverflow = max <= 1;
      prev.hidden = next.hidden = noOverflow;
      if (noOverflow) return;
      prev.disabled = strip.scrollLeft <= 0;
      next.disabled = strip.scrollLeft >= max - 1;
    }

    prev.addEventListener("click", function () {
      strip.scrollBy({ left: -strip.clientWidth * 0.8, behavior: prefersReduce() ? "auto" : "smooth" });
    });
    next.addEventListener("click", function () {
      strip.scrollBy({ left: strip.clientWidth * 0.8, behavior: prefersReduce() ? "auto" : "smooth" });
    });
    strip.addEventListener("scroll", syncArrows, { passive: true });
    window.addEventListener("resize", syncArrows);
    // 图片是异步加载的，内容宽度会变，等全部就绪后再校一次
    window.addEventListener("load", syncArrows);
    syncArrows();

    // 桌面鼠标拖拽滚动；触屏走原生滑动，不需要这套
    if (!mqPrecise.matches) return;

    var drag = null;
    strip.addEventListener("pointerdown", function (e) {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      drag = { x: e.clientX, left: strip.scrollLeft, moved: false };
      strip.setPointerCapture(e.pointerId);
    });
    strip.addEventListener("pointermove", function (e) {
      if (!drag) return;
      var dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) > 6) {
        drag.moved = true;
        strip.classList.add("is-dragging");
      }
      if (drag.moved) strip.scrollLeft = drag.left - dx;
    });

    function suppressClick(e) {
      e.stopPropagation();
      e.preventDefault();
    }

    function endDrag() {
      if (!drag) return;
      if (drag.moved) {
        // 松手紧跟的那次 click 是拖拽的尾巴，不是点图 —— 拦掉，灯箱不开
        strip.addEventListener("click", suppressClick, { capture: true, once: true });
      }
      strip.classList.remove("is-dragging");
      drag = null;
    }
    strip.addEventListener("pointerup", endDrag);
    strip.addEventListener("pointercancel", endDrag);
  }

  /* ======================================================================
     06 画廊筛选与无缝加载
     --------------------------------------------------------------------
     筛选与分页都在服务端切片（?cat= & ?page=），前端拿 ?partial=1 的
     网格片段回来替换/追加。这样：
       · 任何筛选状态都有可分享的 URL（pushState 维护，前进后退可用）
       · 无 JS 时筛选按钮是摆设，但「加载更多」是普通链接，照样能翻页
       · 灯箱只认识 DOM 里已加载的卡片，语义始终一致
     ====================================================================== */

  function initGallery() {
    var bar = $("[data-filter-bar]");
    var gallery = $("[data-gallery]");
    if (!gallery) return;

    var empty = $("[data-gallery-empty]");
    var moreNav = $("[data-gallery-more]");
    var loading = false;

    function state() {
      return {
        cat: gallery.dataset.cat || "all",
        page: Number(gallery.dataset.page) || 1,
        totalPages: Number(gallery.dataset.totalPages) || 1,
      };
    }

    /* 渲染「加载更多」区域：还有下一页时放链接（JS 拦截成 fetch，无 JS 照样工作） */
    function renderMore() {
      if (!moreNav) return;
      var st = state();
      if (st.page >= st.totalPages) {
        moreNav.innerHTML = "";
        return;
      }
      moreNav.innerHTML =
        '<a class="gallery-more__link" href="/gallery?cat=' + encodeURIComponent(st.cat) +
        "&page=" + (st.page + 1) + '" data-gallery-next>加载更多（' + st.page + " / " +
        st.totalPages + "）</a>";
    }

    function syncPressed() {
      var st = state();
      if (!bar) return;
      $$(".filter", bar).forEach(function (btn) {
        btn.setAttribute("aria-pressed", String(btn.dataset.filter === st.cat));
      });
    }

    /* 取一页片段。mode = replace（筛选切换）| append（加载更多） */
    function loadPage(cat, page, mode, done) {
      if (loading) return;
      loading = true;
      gallery.setAttribute("aria-busy", "true");

      fetch("/gallery?cat=" + encodeURIComponent(cat) + "&page=" + page + "&partial=1")
        .then(function (res) {
          if (!res.ok) throw new Error("加载失败（" + res.status + "）");
          return res.json();
        })
        .then(function (data) {
          if (mode === "replace") {
            gallery.innerHTML = data.html;
            // 替换后回到顶部，不然用户盯着半空的中段看
            window.scrollTo({ top: 0, behavior: prefersReduce() ? "auto" : "smooth" });
          } else {
            gallery.insertAdjacentHTML("beforeend", data.html);
          }
          gallery.dataset.cat = cat;
          gallery.dataset.page = String(data.page);
          gallery.dataset.totalPages = String(data.totalPages);

          // 新插入的卡片：重新挂显影观察、重播入场
          var fresh = $$("[data-develop]", gallery).filter(function (f) {
            return !f.dataset.developState;
          });
          fresh.forEach(function (f, i) {
            var shot = f.closest(".shot");
            if (shot && !prefersReduce()) {
              shot.classList.remove("is-in");
              shot.style.setProperty("--i", String(i % 6));
              afterPaint(function () {
                shot.classList.add("is-in");
              });
            }
          });
          observeFrames(fresh);

          if (empty) empty.hidden = data.total !== 0;
          renderMore();
          syncPressed();
          loading = false;
          gallery.removeAttribute("aria-busy");
          if (done) done();
        })
        .catch(function () {
          loading = false;
          gallery.removeAttribute("aria-busy");
        });
    }

    /* 切换筛选：replace 网格 + pushState（前进后退可恢复） */
    function applyCat(cat, push) {
      if (cat === state().cat && gallery.children.length) return;
      loadPage(cat, 1, "replace", function () {
        if (!push) return;
        var url = new URL(window.location.href);
        if (cat === "all") url.searchParams.delete("cat");
        else url.searchParams.set("cat", cat);
        url.searchParams.delete("page"); // 翻页不进历史，只有筛选进
        window.history.pushState({}, "", url);
      });
    }

    if (bar) {
      $$(".filter", bar).forEach(function (btn) {
        btn.addEventListener("click", function () {
          applyCat(btn.dataset.filter, true);
        });
      });
    }

    // 「加载更多」点击拦截为 fetch；href 保留给无 JS 与「新标签打开」
    if (moreNav) {
      moreNav.addEventListener("click", function (e) {
        var link = e.target.closest("[data-gallery-next]");
        if (!link) return;
        e.preventDefault();
        var st = state();
        loadPage(st.cat, st.page + 1, "append");
      });
    }

    // 滚动到底自动加载（IO 可用时）；观察 moreNav 里的链接，它在就不停加载
    if (supportsIO && moreNav) {
      var moreIO = new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting || loading) return;
            var st = state();
            if (st.page < st.totalPages) loadPage(st.cat, st.page + 1, "append");
          });
        },
        { rootMargin: "600px 0px", threshold: 0 }
      );
      moreIO.observe(moreNav);
    }

    // 浏览器前进/后退：恢复 URL 里的筛选状态
    window.addEventListener("popstate", function () {
      var cat = new URL(window.location.href).searchParams.get("cat") || "all";
      applyCat(cat, false);
    });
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
    if (!box || !$$("[data-lightbox-item]").length) return;

    var figure = $(".lightbox__figure", box);
    var img = $(".lightbox__img", box);
    var elTitle = $("[data-lb-title]", box);
    var elCat = $("[data-lb-cat]", box);
    var elCounter = $("[data-lb-counter]", box);
    var elCaption = $("[data-lb-caption]", box);
    var elExif = $("[data-lb-exif]", box);
    var btnPrev = $("[data-lb-prev]", box);
    var btnNext = $("[data-lb-next]", box);
    var btnFs = $("[data-lb-fs]", box);

    var index = -1;
    var lastFocused = null;
    var scrollLock = 0;

    /* items 每次用到都重新收集：画廊的无缝加载会往网格里追加新照片，
       缓存一份静态列表会让后加载的照片永远进不了灯箱。 */
    function collectItems() {
      return $$("[data-lightbox-item]");
    }

    /* ── 缩放状态 ──────────────────────────────────────────────────────
       transform 统一作用在 figure 上（origin 固定中心），
       dblclick / pinch / 单指平移都读写同一份 zoom，不会互相打架。 */
    var zoom = { scale: 1, x: 0, y: 0 };

    function applyZoom() {
      figure.style.transform =
        "translate(" + zoom.x + "px, " + zoom.y + "px) scale(" + zoom.scale + ")";
      box.classList.toggle("is-zoomed", zoom.scale > 1);
    }

    function resetZoom() {
      zoom = { scale: 1, x: 0, y: 0 };
      figure.style.transform = "";
      figure.style.opacity = "";
      figure.style.transition = "";
      box.classList.remove("is-zoomed");
    }

    /* 双击/双指点按放大到 2.5x，并以点击点为不动点：
       screenPos = center + scale·local + t，令点击点前后屏幕坐标相同，解出 t。 */
    function toggleZoomAt(clientX, clientY) {
      if (zoom.scale > 1) {
        resetZoom();
        return;
      }
      var rect = figure.getBoundingClientRect();
      var cx = clientX - (rect.left + rect.width / 2);
      var cy = clientY - (rect.top + rect.height / 2);
      var s = 2.5;
      zoom.scale = s;
      zoom.x = cx * (1 - s);
      zoom.y = cy * (1 - s);
      applyZoom();
    }

    /* ── 深链 ?photo=<slug> ─────────────────────────────────────────────
       打开灯箱 = pushState 一条带参记录，翻页 = replaceState 原地改 slug，
       因此「后退」的语义始终是关闭灯箱而不是往回翻 —— 与系统相册一致。 */
    function urlWithPhoto(slug) {
      var url = new URL(window.location.href);
      if (slug) url.searchParams.set("photo", slug);
      else url.searchParams.delete("photo");
      return url;
    }

    function currentSlug() {
      var el = collectItems()[index];
      return el ? el.dataset.slug : null;
    }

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
      var items = collectItems();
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
      var items = collectItems();
      if (!items.length) return;
      index = (i + items.length) % items.length;
      var el = items[index];
      var slug = el.dataset.slug;

      resetZoom(); // 翻页/换图时还原缩放，下一张从完整画面开始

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

    function open(el, opts) {
      opts = opts || {};
      lastFocused = doc.activeElement;
      lockScroll();
      box.classList.add("is-open");
      box.setAttribute("aria-hidden", "false");
      show(collectItems().indexOf(el));
      // 深链：打开时把 ?photo=<slug> 推进历史，分享/刷新都停在这一张
      if (!opts.fromHistory && currentSlug()) {
        window.history.pushState({ lightbox: true }, "", urlWithPhoto(currentSlug()));
      }
      afterPaint(function () {
        var target = btnNext && !btnNext.disabled ? btnNext : $("[data-lb-close]", box);
        if (target) target.focus();
      });
    }

    /** 真正执行关闭（不碰历史记录），popstate 与无历史场景共用 */
    function closeDirect() {
      box.classList.remove("is-open");
      box.setAttribute("aria-hidden", "true");
      if (doc.fullscreenElement === box) doc.exitFullscreen();
      resetZoom();
      unlockScroll();
      if (lastFocused && typeof lastFocused.focus === "function") lastFocused.focus();
    }

    function close() {
      // 打开时 push 的那条记录由 back() 消化，popstate 里做真正的关闭。
      // 若灯箱不是经 pushState 打开的（如 ?photo= 直达），历史里没有对应记录，
      // 直接关闭并抹掉参数，避免误退到上一页。
      if (window.history.state && window.history.state.lightbox) {
        window.history.back();
        return;
      }
      closeDirect();
      window.history.replaceState({}, "", urlWithPhoto(null));
    }

    function step(delta) {
      show(index + delta);
      // 翻页原地改写参数：后退键的语义是「关闭灯箱」，不是往回翻
      if (currentSlug()) window.history.replaceState({ lightbox: true }, "", urlWithPhoto(currentSlug()));
    }

    // ── 事件绑定 ────────────────────────────────────────────────────────
    // 事件代理而不是逐卡绑定：无缝加载追加的新卡片自动可点，
    // 首页胶片条与画廊网格共用同一套灯箱
    doc.addEventListener("click", function (e) {
      var el = e.target.closest("[data-lightbox-item]");
      if (!el) return;
      e.preventDefault();
      open(el);
    });

    box.addEventListener("click", function (e) {
      if (e.target.closest("[data-lb-close]")) close();
      if (e.target.closest("[data-lb-prev]")) step(-1);
      if (e.target.closest("[data-lb-next]")) step(1);
      // 点击图片以外的空白区域也可以关闭
      if (e.target === box || e.target.classList.contains("lightbox__stage")) close();
    });

    // 双击缩放（桌面）；触屏的双击判定在 touchend 里做
    figure.addEventListener("dblclick", function (e) {
      e.preventDefault();
      toggleZoomAt(e.clientX, e.clientY);
    });

    // 全屏：不支持的浏览器（老 Safari）直接藏掉按钮
    if (btnFs) {
      if (!doc.fullscreenEnabled) {
        btnFs.hidden = true;
      } else {
        btnFs.addEventListener("click", function () {
          if (doc.fullscreenElement) doc.exitFullscreen();
          else box.requestFullscreen();
        });
        doc.addEventListener("fullscreenchange", function () {
          var on = doc.fullscreenElement === box;
          btnFs.setAttribute("aria-pressed", String(on));
          btnFs.setAttribute("aria-label", on ? "退出全屏" : "全屏浏览");
        });
      }
    }

    // 历史前进/后退：URL 带 photo 就开（或切到）那张，不带就关
    window.addEventListener("popstate", function () {
      var slug = new URL(window.location.href).searchParams.get("photo");
      var items = collectItems();
      if (slug) {
        var target = null;
        items.forEach(function (el) {
          if (el.dataset.slug === slug) target = el;
        });
        if (!target) return;
        if (box.classList.contains("is-open")) show(items.indexOf(target));
        else open(target, { fromHistory: true });
        return;
      }
      if (box.classList.contains("is-open")) closeDirect();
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

    /* ── 触摸手势状态机 ──────────────────────────────────────────────────
       未缩放：左右滑翻页、下滑跟手关闭（>110px 松手才关，否则回弹）。
       已缩放：单指平移、双指 pinch 缩放（连带整体拖动）。
       缩放态下手势语义完全切换，不与翻页/关闭抢手势。 */
    var gesture = null;
    var dragY = 0;
    var lastTap = 0;

    function touchDist(t) {
      return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    }

    function touchCenter(t) {
      return [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2];
    }

    box.addEventListener(
      "touchstart",
      function (e) {
        if (e.touches.length === 2) {
          var c = touchCenter(e.touches);
          gesture = {
            type: "pinch",
            startDist: touchDist(e.touches),
            startScale: zoom.scale,
            baseX: zoom.x,
            baseY: zoom.y,
            cx: c[0],
            cy: c[1],
          };
          figure.style.transition = "none"; // 跟手期间不能有过渡，否则像抹了油
          dragY = 0;
        } else if (e.touches.length === 1) {
          gesture = {
            type: "single",
            x0: e.touches[0].clientX,
            y0: e.touches[0].clientY,
            baseX: zoom.x,
            baseY: zoom.y,
            mode: null, // 移动一段后判定：pan（缩放平移）/ drag（下滑关闭）/ swipe（翻页）
          };
        }
      },
      { passive: true }
    );

    box.addEventListener(
      "touchmove",
      function (e) {
        if (!gesture) return;

        if (gesture.type === "pinch" && e.touches.length === 2) {
          e.preventDefault();
          var c = touchCenter(e.touches);
          zoom.scale = Math.min(4, Math.max(1, gesture.startScale * (touchDist(e.touches) / gesture.startDist)));
          // 双指中心移动 = 整体拖动
          zoom.x = gesture.baseX + (c[0] - gesture.cx);
          zoom.y = gesture.baseY + (c[1] - gesture.cy);
          applyZoom();
          return;
        }

        if (gesture.type === "single" && e.touches.length === 1) {
          var dx = e.touches[0].clientX - gesture.x0;
          var dy = e.touches[0].clientY - gesture.y0;

          if (zoom.scale > 1) {
            e.preventDefault();
            zoom.x = gesture.baseX + dx;
            zoom.y = gesture.baseY + dy;
            applyZoom();
            return;
          }

          if (!gesture.mode) {
            if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
            gesture.mode = Math.abs(dy) > Math.abs(dx) ? (dy > 0 ? "drag" : "none") : "swipe";
            if (gesture.mode === "drag") figure.style.transition = "none";
          }
          if (gesture.mode === "drag") {
            e.preventDefault();
            dragY = dy;
            figure.style.transform = "translateY(" + dy + "px)";
            figure.style.opacity = String(Math.max(0.35, 1 - dy / 480));
          }
        }
      },
      { passive: false }
    );

    box.addEventListener(
      "touchend",
      function (e) {
        if (!gesture) return;

        if (gesture.type === "pinch") {
          if (e.touches.length >= 2) return; // 还有两根手指按着，继续
          figure.style.transition = "";
          if (zoom.scale < 1.08) resetZoom(); // 几乎没放大就弹回去，省一次双击
          gesture = null;
          return;
        }

        var t = e.changedTouches[0];
        if (gesture.mode === "drag") {
          figure.style.transition = "";
          figure.style.opacity = "";
          if (dragY > 110) {
            dragY = 0;
            close();
          } else {
            dragY = 0;
            figure.style.transform = ""; // 回弹（CSS 过渡负责平滑）
          }
        } else if (gesture.mode === "swipe") {
          var dx = t.clientX - gesture.x0;
          if (Math.abs(dx) > 56) step(dx < 0 ? 1 : -1);
        } else if (!gesture.mode) {
          // 几乎没位移 = 点按。触屏不发 dblclick，300ms 内第二次点按视为双击缩放
          var now = Date.now();
          if (now - lastTap < 300) {
            lastTap = 0;
            toggleZoomAt(t.clientX, t.clientY);
          } else {
            lastTap = now;
          }
        }
        gesture = null;
      },
      { passive: true }
    );

    // ?photo=<slug> 直达：分享出去的链接打开就停在这一张
    var initialSlug = new URL(window.location.href).searchParams.get("photo");
    if (initialSlug) {
      var initialTarget = null;
      collectItems().forEach(function (el) {
        if (el.dataset.slug === initialSlug) initialTarget = el;
      });
      if (initialTarget) open(initialTarget, { fromHistory: true });
    }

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
    initStrip();
    initGallery();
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
