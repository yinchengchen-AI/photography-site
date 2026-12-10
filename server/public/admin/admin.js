/* ==========================================================================
   admin.js —— 后台单页应用
   --------------------------------------------------------------------------
   不引框架的理由：
     · 这个后台的功能面很窄（增删改查 + 上传 + 一个编辑器），
       框架带来的收益主要是"复杂状态下的可维护性"，而这里没有那种复杂度
     · 零构建意味着部署就是「拷文件 + 重启服务」，和前台保持同一套心智
     · 一共不到 1000 行，人来读一遍的成本很低

   结构：
     01 状态与请求      05 照片
     02 界面原语        06 相册
     03 路由            07 手记
     04 概览            08 设置 / 记录
   ========================================================================== */

(() => {
  'use strict';

  /* ======================================================================
     01 状态与请求
     ====================================================================== */

  const state = {
    admin: null,
    csrf: null,
    albums: [],
    settings: null,
    needsSetup: false,
    stats: null,
    photos: { items: [], total: 0, stats: null },
    // 全量照片，专门给相册封面 / 手记封面选择器用；
    // 不能复用照片列表页的 state.photos，那份会被当前筛选条件裁剪
    allPhotos: [],
    sessions: [],
    posts: { items: [], stats: null, categories: [] },
    audit: { items: [], total: 0 },
    gear: [],
    milestones: [],
    filters: {
      photoStatus: '',
      photoAlbum: '',
      photoSearch: '',
      photoPage: 1,
      postStatus: '',
      postPage: 1,
      auditPage: 1,
    },
    // 照片多选：active 时点击卡片是勾选而不是打开编辑；ids 跨重渲染保持
    photoSelect: { active: false, ids: new Set(), lastIndex: -1 },
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /**
   * 每次路由渲染先作废旧监听。#content 与 document 是跨渲染常驻的节点，
   * 若直接 addEventListener，同页每重渲染一次（搜索、筛选、保存后刷新）
   * 就会多叠一套监听 —— 后果是点一次编辑弹出多个窗、拖一次图上传多遍。
   * 用 AbortController 统一作废上一页/上一次渲染挂上去的监听。
   */
  let renderSignal = null;
  function resetListeners() {
    renderSignal?.abort();
    renderSignal = new AbortController();
  }
  /** 绑定一个会在下次渲染时自动失效的事件监听 */
  function on(el, type, fn, opts) {
    el.addEventListener(type, fn, { ...(opts || {}), signal: renderSignal.signal });
  }

  /** HTML 转义 —— 所有插入 innerHTML 的用户内容都必须先过它 */
  const esc = (v) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  async function api(path, { method = 'GET', body, raw } = {}) {
    const headers = {};
    if (state.csrf && method !== 'GET') headers['X-CSRF-Token'] = state.csrf;

    let payload;
    if (raw) {
      payload = body; // FormData：不要设 Content-Type，交给浏览器带 boundary
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }

    const res = await fetch(`/api/admin${path}`, {
      method,
      headers,
      body: payload,
      credentials: 'same-origin',
    });

    if (res.status === 401) {
      state.admin = null;
      renderAuth();
      throw new Error('会话已失效，请重新登录');
    }

    let data = {};
    try {
      data = await res.json();
    } catch {
      /* 空响应体（如 204） */
    }

    if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
    return data;
  }

  /* ======================================================================
     02 界面原语
     ====================================================================== */

  function toast(message, kind = 'info') {
    const host = $('#toasts');
    const node = document.createElement('div');
    node.className = `toast toast--${kind}`;
    node.textContent = message;
    host.appendChild(node);
    setTimeout(() => {
      node.style.opacity = '0';
      node.style.transition = 'opacity 200ms ease';
      setTimeout(() => node.remove(), 220);
    }, kind === 'err' ? 6000 : 3200);
  }

  /**
   * 确认对话框。
   * 不用原生 confirm()：阻塞主线程、样式无法统一，移动端体验尤其差。
   */
  function confirmDialog({ title, message, confirmText = '确认', danger = false }) {
    return new Promise((resolve) => {
      openModal({
        title,
        body: `<p style="color:var(--a-dim);line-height:1.7">${esc(message)}</p>`,
        actions: [
          { text: '取消', onClick: () => { closeModal(); resolve(false); } },
          {
            text: confirmText,
            kind: danger ? 'btn--danger' : 'btn--primary',
            onClick: () => { closeModal(); resolve(true); },
          },
        ],
      });
    });
  }

  function openModal({ title, body, actions = [] }) {
    const modal = $('#modal');
    $('#modal-title').textContent = title;
    $('#modal-body').innerHTML = body;

    const foot = $('#modal-foot');
    foot.innerHTML = '';
    for (const action of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn ${action.kind || ''}`;
      btn.textContent = action.text;
      btn.addEventListener('click', action.onClick);
      foot.appendChild(btn);
    }

    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    const first = $('#modal-body input, #modal-body textarea, #modal-body select, #modal-foot button');
    if (first) setTimeout(() => first.focus(), 40);
  }

  function closeModal() {
    $('#modal').hidden = true;
    document.body.style.overflow = '';
  }

  $('#modal').addEventListener('click', (e) => {
    if (e.target.closest('[data-modal-close]')) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modal').hidden) closeModal();
  });

  const fmtDate = (v) => {
    if (!v) return '—';
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return esc(v);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };

  const fmtBytes = (n) => {
    if (!n) return '—';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  };

  const statusBadge = (status) =>
    `<span class="badge badge--${esc(status)}">${
      { published: '已发布', draft: '草稿', archived: '已归档' }[status] || esc(status)
    }</span>`;

  /**
   * 通用分页条。页码窗口取当前页 ±2，首末页常驻，中间用省略号折叠。
   * 只输出 HTML；点击由视图通过事件代理读 data-page 处理（on() 绑定随渲染失效）。
   */
  function pagerHtml(page, totalPages, total) {
    if (!total) return '';
    if (totalPages <= 1) return `<p class="field__hint" style="margin-top:16px">共 ${total} 条</p>`;

    const pages = new Set([1, totalPages]);
    for (let p = page - 2; p <= page + 2; p++) {
      if (p > 1 && p < totalPages) pages.add(p);
    }
    const ordered = [...pages].sort((a, b) => a - b);

    let nums = '';
    let prev = 0;
    for (const p of ordered) {
      if (p - prev > 1) nums += '<span class="pager__gap">…</span>';
      nums += `<button class="pager__btn" type="button" data-page="${p}"${p === page ? ' aria-current="page"' : ''}>${p}</button>`;
      prev = p;
    }

    return `<nav class="pager" aria-label="分页">
      <button class="pager__btn" type="button" data-page="${page - 1}"${page <= 1 ? ' disabled' : ''}>上一页</button>
      ${nums}
      <button class="pager__btn" type="button" data-page="${page + 1}"${page >= totalPages ? ' disabled' : ''}>下一页</button>
      <span class="pager__total">第 ${page} / ${totalPages} 页 · 共 ${total} 条</span>
    </nav>`;
  }

  /**
   * 封面照片选择器 —— 替换原来的纯文本 <select>（几百张照片靠标题盲选不现实）。
   * 形态是「缩略图预览 + 选择按钮」，点选择在字段下方内联展开照片网格（带搜索），
   * 点图即选中并收起。不做成弹窗：相册编辑本身就在弹窗里，#modal 是单例，叠不了。
   *
   * 值放在一个 hidden input 里（id 由调用方给），保存逻辑照旧读 input.value，
   * 因此两处调用点（相册弹窗 / 手记编辑器）的提交代码不用变。
   */
  function coverPickerHtml(inputId, currentId, emptyLabel) {
    const current = state.allPhotos.find((p) => p.id === Number(currentId));
    return `
      <div class="cover-picker" data-cover-picker="${esc(inputId)}">
        <input type="hidden" id="${esc(inputId)}" value="${current ? current.id : ''}">
        <div class="cover-picker__current">
          <span class="cover-picker__thumb" data-cover-thumb>
            ${current ? `<img src="/assets/images/${esc(current.slug)}-sm.jpg" alt="">` : ''}
          </span>
          <span class="cover-picker__name" data-cover-name data-empty="${esc(emptyLabel)}">${current ? esc(current.title) : esc(emptyLabel)}</span>
        </div>
        <div class="cover-picker__btns">
          <button class="btn btn--sm" type="button" data-cover-open>选择封面</button>
          <button class="btn btn--sm btn--ghost" type="button" data-cover-clear>清除</button>
        </div>
        <div class="cover-picker__panel" data-cover-panel hidden>
          <input type="search" class="cover-picker__search" data-cover-search placeholder="搜索标题 / slug / 相册">
          <div class="cover-picker__grid" data-cover-grid></div>
        </div>
      </div>
    `;
  }

  /** 绑定封面选择器交互；面板网格一次渲染，搜索只做显隐过滤（不重建 DOM） */
  function bindCoverPicker(root) {
    $$('.cover-picker', root).forEach((picker) => {
      const input = $('input[type="hidden"]', picker);
      const thumb = $('[data-cover-thumb]', picker);
      const name = $('[data-cover-name]', picker);
      const panel = $('[data-cover-panel]', picker);
      const grid = $('[data-cover-grid]', picker);
      const search = $('[data-cover-search]', picker);
      const emptyLabel = name.dataset.empty; // 空态文案来自模板，不能读 textContent（那可能是当前封面名）

      const renderGrid = () => {
        grid.innerHTML = state.allPhotos
          .map(
            (p) => `
            <button class="cover-picker__cell" type="button" data-pick="${p.id}"
                    data-hay="${esc(`${p.title} ${p.slug} ${p.albumName || ''}`.toLowerCase())}"
                    title="${esc(p.title)}">
              <img src="/assets/images/${esc(p.slug)}-sm.jpg" alt="" loading="lazy" decoding="async">
            </button>`
          )
          .join('');
      };

      on($('[data-cover-open]', picker), 'click', () => {
        const opening = panel.hidden;
        panel.hidden = !opening;
        if (opening) {
          if (!grid.children.length) renderGrid(); // 首次展开才渲染，几百张图只付一次成本
          search.focus();
        }
      });

      on($('[data-cover-clear]', picker), 'click', () => {
        input.value = '';
        thumb.innerHTML = '';
        name.textContent = emptyLabel;
      });

      on(search, 'input', () => {
        const q = search.value.trim().toLowerCase();
        $$('.cover-picker__cell', grid).forEach((cell) => {
          cell.hidden = q ? !cell.dataset.hay.includes(q) : false;
        });
      });

      on(grid, 'click', (e) => {
        const cell = e.target.closest('[data-pick]');
        if (!cell) return;
        const p = state.allPhotos.find((x) => x.id === Number(cell.dataset.pick));
        if (!p) return;
        input.value = p.id;
        thumb.innerHTML = `<img src="/assets/images/${esc(p.slug)}-sm.jpg" alt="">`;
        name.textContent = p.title;
        panel.hidden = true;
      });
    });
  }

  /* ======================================================================
     03 路由
     ====================================================================== */

  const routes = {
    '': { title: '概览', render: renderDashboard },
    photos: { title: '照片', render: renderPhotos },
    albums: { title: '相册', render: renderAlbums },
    posts: { title: '拍摄手记', render: renderPosts },
    'post-edit': { title: '编辑手记', render: renderPostEditor },
    trash: { title: '回收站', render: renderTrash },
    settings: { title: '站点设置', render: renderSettings },
    sessions: { title: '登录设备', render: renderSessions },
    audit: { title: '操作记录', render: renderAudit },
  };

  const NAV = [
    { group: '内容' },
    { key: '', label: '概览' },
    { key: 'photos', label: '照片', badge: () => state.stats?.photos.total },
    { key: 'albums', label: '相册', badge: () => state.stats?.albums.total },
    { key: 'posts', label: '拍摄手记', badge: () => state.posts.stats?.total },
    { group: '系统' },
    {
      key: 'trash',
      label: '回收站',
      badge: () => {
        const n = (state.stats?.photos.trashed || 0) + (state.stats?.posts.trashed || 0);
        return n > 0 ? n : null;
      },
    },
    { key: 'settings', label: '站点设置' },
    { key: 'sessions', label: '登录设备' },
    { key: 'audit', label: '操作记录' },
  ];

  function currentRoute() {
    const hash = location.hash.replace(/^#\/?/, '');
    const [path, queryString] = hash.split('?');
    const params = Object.fromEntries(new URLSearchParams(queryString || ''));
    return { path: path || '', params };
  }

  function go(path, params) {
    const qs = params ? '?' + new URLSearchParams(params).toString() : '';
    location.hash = `#/${path}${qs}`;
  }

  async function router() {
    if (!state.admin) return renderAuth();
    const { path, params } = currentRoute();
    const route = routes[path];
    if (!route) return go('');

    renderShell(path);
    $('#page-title').textContent = route.title;

    // 先作废旧监听，再渲染本页，保证常驻节点上同一时刻只有一套委托
    resetListeners();
    try {
      await route.render(params);
    } catch (err) {
      $('#content').innerHTML = `<div class="empty"><strong>加载失败</strong><p>${esc(err.message)}</p></div>`;
    }
  }

  window.addEventListener('hashchange', router);

  /* ======================================================================
     04 登录 / 初始化
     ====================================================================== */

  async function boot() {
    try {
      const bootstrap = await fetch('/api/admin/bootstrap').then((r) => r.json());
      state.needsSetup = bootstrap.needsSetup;
    } catch {
      state.needsSetup = false;
    }

    try {
      const session = await fetch('/api/admin/session', { credentials: 'same-origin' }).then((r) => r.json());
      if (session.authenticated) {
        state.admin = session.admin;
        state.csrf = session.csrfToken;
      }
    } catch {
      /* 未登录 */
    }

    $('#boot').hidden = true;
    $('#app').hidden = false;

    if (state.admin) await refreshContext().then(router);
    else renderAuth();
  }

  /** 拉一次全局上下文：相册列表在多个页面都要用 */
  async function refreshContext() {
    try {
      const [albums, settings, stats, photos, posts] = await Promise.all([
        api('/albums'),
        api('/site/settings'),
        api('/site/stats'),
        api('/photos?limit=500'),
        api('/posts?limit=1'),
      ]);
      state.albums = albums.items;
      state.settings = settings.settings;
      state.stats = stats;
      state.allPhotos = photos.items;
      // 手记统计与分类建议：侧边栏角标、编辑器里的分类 datalist 都依赖它，
      // 不预载的话，直接用链接打开编辑器时分类建议会是空的。
      // 保留可能已由手记列表页加载的 items，不覆盖。
      state.posts = {
        ...state.posts,
        stats: posts.stats,
        categories: posts.categories || [],
      };
    } catch (err) {
      console.warn('上下文加载失败', err);
    }
  }

  function renderAuth() {
    const isSetup = state.needsSetup;
    $('#app').innerHTML = `
      <div class="auth">
        <div class="auth__panel">
          <p class="auth__mark">后台 <em>.</em></p>
          <p class="auth__sub">${
            isSetup ? '首次使用，请创建管理员账号' : '登录以管理照片、相册与手记'
          }</p>
          <form class="auth__form" id="auth-form">
            <div class="field">
              <label for="auth-user">用户名</label>
              <input type="text" id="auth-user" name="username" autocomplete="username"
                     required minlength="3" maxlength="32" ${isSetup ? 'placeholder="至少 3 位"' : ''}>
            </div>
            <div class="field">
              <label for="auth-pass">口令</label>
              <input type="password" id="auth-pass" name="password" autocomplete="${
                isSetup ? 'new-password' : 'current-password'
              }" required minlength="${isSetup ? 8 : 1}" ${
                isSetup ? 'placeholder="至少 8 位，建议用密码管理器生成"' : ''
              }>
            </div>
            ${
              isSetup
                ? `<div class="field">
                     <label for="auth-confirm">再输一次</label>
                     <input type="password" id="auth-confirm" name="confirm" autocomplete="new-password" required minlength="8">
                   </div>`
                : ''
            }
            <div id="auth-error" hidden></div>
            <button class="btn btn--primary" type="submit" style="width:100%">
              ${isSetup ? '创建并登录' : '登录'}
            </button>
          </form>
          ${
            isSetup
              ? '<p class="field__hint" style="margin-top:16px">创建完成后这个入口会自动关闭。</p>'
              : ''
          }
        </div>
      </div>
    `;

    $('#auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const btn = form.querySelector('button[type="submit"]');
      const errBox = $('#auth-error');
      errBox.hidden = true;
      btn.disabled = true;
      btn.textContent = '处理中…';

      const payload = Object.fromEntries(new FormData(form));

      try {
        if (isSetup) {
          await fetch('/api/admin/setup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }).then(async (r) => {
            const d = await r.json();
            if (!r.ok) throw new Error(d.error || '创建失败');
          });
          state.needsSetup = false;
        }

        const res = await fetch('/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: payload.username, password: payload.password }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '登录失败');

        state.admin = data.admin;
        state.csrf = data.csrfToken;
        toast('已登录', 'ok');
        await refreshContext();
        go('');
        router();
      } catch (err) {
        errBox.hidden = false;
        errBox.className = 'auth__error';
        errBox.textContent = err.message;
        btn.disabled = false;
        btn.textContent = isSetup ? '创建并登录' : '登录';
      }
    });
  }

  async function logout() {
    try {
      await api('/logout', { method: 'POST' });
    } catch {
      /* 会话可能已经过期，忽略 */
    }
    state.admin = null;
    state.csrf = null;
    toast('已登出');
    renderAuth();
  }

  /* ======================================================================
     外壳
     ====================================================================== */

  function renderShell(active) {
    $('#app').innerHTML = `
      <div class="shell">
        <aside class="sidebar">
          <div class="sidebar__brand">
            <span class="sidebar__dot"></span>
            <span>
              <span class="sidebar__name">后台</span><br>
              <span class="sidebar__sub">${esc(state.settings?.site_name || '摄影站')}</span>
            </span>
          </div>

          <nav aria-label="后台导航">
            ${NAV.map((item) => {
              if (item.group) return `<p class="sidebar__group">${item.group}</p>`;
              const badge = item.badge ? item.badge() : null;
              return `<a class="nav-item" href="#/${item.key}"${
                active === item.key ? ' aria-current="page"' : ''
              }>
                <span>${item.label}</span>
                ${badge != null ? `<span class="nav-item__badge">${badge}</span>` : ''}
              </a>`;
            }).join('')}
          </nav>

          <div class="sidebar__foot">
            <p class="sidebar__user">已登录 <b>${esc(state.admin?.displayName || state.admin?.username || '')}</b></p>
            <a class="nav-item" href="/" target="_blank" rel="noopener">查看前台 ↗</a>
            <button class="nav-item" type="button" id="btn-password">修改口令</button>
            <button class="nav-item" type="button" id="btn-logout">退出登录</button>
          </div>
        </aside>

        <main class="main">
          <header class="topbar">
            <h1 class="topbar__title" id="page-title">概览</h1>
            <div class="topbar__spacer"></div>
            <div id="page-actions"></div>
          </header>
          <div class="content" id="content">
            <div class="skeleton" style="height:120px"></div>
          </div>
        </main>
      </div>
    `;

    $('#btn-logout').addEventListener('click', logout);
    $('#btn-password').addEventListener('click', changePasswordDialog);
  }

  function setActions(html) {
    $('#page-actions').innerHTML = html;
  }

  /* ======================================================================
     05 概览
     ====================================================================== */

  async function renderDashboard() {
    setActions('');
    const data = await api('/site/stats');
    state.stats = data;

    const s = data;

    $('#content').innerHTML = `
      <div class="grid-4" style="margin-bottom:20px">
        <div class="stat">
          <p class="mono-label">照片</p>
          <p class="stat__value">${s.photos.published}<small>/ ${s.photos.total}</small></p>
          <p class="stat__sub">已发布 ${s.photos.published} · 草稿 ${s.photos.draft} · 首页推荐 ${s.photos.featured}</p>
        </div>
        <div class="stat">
          <p class="mono-label">相册</p>
          <p class="stat__value">${s.albums.total}</p>
          <p class="stat__sub">${s.albums.orphanPhotos ? `未分类照片 ${s.albums.orphanPhotos} 张` : '全部照片已归类'}</p>
        </div>
        <div class="stat">
          <p class="mono-label">手记</p>
          <p class="stat__value">${s.posts.published}<small>/ ${s.posts.total}</small></p>
          <p class="stat__sub">已发布 ${s.posts.published} · 草稿 ${s.posts.draft}</p>
        </div>
        <div class="stat">
          <p class="mono-label">图片占用</p>
          <p class="stat__value">${(s.storage.bytes / 1024 / 1024).toFixed(0)}<small>MB</small></p>
          <p class="stat__sub">${s.storage.files} 个文件</p>
        </div>
      </div>

      ${
        s.missingFiles.length
          ? `<div class="card" style="border-color:rgba(217,74,74,.45);margin-bottom:20px">
               <p style="color:#ef8080;font-weight:500;margin-bottom:8px">发现 ${s.missingFiles.length} 张照片的磁盘文件缺失</p>
               <p class="field__hint">数据库里有记录，但 assets/images 下找不到对应文件，前台会显示空框。</p>
               <div style="margin-top:12px"><button class="btn btn--sm" id="run-health">完整检查</button></div>
             </div>`
          : ''
      }

      ${
        (s.photos.trashed || 0) + (s.posts.trashed || 0) > 0
          ? `<div class="card" style="margin-bottom:20px;display:flex;align-items:center;gap:16px">
               <div>
                 <p style="font-weight:500;margin-bottom:4px">回收站里有 ${s.photos.trashed + s.posts.trashed} 条内容</p>
                 <p class="field__hint">照片 ${s.photos.trashed} 张 · 手记 ${s.posts.trashed} 篇，到期会自动彻底删除。</p>
               </div>
               <a class="btn btn--sm" href="#/trash" style="margin-left:auto">前往回收站</a>
             </div>`
          : ''
      }

      <div class="card card--flush">
        <div class="card__head">
          <span class="card__title">最近操作</span>
          <a class="btn btn--sm btn--ghost" href="#/audit" style="margin-left:auto">全部记录</a>
        </div>
        <div class="audit" style="padding:0 20px">
          ${s.recent.map(auditRow).join('') || '<p class="field__hint" style="padding:20px">还没有操作记录</p>'}
        </div>
      </div>
    `;

    const health = $('#run-health');
    if (health) {
      on(health, 'click', async () => {
        health.disabled = true;
        health.textContent = '检查中…';
        try {
          const r = await api('/photos/health');
          if (r.broken.length === 0) toast(`全部 ${r.checked} 张照片文件齐全`, 'ok');
          else toast(`发现 ${r.broken.length} 张缺文件：${r.broken.slice(0, 3).map((b) => b.slug).join('、')}${r.broken.length > 3 ? ' 等' : ''}`, 'err');
        } catch (err) {
          toast(err.message, 'err');
        } finally {
          health.disabled = false;
          health.textContent = '完整检查';
        }
      });
    }
  }

  const auditRow = (a) => `
    <div class="audit__row">
      <span class="audit__time">${fmtDate(a.created_at)}</span>
      <span class="audit__action audit__action--${esc(a.action)}">${esc(a.action)}</span>
      <span class="audit__detail">${esc(a.detail || a.target_id || a.target_type)}</span>
      <span class="audit__ip">${esc(a.ip || '')}</span>
    </div>
  `;

  /* ======================================================================
     06 照片
     ====================================================================== */

  async function renderPhotos() {
    resetListeners();
    const sel = state.photoSelect;

    setActions(`
      <button class="btn${sel.active ? ' btn--accent' : ''}" type="button" id="btn-select">
        ${sel.active ? `已选 ${sel.ids.size} 张 · 退出选择` : '选择'}
      </button>
      <button class="btn btn--primary" type="button" id="btn-upload">上传照片</button>
    `);

    const PAGE_SIZE = 60;
    const query = new URLSearchParams();
    if (state.filters.photoStatus) query.set('status', state.filters.photoStatus);
    if (state.filters.photoAlbum) query.set('albumId', state.filters.photoAlbum);
    if (state.filters.photoSearch) query.set('search', state.filters.photoSearch);
    query.set('limit', String(PAGE_SIZE));
    query.set('page', String(state.filters.photoPage));

    const data = await api(`/photos?${query}`);
    state.photos = data;

    $('#content').innerHTML = `
      <div class="toolbar">
        <input type="search" class="toolbar__search" id="f-search" placeholder="搜索标题 / slug / 地点 / 机身"
               value="${esc(state.filters.photoSearch)}">
        <select id="f-album">
          <option value="">全部相册</option>
          ${state.albums
            .map(
              (a) =>
                `<option value="${a.id}"${
                  String(a.id) === String(state.filters.photoAlbum) ? ' selected' : ''
                }>${esc(a.name)}</option>`
            )
            .join('')}
        </select>
        <select id="f-status">
          <option value="">全部状态</option>
          <option value="published"${state.filters.photoStatus === 'published' ? ' selected' : ''}>已发布</option>
          <option value="draft"${state.filters.photoStatus === 'draft' ? ' selected' : ''}>草稿</option>
          <option value="archived"${state.filters.photoStatus === 'archived' ? ' selected' : ''}>已归档</option>
        </select>
        <span class="mono-label">共 ${data.total} 张</span>
      </div>

      ${
        data.items.length
          ? `<div class="photo-grid${sel.active ? ' is-selecting' : ''}">${data.items.map(photoTile).join('')}</div>`
          : `<div class="empty"><strong>还没有照片</strong><p>点右上角「上传照片」，或直接把文件拖进这个区域。</p></div>`
      }

      ${pagerHtml(data.page, data.totalPages, data.total)}

      <div class="batch-bar" ${sel.active && sel.ids.size ? '' : 'hidden'}>
        <span class="batch-bar__count">已选 <b>${sel.ids.size}</b> 张</span>
        <select id="batch-status" aria-label="批量改状态">
          <option value="published">发布</option>
          <option value="draft">转为草稿</option>
          <option value="archived">归档</option>
        </select>
        <button class="btn btn--sm" type="button" data-batch="set-status">改状态</button>
        <select id="batch-album" aria-label="批量移入相册">
          <option value="">未分类</option>
          ${state.albums.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}
        </select>
        <button class="btn btn--sm" type="button" data-batch="move">移相册</button>
        <button class="btn btn--sm btn--danger" type="button" data-batch="trash">删除</button>
        <button class="btn btn--sm btn--ghost" type="button" data-batch="cancel">取消选择</button>
      </div>
    `;

    // 筛选/搜索变化：回到第 1 页并退出多选（选中集是基于旧结果的，留着会误操作）
    const resetQuery = () => {
      state.filters.photoPage = 1;
      exitSelectMode();
    };
    const rebind = () => {
      state.filters.photoStatus = $('#f-status').value;
      state.filters.photoAlbum = $('#f-album').value;
      resetQuery();
      renderPhotos();
    };
    on($('#f-status'), 'change', rebind);
    on($('#f-album'), 'change', rebind);

    let timer;
    on($('#f-search'), 'input', (e) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        state.filters.photoSearch = e.target.value.trim();
        resetQuery();
        renderPhotos().then(() => {
          const input = $('#f-search');
          if (input) {
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
          }
        });
      }, 320);
    });

    on($('#btn-upload'), 'click', uploadDialog);
    on($('#btn-select'), 'click', () => {
      if (sel.active) exitSelectMode();
      else sel.active = true;
      renderPhotos();
    });

    on($('#content'), 'click', async (e) => {
      // 分页
      const pageBtn = e.target.closest('[data-page]');
      if (pageBtn && !pageBtn.disabled) {
        state.filters.photoPage = Number(pageBtn.dataset.page);
        renderPhotos();
        return;
      }

      // 批量操作
      const batchBtn = e.target.closest('[data-batch]');
      if (batchBtn) {
        await runBatch(batchBtn.dataset.batch);
        return;
      }

      const tile = e.target.closest('[data-photo-id]');
      if (!tile) return;
      const id = Number(tile.dataset.photoId);

      // 多选模式：点击卡片 = 勾选；Shift+点击 = 范围连选
      if (sel.active) {
        const visibleIds = state.photos.items.map((p) => p.id);
        const idx = visibleIds.indexOf(id);
        if (e.shiftKey && sel.lastIndex >= 0 && idx >= 0) {
          const [a, b] = [Math.min(sel.lastIndex, idx), Math.max(sel.lastIndex, idx)];
          for (let i = a; i <= b; i++) sel.ids.add(visibleIds[i]);
        } else if (sel.ids.has(id)) {
          sel.ids.delete(id);
        } else {
          sel.ids.add(id);
        }
        sel.lastIndex = idx;
        // 范围连选一次改动一批卡片，逐张同步 class 而不是只动被点那张；
        // 勾选角标的 ✓ 由 CSS 按 .is-selected 生成，这里不用碰 DOM 内容
        $$('.photo-tile').forEach((t) => {
          t.classList.toggle('is-selected', sel.ids.has(Number(t.dataset.photoId)));
        });
        updateBatchBar();
        return;
      }

      if (e.target.closest('[data-act="edit"]')) editPhotoDialog(id);
      else if (e.target.closest('[data-act="replace"]')) replacePhotoDialog(id);
      else if (e.target.closest('[data-act="delete"]')) deletePhoto(id);
    });

    // Esc 退出多选
    on(document, 'keydown', (e) => {
      if (e.key === 'Escape' && state.photoSelect.active && $('#modal').hidden) {
        exitSelectMode();
        renderPhotos();
      }
    });

    // 拖拽上传：直接把文件拖到网格区域
    const zone = $('#content');
    const isFileDrag = (e) => (e.dataTransfer?.types || []).includes('Files');
    on(zone, 'dragover', (e) => {
      if (!isFileDrag(e)) return; // 卡片重排走自己的逻辑，不亮上传框
      e.preventDefault();
      zone.style.outline = '2px dashed var(--a-accent)';
      zone.style.outlineOffset = '8px';
    });
    on(zone, 'dragleave', () => {
      zone.style.outline = '';
      zone.style.outlineOffset = '';
    });
    on(zone, 'drop', (e) => {
      // 文件拖放走上传；照片卡片拖放走排序（卡片不携带 files）
      e.preventDefault();
      zone.style.outline = '';
      zone.style.outlineOffset = '';
      const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'));
      if (files.length) uploadDialog(files);
    });

    bindPhotoSorting();
  }

  /** 退出多选并清空选中集 */
  function exitSelectMode() {
    state.photoSelect.active = false;
    state.photoSelect.ids.clear();
    state.photoSelect.lastIndex = -1;
  }

  /** 选择数量变化后，只更新批量栏与计数，不整页重渲染（保留滚动位置） */
  function updateBatchBar() {
    const sel = state.photoSelect;
    const bar = $('.batch-bar');
    if (!bar) return;
    bar.hidden = !(sel.active && sel.ids.size);
    const count = $('.batch-bar__count b', bar);
    if (count) count.textContent = sel.ids.size;
    const toggle = $('#btn-select');
    if (toggle) toggle.textContent = `已选 ${sel.ids.size} 张 · 退出选择`;
  }

  /** 批量操作：确认 → 提交 → 刷新 */
  async function runBatch(action) {
    const sel = state.photoSelect;
    if (!sel.ids.size) return;
    const ids = [...sel.ids];

    if (action === 'cancel') {
      exitSelectMode();
      renderPhotos();
      return;
    }

    let body;
    if (action === 'set-status') {
      body = { action, ids, value: $('#batch-status').value };
    } else if (action === 'move') {
      body = { action, ids, value: $('#batch-album').value };
    } else if (action === 'trash') {
      const ok = await confirmDialog({
        title: '批量删除',
        message: `确定把这 ${ids.length} 张照片删除吗？它们会进入回收站（保留 30 天可恢复），前台立即不可见；被用作封面或推荐位的引用会被解除。`,
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;
      body = { action, ids };
    }

    try {
      const r = await api('/photos/batch', { method: 'POST', body });
      toast(`已处理 ${r.affected} 张${r.skipped ? `，跳过 ${r.skipped} 张` : ''}`, 'ok');
      exitSelectMode();
      await refreshContext();
      renderPhotos();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  /**
   * 照片拖拽排序。文件上传的拖放与卡片重排共用同一个网格：
   * 拖拽照片卡片时 dataTransfer 带内部标记，不含文件，因此与上传互不冲突。
   * 只在「全部状态 + 全部相册」视图下启用，否则提交的顺序与用户所见不一致。
   */
  function bindPhotoSorting() {
    // 多选模式下禁用排序：两种点击/拖拽语义不能共存，混在一起必然误操作
    if (state.photoSelect.active) return;
    // 分页后禁用：提交的 ids 只有当前这一页，拖了会打乱全量顺序
    if ((state.photos.totalPages || 1) > 1) return;
    if (state.filters.photoStatus || state.filters.photoAlbum || state.filters.photoSearch) return;
    const grid = $('.photo-grid');
    if (!grid) return;

    let draggedId = null;

    on(grid, 'dragstart', (e) => {
      const tile = e.target.closest('[data-photo-id]');
      if (!tile) return;
      draggedId = Number(tile.dataset.photoId);
      tile.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', String(draggedId)); } catch { /* 某些浏览器限制 */ }
    });
    on(grid, 'dragend', () => {
      $$('.photo-tile', grid).forEach((t) => t.classList.remove('is-dragging', 'is-drop-before'));
      draggedId = null;
    });
    on(grid, 'dragover', (e) => {
      const tile = e.target.closest('[data-photo-id]');
      if (!tile || !draggedId || Number(tile.dataset.photoId) === draggedId) return;
      e.preventDefault();
      e.stopPropagation(); // 别冒泡到外层上传区，否则会闪现上传虚线框
      e.dataTransfer.dropEffect = 'move';
      $$('.photo-tile', grid).forEach((t) => t.classList.remove('is-drop-before'));
      const rect = tile.getBoundingClientRect();
      const before = e.clientX < rect.left + rect.width / 2 || e.clientY < rect.top + rect.height / 2;
      tile.classList.add('is-drop-before');
      tile.dataset.dropPos = before ? 'before' : 'after';
    });
    on(grid, 'drop', async (e) => {
      const tile = e.target.closest('[data-photo-id]');
      if (!tile || !draggedId || Number(tile.dataset.photoId) === draggedId) return;
      e.preventDefault();
      e.stopPropagation();

      const ids = state.photos.items.map((p) => p.id);
      const from = ids.indexOf(draggedId);
      if (from < 0) return;
      ids.splice(from, 1);
      let to = ids.indexOf(Number(tile.dataset.photoId));
      if (tile.dataset.dropPos === 'after') to += 1;
      ids.splice(to, 0, draggedId);

      $$('.photo-tile', grid).forEach((t) => t.classList.remove('is-dragging', 'is-drop-before'));
      try {
        await api('/photos/reorder', { method: 'POST', body: { ids } });
        toast('排序已保存', 'ok');
        await renderPhotos();
      } catch (err) {
        toast(err.message, 'err');
        renderPhotos();
      }
    });
  }

  const photoTile = (p) => {
    // 只有「全量、单页」视图下的拖拽顺序才与提交给后端的 ids 一致；
    // 筛选、分页、多选模式里都禁用排序
    const selecting = state.photoSelect.active;
    const canSort =
      !selecting &&
      (state.photos.totalPages || 1) <= 1 &&
      !(state.filters.photoStatus || state.filters.photoAlbum || state.filters.photoSearch);
    const selected = state.photoSelect.ids.has(p.id);
    return `
    <article class="photo-tile${selected ? ' is-selected' : ''}" data-photo-id="${p.id}"${canSort ? ' draggable="true" title="拖动可调整排序"' : ''}>
      <div class="photo-tile__frame">
        <img src="/assets/images/${esc(p.slug)}-sm.jpg" alt="" loading="lazy" decoding="async">
        ${statusBadge(p.status)}
        ${selecting ? `<span class="photo-tile__check" aria-hidden="true"></span>` : ''}
      </div>
      <div class="photo-tile__body">
        <p class="photo-tile__title">${esc(p.title)}</p>
        <p class="photo-tile__meta">${esc(p.albumName || '未分类')} · ${p.width}×${p.height}</p>
        <p class="photo-tile__meta">${esc(p.slug)}</p>
        ${
          p.isFeatured
            ? '<p class="photo-tile__meta"><span class="badge badge--accent">首页推荐</span></p>'
            : ''
        }
      </div>
      <div class="photo-tile__actions">
        <button class="btn btn--sm" type="button" data-act="edit">编辑</button>
        <button class="btn btn--sm" type="button" data-act="replace">换图</button>
        <button class="btn btn--sm btn--danger" type="button" data-act="delete">删除</button>
      </div>
    </article>
  `;
  };

  /* ── 上传 ─────────────────────────────────────────────────────────────── */

  function uploadDialog(prefilled) {
    openModal({
      title: '上传照片',
      body: `
        <div class="dropzone" id="dz" tabindex="0" role="button" aria-label="选择或拖入照片">
          <p class="dropzone__title">把照片拖到这里，或点击选择</p>
          <p class="dropzone__hint">支持 JPG / PNG / WebP / TIFF / AVIF，单张最大 40MB，一次最多 20 张</p>
          <input type="file" id="dz-input" accept="image/*" multiple hidden>
        </div>

        <div class="grid-3">
          <div class="field">
            <label for="up-album">归入相册</label>
            <select id="up-album">
              <option value="">暂不分类</option>
              ${state.albums.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="up-status">状态</label>
            <select id="up-status">
              <option value="draft">草稿（不公开）</option>
              <option value="published">直接发布</option>
            </select>
          </div>
          <div class="field">
            <label for="up-trim">裁掉底部</label>
            <input type="number" id="up-trim" value="0" min="0" max="20" step="1">
            <p class="field__hint">百分比。用于去掉生成图自带的标识，自己拍的照片填 0。</p>
          </div>
        </div>

        <p class="field__hint">
          上传后服务端会自动完成：三档尺寸（1600 / 1000 / 560px）、LQIP 占位图、EXIF 提取。
          标题默认取文件名，slug 自动从文件名生成并去重。
        </p>

        <div class="upload-queue" id="queue"></div>
      `,
      actions: [
        {
          text: '关闭',
          onClick: () => {
            // 「关闭」按钮 = 取消全部并收起；Esc / 遮罩关闭只是收起弹窗，
            // 上传在后台继续完成 —— 与多数上传管理器一致，误按 Esc 不毁批次
            activeJobs.forEach((j) => j.ctl.abort());
            uploadCtl?.abort();
            closeModal();
          },
        },
      ],
    });

    const input = $('#dz-input');
    const zone = $('#dz');
    const queue = $('#queue');
    let uploadCtl = null;
    let activeJobs = [];

    zone.addEventListener('click', () => input.click());
    zone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        input.click();
      }
    });
    zone.addEventListener('dragover', (e) => {
      e.preventDefault();
      zone.classList.add('is-over');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('is-over'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('is-over');
      start(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/')));
    });
    input.addEventListener('change', () => start(Array.from(input.files)));

    if (prefilled?.length) start(prefilled);

    async function start(files) {
      if (!files.length) return;

      // batchCtl 是本批次的本地引用：上传未结束时又拖入第二批会替换 uploadCtl，
      // 收尾逻辑（关弹窗/刷新）必须只认自己这批，否则会误关第二批的队列
      const batchCtl = (uploadCtl = new AbortController());

      // 建好全部行再开始上传：用户能一次看到整个批次的进度，
      // 也能在任一时刻从行尾按钮取消单张
      const jobs = files.map((file) => {
        const row = document.createElement('div');
        row.className = 'upload-row';
        row.innerHTML = `
          <div class="upload-row__thumb"></div>
          <div>
            <p class="upload-row__name">${esc(file.name)}</p>
            <div class="progress"><div class="progress__bar"></div></div>
          </div>
          <span class="upload-row__status">等待中</span>
          <button class="upload-row__cancel" type="button" title="取消这张" aria-label="取消这张">✕</button>
        `;
        queue.appendChild(row);

        // 本地预览缩略图，不需要等服务器返回
        const reader = new FileReader();
        reader.onload = () => {
          row.querySelector('.upload-row__thumb').innerHTML =
            `<img src="${reader.result}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:4px">`;
        };
        reader.readAsDataURL(file);

        const ctl = new AbortController();
        row.querySelector('.upload-row__cancel').addEventListener('click', () => ctl.abort());
        return { file, row, ctl, done: false };
      });
      activeJobs = jobs;

      // 并发 2 而不是逐张串行：大图上传受带宽限制，两张并行几乎不占额外 CPU，
      // 总耗时大约减半；更多并发对 40MB 上限的单文件收益递减
      const CONCURRENCY = 2;
      let cursor = 0;
      const worker = async () => {
        while (cursor < jobs.length) {
          if (batchCtl.signal.aborted) return;
          const job = jobs[cursor++];
          if (job.done) continue;
          await uploadOne(job);
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));

      const cancelled = jobs.filter((j) => j.cancelled).length;
      if (batchCtl.signal.aborted) return; // 整个弹窗被「关闭」按钮取消，不刷新（视图可能已切换）
      toast(cancelled ? `上传结束，${cancelled} 张被取消` : '上传流程结束，正在刷新列表…', 'ok');
      await refreshContext();
      setTimeout(() => {
        if (batchCtl !== uploadCtl) return; // 已有新批次接管弹窗，别替它收尾
        closeModal();
        renderPhotos();
      }, 900);

      async function uploadOne(job) {
        const { file, row, ctl } = job;
        const bar = row.querySelector('.progress__bar');
        const status = row.querySelector('.upload-row__status');

        const form = new FormData();
        form.append('files', file);
        form.append('albumId', $('#up-album').value);
        form.append('status', $('#up-status').value);
        form.append('trimBottom', String((Number($('#up-trim').value) || 0) / 100));

        try {
          status.textContent = '上传中…';
          bar.style.width = '45%';
          const data = await apiJson('/photos/upload', form, ctl.signal);
          job.done = true;
          bar.style.width = '100%';
          row.classList.add('is-ok');
          const item = data.uploaded[0];
          status.textContent = item ? `${item.width}×${item.height}` : '完成';
          if (data.failed?.length) {
            row.classList.add('is-fail');
            status.textContent = data.failed[0].error;
          }
        } catch (err) {
          job.done = true;
          if (err.name === 'AbortError') {
            job.cancelled = true;
            row.classList.add('is-fail');
            status.textContent = '已取消';
            return;
          }
          bar.style.width = '100%';
          bar.style.background = 'var(--a-danger)';
          row.classList.add('is-fail');
          status.textContent = err.message;
        }
      }
    }
  }

  /** 带 FormData 的请求（不能设 Content-Type）；signal 用于取消上传 */
  async function apiJson(path, formData, signal) {
    const res = await fetch(`/api/admin${path}`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': state.csrf },
      body: formData,
      credentials: 'same-origin',
      signal,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      state.admin = null;
      renderAuth();
      throw new Error('会话已失效');
    }
    if (!res.ok) throw new Error(data.error || `上传失败（${res.status}）`);
    return data;
  }

  /* ── 编辑 ─────────────────────────────────────────────────────────────── */

  async function editPhotoDialog(id) {
    const { item: p } = await api(`/photos/${id}`);

    openModal({
      title: `编辑 · ${p.title}`,
      body: `
        <div class="grid-2">
          <div class="field">
            <label for="e-title">标题</label>
            <input type="text" id="e-title" value="${esc(p.title)}" maxlength="120">
          </div>
          <div class="field">
            <label for="e-slug">slug（文件名）</label>
            <input type="text" id="e-slug" value="${esc(p.slug)}" maxlength="80">
            <p class="field__hint">改这个会同时重命名磁盘上的三档文件，已经在外部引用的链接会失效。</p>
          </div>
        </div>

        <div class="grid-3">
          <div class="field">
            <label for="e-album">相册</label>
            <select id="e-album">
              <option value="">未分类</option>
              ${state.albums
                .map(
                  (a) =>
                    `<option value="${a.id}"${a.id === p.albumId ? ' selected' : ''}>${esc(a.name)}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="e-status">状态</label>
            <select id="e-status">
              <option value="draft"${p.status === 'draft' ? ' selected' : ''}>草稿</option>
              <option value="published"${p.status === 'published' ? ' selected' : ''}>已发布</option>
              <option value="archived"${p.status === 'archived' ? ' selected' : ''}>已归档</option>
            </select>
          </div>
          <div class="field">
            <label for="e-place">拍摄地</label>
            <input type="text" id="e-place" value="${esc(p.place)}" maxlength="80">
          </div>
        </div>

        <div class="field">
          <label for="e-caption">现场说明（灯箱里显示）</label>
          <textarea id="e-caption" maxlength="2000">${esc(p.caption)}</textarea>
        </div>

        <div class="field">
          <label for="e-alt">替代文本（无障碍与 SEO）</label>
          <textarea id="e-alt" maxlength="300" style="min-height:60px">${esc(p.altText)}</textarea>
        </div>

        <p class="mono-label">拍摄参数</p>
        <div class="grid-3">
          ${[
            ['e-camera', '机身', p.camera],
            ['e-lens', '镜头', p.lens],
            ['e-focal', '焦距', p.focal],
            ['e-aperture', '光圈', p.aperture],
            ['e-shutter', '快门', p.shutter],
            ['e-iso', 'ISO', p.iso],
            ['e-date', '拍摄日期', p.shotDate],
            ['e-series', '系列编号', p.seriesNo],
          ]
            .map(
              ([id2, label, value]) => `
            <div class="field">
              <label for="${id2}">${label}</label>
              <input type="text" id="${id2}" value="${esc(value)}" maxlength="80">
            </div>`
            )
            .join('')}
        </div>

        <label class="checkbox">
          <input type="checkbox" id="e-featured"${p.isFeatured ? ' checked' : ''}>
          放到首页横向胶片条
        </label>
      `,
      actions: [
        { text: '取消', onClick: closeModal },
        {
          text: '保存',
          kind: 'btn--primary',
          onClick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            btn.textContent = '保存中…';
            try {
              await api(`/photos/${id}`, {
                method: 'PATCH',
                body: {
                  title: $('#e-title').value,
                  slug: $('#e-slug').value,
                  albumId: $('#e-album').value || null,
                  status: $('#e-status').value,
                  place: $('#e-place').value,
                  caption: $('#e-caption').value,
                  altText: $('#e-alt').value,
                  camera: $('#e-camera').value,
                  lens: $('#e-lens').value,
                  focal: $('#e-focal').value,
                  aperture: $('#e-aperture').value,
                  shutter: $('#e-shutter').value,
                  iso: $('#e-iso').value,
                  shotDate: $('#e-date').value,
                  seriesNo: $('#e-series').value,
                  isFeatured: $('#e-featured').checked,
                },
              });
              toast('已保存', 'ok');
              closeModal();
              await refreshContext();
              renderPhotos();
            } catch (err) {
              toast(err.message, 'err');
              btn.disabled = false;
              btn.textContent = '保存';
            }
          },
        },
      ],
    });
  }

  async function replacePhotoDialog(id) {
    const { item: p } = await api(`/photos/${id}`);

    openModal({
      title: `换图 · ${p.title}`,
      body: `
        <p class="field__hint">
          用新图替换当前文件，<b>保留 id 与 slug</b>，因此前台链接、缓存与外部引用都不会失效。
          三档尺寸与 LQIP 会自动重算。
        </p>
        <div class="dropzone" id="rz" tabindex="0" role="button">
          <p class="dropzone__title">点击选择，或把新图拖进来</p>
          <p class="dropzone__hint">当前尺寸 ${p.width}×${p.height} · 文件 ${esc(p.slug)}.jpg</p>
          <input type="file" id="rz-input" accept="image/*" hidden>
        </div>
        <div class="field">
          <label for="rz-trim">裁掉底部（%）</label>
          <input type="number" id="rz-trim" value="0" min="0" max="20">
        </div>
      `,
      actions: [{ text: '取消', onClick: closeModal }],
    });

    const input = $('#rz-input');
    $('#rz').addEventListener('click', () => input.click());
    $('#rz').addEventListener('dragover', (e) => e.preventDefault());
    $('#rz').addEventListener('drop', (e) => {
      e.preventDefault();
      if (e.dataTransfer.files[0]) upload(e.dataTransfer.files[0]);
    });
    input.addEventListener('change', () => input.files[0] && upload(input.files[0]));

    async function upload(file) {
      const form = new FormData();
      form.append('file', file);
      form.append('trimBottom', String((Number($('#rz-trim').value) || 0) / 100));
      try {
        await apiJson(`/photos/${id}/replace`, form);
        toast('换图完成', 'ok');
        closeModal();
        await refreshContext();
        renderPhotos();
      } catch (err) {
        toast(err.message, 'err');
      }
    }
  }

  async function deletePhoto(id) {
    const p = state.photos.items.find((x) => x.id === id);
    const ok = await confirmDialog({
      title: '删除照片',
      message: `确定删除「${p?.title || id}」吗？照片会进入回收站（保留 30 天，可在回收站恢复或彻底删除），前台立即不可见。如果它被用作相册或手记封面、或在首页推荐位，这些引用会被解除。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;

    try {
      await api(`/photos/${id}`, { method: 'DELETE' });
      toast('已删除，可在回收站恢复', 'ok');
      // 删掉的若是当页最后一张，退到上一页，否则会停在空白页上
      if (state.photos.items.length === 1 && state.filters.photoPage > 1) {
        state.filters.photoPage -= 1;
      }
      await refreshContext();
      renderPhotos();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  /* ======================================================================
     07 相册
     ====================================================================== */

  async function renderAlbums() {
    resetListeners();
    setActions('<button class="btn btn--primary" type="button" id="btn-album-new">新建相册</button>');
    const { items } = await api('/albums');
    state.albums = items;

    $('#content').innerHTML = `
      <div class="card card--flush">
        <table class="table">
          <thead>
            <tr>
              <th>封面</th><th>名称</th><th>slug</th><th>照片</th><th>状态</th><th></th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (a) => `
              <tr data-album-id="${a.id}" draggable="true" title="拖动整行可调整前台排序">
                <td>${
                  a.coverSlug
                    ? `<img class="table__thumb" src="/assets/images/${esc(a.coverSlug)}-sm.jpg" alt="">`
                    : '<div class="table__thumb"></div>'
                }</td>
                <td>
                  <div style="font-weight:500">${esc(a.name)}</div>
                  <div class="field__hint">${esc(a.nameEn || '')} ${a.seriesNo ? `· ${esc(a.seriesNo)}` : ''}</div>
                </td>
                <td><code style="font-family:'IBM Plex Mono',monospace;font-size:12px">${esc(a.slug)}</code></td>
                <td>${a.photoCount}</td>
                <td>${
                  a.isVisible
                    ? '<span class="badge badge--published">显示</span>'
                    : '<span class="badge">隐藏</span>'
                }</td>
                <td class="is-actions">
                  <button class="btn btn--sm" type="button" data-act="edit">编辑</button>
                  <button class="btn btn--sm btn--danger" type="button" data-act="delete">删除</button>
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
      <p class="field__hint" style="margin-top:12px">
        删除相册不会删除照片 —— 照片会退回「未分类」，可以再指派到别的相册。
      </p>
    `;

    on($('#btn-album-new'), 'click', () => albumDialog(null));

    on($('#content'), 'click', async (e) => {
      const row = e.target.closest('[data-album-id]');
      if (!row) return;
      const id = Number(row.dataset.albumId);
      const album = state.albums.find((a) => a.id === id);

      if (e.target.closest('[data-act="edit"]')) albumDialog(album);
      else if (e.target.closest('[data-act="delete"]')) {
        const ok = await confirmDialog({
          title: '删除相册',
          message:
            `确定删除相册「${album.name}」吗？` +
            (album.photoCount
              ? `它下面的 ${album.photoCount} 张已发布照片会退回「未分类」，照片本身不会被删除。`
              : '该相册下没有照片。'),
          confirmText: '删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await api(`/albums/${id}`, { method: 'DELETE' });
          toast('已删除，照片已退回未分类', 'ok');
          await refreshContext();
          renderAlbums();
        } catch (err) {
          toast(err.message, 'err');
        }
      }
    });

    bindAlbumSorting();
  }

  /** 相册拖拽排序：拖动表格行，落位后整表顺序提交到 /albums/reorder */
  function bindAlbumSorting() {
    const tbody = $('.table tbody');
    if (!tbody) return;
    let draggedId = null;

    on(tbody, 'dragstart', (e) => {
      const row = e.target.closest('[data-album-id]');
      if (!row) return;
      draggedId = Number(row.dataset.albumId);
      row.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', String(draggedId)); } catch { /* noop */ }
    });
    on(tbody, 'dragend', () => {
      $$('[data-album-id]', tbody).forEach((r) => r.classList.remove('is-dragging', 'is-drop-before'));
      draggedId = null;
    });
    on(tbody, 'dragover', (e) => {
      const row = e.target.closest('[data-album-id]');
      if (!row || !draggedId || Number(row.dataset.albumId) === draggedId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      $$('[data-album-id]', tbody).forEach((r) => r.classList.remove('is-drop-before', 'is-drop-after'));
      const rect = row.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      row.classList.add(before ? 'is-drop-before' : 'is-drop-after');
      row.dataset.dropPos = before ? 'before' : 'after';
    });
    on(tbody, 'drop', async (e) => {
      const row = e.target.closest('[data-album-id]');
      if (!row || !draggedId || Number(row.dataset.albumId) === draggedId) return;
      e.preventDefault();
      const ids = state.albums.map((a) => a.id);
      const from = ids.indexOf(draggedId);
      if (from < 0) return;
      ids.splice(from, 1);
      let to = ids.indexOf(Number(row.dataset.albumId));
      if (row.dataset.dropPos === 'after') to += 1;
      ids.splice(to, 0, draggedId);
      try {
        await api('/albums/reorder', { method: 'POST', body: { ids } });
        toast('相册顺序已保存', 'ok');
        await refreshContext();
        renderAlbums();
      } catch (err) {
        toast(err.message, 'err');
        renderAlbums();
      }
    });
  }

  /**
   * 器材 / 履历这类「行内带文本框」列表的拖拽排序。
   * 为什么不照搬照片网格让整行常驻 draggable：那样行内输入框会无法划词、
   * 难以聚焦。这里只有在按住拖拽手柄的瞬间（pointerdown）才把该行置为可拖，
   * pointerup / dragend 立即收回。
   * 排序即时落库，成功后只做本地 DOM 重排、不整页重渲染 —— 否则同页其它
   * 尚未保存的输入会被清空；失败则把行回插到拖拽前的位置。
   * id 为 "new" 的未保存行没有后端 id，不参与排序。
   */
  function bindRowSorting(container, idKey, endpoint, items) {
    if (!container) return;
    const rowSel = '.row-item--sortable';
    let dragged = null;
    let prevAnchor = null; // 拖拽前的上一个兄弟，失败时据此回插

    const clearHints = () =>
      $$(rowSel, container).forEach((r) =>
        r.classList.remove('is-dragging', 'is-drop-before', 'is-drop-after')
      );
    const unlockAll = () =>
      $$(rowSel, container).forEach((r) => r.removeAttribute('draggable'));

    // 只有从手柄按下才临时开启拖拽，输入框区域的划词/聚焦不受影响
    on(container, 'pointerdown', (e) => {
      const handle = e.target.closest('.row-item__handle');
      if (!handle || handle.classList.contains('is-disabled')) return;
      const row = handle.closest(rowSel);
      if (row && row.dataset[idKey] !== 'new') row.setAttribute('draggable', 'true');
    });
    on(document, 'pointerup', unlockAll);

    on(container, 'dragstart', (e) => {
      const row = e.target.closest(rowSel);
      if (!row || row.dataset[idKey] === 'new' || !row.hasAttribute('draggable')) {
        e.preventDefault();
        return;
      }
      dragged = row;
      prevAnchor = row.previousElementSibling;
      row.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', row.dataset[idKey]); } catch { /* 某些浏览器限制 */ }
    });

    on(container, 'dragend', () => {
      clearHints();
      unlockAll();
      dragged = null;
      prevAnchor = null;
    });

    on(container, 'dragover', (e) => {
      const row = e.target.closest(rowSel);
      if (!row || !dragged || row === dragged || row.dataset[idKey] === 'new') return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      $$(rowSel, container).forEach((r) => r.classList.remove('is-drop-before', 'is-drop-after'));
      const rect = row.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      row.classList.add(before ? 'is-drop-before' : 'is-drop-after');
      row.dataset.dropPos = before ? 'before' : 'after';
    });

    on(container, 'drop', async (e) => {
      const row = e.target.closest(rowSel);
      if (!row || !dragged || row === dragged || row.dataset[idKey] === 'new') return;
      e.preventDefault();
      const moving = dragged;
      const anchor = prevAnchor;
      const before = row.dataset.dropPos !== 'after';

      // 先移动 DOM 给出即时反馈，再请求后端；失败时回插原位
      container.insertBefore(moving, before ? row : row.nextElementSibling);
      const ids = $$(rowSel, container)
        .map((r) => Number(r.dataset[idKey]))
        .filter((id) => Number.isInteger(id) && id > 0);

      clearHints();
      unlockAll();
      dragged = null;
      prevAnchor = null;

      try {
        await api(endpoint, { method: 'POST', body: { ids } });
        // 内存顺序同步为 DOM 顺序，与「保存全部设置」的遍历口径保持一致
        const byId = new Map(items.map((x) => [x.id, x]));
        items.splice(0, items.length, ...ids.map((id) => byId.get(id)).filter(Boolean));
        toast('顺序已保存', 'ok');
      } catch (err) {
        toast(err.message, 'err');
        container.insertBefore(moving, anchor ? anchor.nextElementSibling : container.firstChild);
      }
    });
  }

  function albumDialog(album) {
    const isNew = !album;

    openModal({
      title: isNew ? '新建相册' : `编辑 · ${album.name}`,
      body: `
        <div class="grid-2">
          <div class="field">
            <label for="a-name">名称</label>
            <input type="text" id="a-name" value="${esc(album?.name || '')}" maxlength="40" placeholder="人像">
          </div>
          <div class="field">
            <label for="a-slug">slug</label>
            <input type="text" id="a-slug" value="${esc(album?.slug || '')}" maxlength="80" placeholder="portrait">
            <p class="field__hint">用于前台筛选地址 ?cat=portrait，只能用小写字母、数字和连字符。</p>
          </div>
        </div>

        <div class="grid-3">
          <div class="field">
            <label for="a-en">英文名</label>
            <input type="text" id="a-en" value="${esc(album?.nameEn || '')}" maxlength="40" placeholder="Portrait">
          </div>
          <div class="field">
            <label for="a-series">系列编号</label>
            <input type="text" id="a-series" value="${esc(album?.seriesNo || '')}" maxlength="20" placeholder="Series 01">
          </div>
          <div class="field">
            <label for="a-period">时间跨度</label>
            <input type="text" id="a-period" value="${esc(album?.period || '')}" maxlength="40" placeholder="2024 — 至今">
          </div>
        </div>

        <div class="field">
          <label for="a-desc">一句话描述（显示在首页系列卡上）</label>
          <textarea id="a-desc" maxlength="300">${esc(album?.description || '')}</textarea>
        </div>

        <div class="grid-2">
          <div class="field">
            <label for="a-note">短标签</label>
            <input type="text" id="a-note" value="${esc(album?.note || '')}" maxlength="40" placeholder="胶片为主">
          </div>
          <div class="field">
            <label>封面照片</label>
            ${coverPickerHtml('a-cover', album?.coverPhotoId, '自动（取相册内第一张）')}
          </div>
        </div>

        <label class="checkbox">
          <input type="checkbox" id="a-visible"${album?.isVisible !== false ? ' checked' : ''}>
          在前台显示这个分类
        </label>
      `,
      actions: [
        { text: '取消', onClick: closeModal },
        {
          text: isNew ? '创建' : '保存',
          kind: 'btn--primary',
          onClick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            const payload = {
              name: $('#a-name').value,
              slug: $('#a-slug').value,
              nameEn: $('#a-en').value,
              seriesNo: $('#a-series').value,
              period: $('#a-period').value,
              description: $('#a-desc').value,
              note: $('#a-note').value,
              coverPhotoId: $('#a-cover').value || null,
              isVisible: $('#a-visible').checked,
            };
            try {
              if (isNew) await api('/albums', { method: 'POST', body: payload });
              else await api(`/albums/${album.id}`, { method: 'PATCH', body: payload });
              toast('已保存', 'ok');
              closeModal();
              await refreshContext();
              renderAlbums();
            } catch (err) {
              toast(err.message, 'err');
              btn.disabled = false;
            }
          },
        },
      ],
    });

    bindCoverPicker($('#modal-body'));
  }

  /* ======================================================================
     08 手记
     ====================================================================== */

  async function renderPosts() {
    resetListeners();
    setActions('<button class="btn btn--primary" type="button" id="btn-post-new">写一篇</button>');

    const PAGE_SIZE = 30;
    const query = new URLSearchParams();
    if (state.filters.postStatus) query.set('status', state.filters.postStatus);
    query.set('limit', String(PAGE_SIZE));
    query.set('page', String(state.filters.postPage));
    const data = await api(`/posts?${query}`);
    state.posts = data;

    $('#content').innerHTML = `
      <div class="toolbar">
        <div class="chips">
          ${[
            ['', '全部'],
            ['published', `已发布 ${data.stats.published}`],
            ['draft', `草稿 ${data.stats.draft}`],
            ['archived', `已归档 ${data.stats.archived}`],
          ]
            .map(
              ([value, label]) =>
                `<button class="chip" type="button" data-status="${value}" aria-pressed="${
                  state.filters.postStatus === value
                }">${label}</button>`
            )
            .join('')}
        </div>
      </div>

      ${
        data.items.length
          ? `<div class="card card--flush">
               <table class="table">
                 <thead>
                   <tr><th>标题</th><th>分类</th><th>状态</th><th>发布时间</th><th></th></tr>
                 </thead>
                 <tbody>
                   ${data.items
                     .map(
                       (p) => `
                     <tr data-post-id="${p.id}">
                       <td>
                         <div style="font-weight:500">${esc(p.title)}</div>
                         <div class="field__hint">
                           ${p.isFeatured ? '<span class="badge badge--accent">头条</span> ' : ''}
                           ${esc(p.slug)}
                         </div>
                       </td>
                       <td>${esc(p.category || '—')}</td>
                       <td>${statusBadge(p.status)}</td>
                       <td class="audit__time">${fmtDate(p.publishedAt || p.createdAt)}</td>
                       <td class="is-actions">
                         <button class="btn btn--sm" type="button" data-act="edit">编辑</button>
                         <button class="btn btn--sm btn--danger" type="button" data-act="delete">删除</button>
                       </td>
                     </tr>`
                     )
                     .join('')}
                 </tbody>
               </table>
             </div>`
          : '<div class="empty"><strong>还没有手记</strong><p>点右上角「写一篇」开始。</p></div>'
      }

      ${pagerHtml(data.page, data.totalPages, data.total)}
    `;

    on($('#btn-post-new'), 'click', () => go('post-edit', { id: 'new' }));

    on($('#content'), 'click', async (e) => {
      const pageBtn = e.target.closest('[data-page]');
      if (pageBtn && !pageBtn.disabled) {
        state.filters.postPage = Number(pageBtn.dataset.page);
        return renderPosts();
      }

      const chip = e.target.closest('[data-status]');
      if (chip) {
        state.filters.postStatus = chip.dataset.status;
        state.filters.postPage = 1; // 切状态后回到第 1 页，否则可能落在空页上
        return renderPosts();
      }

      const row = e.target.closest('[data-post-id]');
      if (!row) return;
      const id = Number(row.dataset.postId);

      if (e.target.closest('[data-act="edit"]')) go('post-edit', { id });
      else if (e.target.closest('[data-act="delete"]')) {
        const post = data.items.find((p) => p.id === id);
        const ok = await confirmDialog({
          title: '删除手记',
          message: `确定删除「${post.title}」吗？手记会进入回收站（保留 30 天，可在回收站恢复或彻底删除），前台立即不可见。`,
          confirmText: '删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await api(`/posts/${id}`, { method: 'DELETE' });
          toast('已删除，可在回收站恢复', 'ok');
          // 删掉的若是当页最后一条，退到上一页，否则会停在空白页上
          if (data.items.length === 1 && state.filters.postPage > 1) state.filters.postPage -= 1;
          renderPosts();
        } catch (err) {
          toast(err.message, 'err');
        }
      }
    });
  }

  async function renderPostEditor(params) {
    resetListeners();
    const isNew = params.id === 'new';
    const post = isNew
      ? {
          slug: '', title: '', standfirst: '', bodyMd: '', category: '', readingTime: 0,
          coverPhotoId: null, status: 'draft', isFeatured: false, tags: [],
        }
      : (await api(`/posts/${params.id}`)).item;

    setActions(`
      ${isNew ? '' : `<a class="btn btn--ghost" href="/journal/${esc(post.slug)}" target="_blank" rel="noopener">预览 ↗</a>`}
      <button class="btn" type="button" id="p-cancel">返回</button>
      <button class="btn btn--primary" type="button" id="p-save">保存</button>
    `);

    $('#content').innerHTML = `
      <div class="grid-2" style="margin-bottom:16px">
        <div class="field">
          <label for="p-title">标题</label>
          <input type="text" id="p-title" value="${esc(post.title)}" maxlength="120" placeholder="等一场雨：雨夜街头的手持快门底线">
        </div>
        <div class="field">
          <label for="p-slug">slug</label>
          <input type="text" id="p-slug" value="${esc(post.slug)}" maxlength="80" placeholder="留空则自动生成">
          <p class="field__hint">访问地址 /journal/&lt;slug&gt;</p>
        </div>
      </div>

      <div class="field" style="margin-bottom:16px">
        <label for="p-standfirst">导语（列表与详情页都会显示）</label>
        <textarea id="p-standfirst" maxlength="400" style="min-height:70px">${esc(post.standfirst)}</textarea>
      </div>

      <div class="grid-4" style="margin-bottom:16px">
        <div class="field">
          <label for="p-category">分类</label>
          <input type="text" id="p-category" value="${esc(post.category)}" maxlength="24" list="cat-list" placeholder="技巧">
          <datalist id="cat-list">
            ${state.posts.categories.map((c) => `<option value="${esc(c.name)}">`).join('')}
          </datalist>
        </div>
        <div class="field">
          <label for="p-tags">标签（逗号分隔）</label>
          <input type="text" id="p-tags" value="${esc(post.tags.join(', '))}" maxlength="200">
        </div>
        <div class="field">
          <label>封面照片</label>
          ${coverPickerHtml('p-cover', post.coverPhotoId, '不设封面')}
        </div>
        <div class="field">
          <label for="p-status">状态</label>
          <select id="p-status">
            <option value="draft"${post.status === 'draft' ? ' selected' : ''}>草稿</option>
            <option value="published"${post.status === 'published' ? ' selected' : ''}>已发布</option>
            <option value="archived"${post.status === 'archived' ? ' selected' : ''}>已归档</option>
          </select>
        </div>
      </div>

      <label class="checkbox" style="margin-bottom:16px">
        <input type="checkbox" id="p-featured"${post.isFeatured ? ' checked' : ''}>
        作为列表页头条
      </label>

      <div class="editor">
        <div class="editor__pane">
          <p class="mono-label">Markdown 正文</p>
          <textarea class="editor__area" id="p-body" spellcheck="false">${esc(post.bodyMd)}</textarea>
        </div>
        <div class="editor__pane">
          <p class="mono-label">预览 <span id="p-count"></span></p>
          <div class="editor__preview" id="p-preview"></div>
        </div>
      </div>
    `;

    const body = $('#p-body');
    const preview = $('#p-preview');
    const count = $('#p-count');

    bindCoverPicker($('#content'));

    const refreshPreview = () => {
      preview.innerHTML = markdownPreview(body.value);
      const chars = body.value.replace(/\s/g, '').length;
      count.textContent = `· ${chars} 字 · 约 ${Math.max(1, Math.round(chars / 350))} 分钟`;
    };
    refreshPreview();

    let debounce;
    body.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(refreshPreview, 160);
    });

    // Tab 键插入两个空格而不是跳走 —— 写 Markdown 时几乎必然要用
    body.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      e.preventDefault();
      const { selectionStart: s, selectionEnd: en } = body;
      body.value = `${body.value.slice(0, s)}  ${body.value.slice(en)}`;
      body.selectionStart = body.selectionEnd = s + 2;
    });

    const save = async (btn) => {
      btn.disabled = true;
      const original = btn.textContent;
      btn.textContent = '保存中…';

      const payload = {
        title: $('#p-title').value,
        slug: $('#p-slug').value.trim(),
        standfirst: $('#p-standfirst').value,
        category: $('#p-category').value,
        tags: $('#p-tags').value,
        coverPhotoId: $('#p-cover').value || null,
        status: $('#p-status').value,
        isFeatured: $('#p-featured').checked,
        bodyMd: body.value,
      };

      try {
        if (isNew) {
          const r = await api('/posts', { method: 'POST', body: payload });
          toast('已创建', 'ok');
          go('post-edit', { id: r.item.id });
          return;
        }
        await api(`/posts/${post.id}`, { method: 'PATCH', body: payload });
        toast('已保存', 'ok');
        btn.disabled = false;
        btn.textContent = original;
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false;
        btn.textContent = original;
      }
    };

    on($('#p-save'), 'click', (e) => save(e.currentTarget));
    on($('#p-cancel'), 'click', () => go('posts'));

    // Ctrl/Cmd + S 保存。绑在可作废信号上，离开编辑器后自动移除，
    // 否则编辑多篇文章后 document 上会叠多个监听，按一次保存触发多次
    on(document, 'keydown', function onKey(e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        const btn = $('#p-save');
        if (btn) save(btn);
      }
    });
  }

  /**
   * 后台的 Markdown 预览。
   * 与服务端 views-helpers 里的实现保持同样的语法子集 ——
   * 预览和最终渲染不一致是编辑器最招人烦的问题。
   */
  // 与服务端 views-helpers.safeHref 同一套协议白名单 ——
  // 预览里能点的链接，发布后也必须能点（反过来也一样）
  function safeHref(url) {
    const v = String(url).trim().toLowerCase();
    if (/^https?:/.test(v) || v.startsWith('mailto:')) return true;
    if (v.startsWith('#')) return true;
    if (v.startsWith('/') && !v.startsWith('//')) return true;
    return false;
  }

  // 与服务端 safeImageSrc 保持一致：预览里能显示的图片，发布后也必须能显示。
  function safeImageSrc(url) {
    const v = String(url).trim().toLowerCase();
    if (v.startsWith('//') || v.includes('\\')) return false;
    if (v.startsWith('https:')) return true;
    if (/^[a-z][a-z\d+.-]*:/.test(v)) return false;
    return true;
  }

  function markdownPreview(source) {
    if (!source) return '<p style="color:var(--a-muted)">左侧输入正文，这里实时预览。</p>';

    const inline = (t) =>
      esc(t)
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
        .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) =>
          safeImageSrc(url) ? `<img src="${url}" alt="${alt}">` : alt
        )
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, url) =>
          safeHref(url) ? `<a href="${url}" rel="noopener">${text}</a>` : text
        );

    const lines = source.replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i += 1; continue; }

      if (/^\s*(---|\*\*\*)\s*$/.test(line)) { out.push('<hr>'); i += 1; continue; }

      const h = line.match(/^(#{2,4})\s+(.*)$/);
      if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i += 1; continue; }

      if (/^\s*>\s?/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          buf.push(lines[i].replace(/^\s*>\s?/, '')); i += 1;
        }
        const last = buf[buf.length - 1];
        const cite = last && last.match(/^\s*——\s*(.+)$/);
        out.push(
          `<blockquote>${(cite ? buf.slice(0, -1) : buf).map(inline).join('<br>')}` +
            (cite ? `<cite>—— ${esc(cite[1])}</cite>` : '') + '</blockquote>'
        );
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(`<li>${inline(lines[i].replace(/^\s*[-*+]\s+/, ''))}</li>`); i += 1;
        }
        out.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      if (/^\s*\d+[.)]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          items.push(`<li>${inline(lines[i].replace(/^\s*\d+[.)]\s+/, ''))}</li>`); i += 1;
        }
        out.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      const solo = line.trim().match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
      if (solo) {
        const src = safeImageSrc(solo[2]) ? esc(solo[2]) : '';
        out.push(src ? `<img src="${src}" alt="${esc(solo[1])}">` : `<p>${esc(solo[1])}</p>`);
        i += 1;
        continue;
      }

      const para = [];
      while (
        i < lines.length && lines[i].trim() &&
        !/^\s*(#{2,4}\s|>|[-*+]\s|\d+[.)]\s|---|\*\*\*)/.test(lines[i])
      ) { para.push(lines[i]); i += 1; }
      if (para.length) out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    }

    return out.join('\n');
  }

  /* ======================================================================
     09 站点设置
     ====================================================================== */

  async function renderSettings() {
    resetListeners();
    setActions('');
    const [{ settings }, gear, milestones] = await Promise.all([
      api('/site/settings'),
      api('/site/gear'),
      api('/site/milestones'),
    ]);
    state.gear = gear.items;
    state.milestones = milestones.items;

    // 器材/履历行的拖拽手柄：未保存的新行（id=new）还没有后端 id，手柄置灰，保存后才可排序
    const grip = (disabled = false) => `
      <span class="row-item__handle${disabled ? ' is-disabled' : ''}"
            title="${disabled ? '保存后才能拖动排序' : '按住拖动调整顺序'}"
            aria-label="${disabled ? '保存后才能拖动排序' : '拖动调整顺序'}"${disabled ? ' aria-disabled="true"' : ''}>
        <svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true">
          <circle cx="3.5" cy="2.5" r="1.3"/><circle cx="8.5" cy="2.5" r="1.3"/>
          <circle cx="3.5" cy="8" r="1.3"/><circle cx="8.5" cy="8" r="1.3"/>
          <circle cx="3.5" cy="13.5" r="1.3"/><circle cx="8.5" cy="13.5" r="1.3"/>
        </svg>
      </span>`;

    const groups = [
      {
        title: '署名与站点',
        fields: [
          ['photographer', '摄影师名', 'text'],
          ['photographer_latin', '拉丁字标', 'text'],
          ['site_name', '站点名', 'text'],
          ['tagline', '一句话签名', 'text'],
          ['city', '城市', 'text'],
          ['location_label', '页眉位置标注', 'text'],
          ['email', '联系邮箱', 'email'],
          ['icp_record', 'ICP 备案号（留空则不显示）', 'text'],
          ['footer_note', '页脚说明（未填备案号时显示）', 'text'],
          ['about_intro', '首页首屏自述（留空用默认文案）', 'textarea', 2000],
        ],
      },
      {
        title: 'SEO',
        fields: [
          ['site_title', '首页标题', 'text'],
          ['site_description', '首页描述', 'textarea', 300],
        ],
      },
    ];

    $('#content').innerHTML = `
      ${groups
        .map(
          (g) => `
        <div class="card" style="margin-bottom:20px">
          <p class="mono-label" style="margin-bottom:16px">${g.title}</p>
          <div class="grid-2">
            ${g.fields
              .map(
                ([key, label, type, max]) => `
              <div class="field"${type === 'textarea' ? ' style="grid-column:1/-1"' : ''}>
                <label for="set-${key}">${label}</label>
                ${
                  type === 'textarea'
                    ? `<textarea id="set-${key}" data-setting="${key}" maxlength="${max || 500}"${key === 'about_intro' ? ' style="min-height:120px"' : ''}>${esc(settings[key] || '')}</textarea>`
                    : `<input type="${type}" id="set-${key}" data-setting="${key}" value="${esc(settings[key] || '')}">`
                }
              </div>`
              )
              .join('')}
          </div>
        </div>`
        )
        .join('')}

      <div class="card" style="margin-bottom:20px">
        <p class="mono-label" style="margin-bottom:16px">社交链接</p>
        <div class="rows" id="social-rows">
          ${settings.social
            .map(
              (s, i) => `
            <div class="row-item" data-social-row="${i}">
              <div class="row-item__fields">
                <input type="text" value="${esc(s.label)}" data-social="label" maxlength="24" placeholder="平台名">
                <input type="text" value="${esc(s.href)}" data-social="href" maxlength="300" placeholder="链接，留 # 则只展示不跳转">
              </div>
              <div class="row-item__actions">
                <button class="btn btn--sm btn--danger" type="button" data-act="del-social">删除</button>
              </div>
            </div>`
            )
            .join('')}
        </div>
        <button class="btn btn--sm" type="button" id="add-social" style="margin-top:12px">添加一条</button>
      </div>

      <div class="card" style="margin-bottom:20px">
        <p class="mono-label" style="margin-bottom:16px">关于页正文（Markdown）</p>
        <div class="editor">
          <div class="editor__pane">
            <p class="mono-label">Markdown</p>
            <textarea class="editor__area" data-setting="about_body" id="set-about_body" spellcheck="false">${esc(settings.about_body || '')}</textarea>
          </div>
          <div class="editor__pane">
            <p class="mono-label">预览</p>
            <div class="editor__preview" id="about-preview"></div>
          </div>
        </div>
      </div>

      <div class="card" style="margin-bottom:20px">
        <p class="mono-label" style="margin-bottom:16px">器材清单</p>
        <div class="rows" id="gear-rows">
          ${state.gear
            .map(
              (g) => `
            <div class="row-item row-item--sortable" data-gear-id="${g.id}">
              ${grip()}
              <div class="row-item__fields">
                <input type="text" value="${esc(g.role)}" data-gear="role" maxlength="40" placeholder="角色">
                <input type="text" value="${esc(g.detail)}" data-gear="detail" maxlength="200" placeholder="具体型号">
              </div>
              <div class="row-item__actions">
                <button class="btn btn--sm btn--danger" type="button" data-act="del-gear">删除</button>
              </div>
            </div>`
            )
            .join('')}
        </div>
        <button class="btn btn--sm" type="button" id="add-gear" style="margin-top:12px">添加一行</button>
      </div>

      <div class="card" style="margin-bottom:20px">
        <p class="mono-label" style="margin-bottom:16px">履历时间线</p>
        <div class="rows" id="ms-rows">
          ${state.milestones
            .map(
              (m) => `
            <div class="row-item row-item--sortable" data-ms-id="${m.id}">
              ${grip()}
              <div class="row-item__fields">
                <input type="text" value="${esc(m.year)}" data-ms="year" maxlength="12" placeholder="年份">
                <input type="text" value="${esc(m.title)}" data-ms="title" maxlength="120" placeholder="事件">
              </div>
              <div class="row-item__actions">
                <button class="btn btn--sm btn--danger" type="button" data-act="del-ms">删除</button>
              </div>
            </div>`
            )
            .join('')}
        </div>
        <button class="btn btn--sm" type="button" id="add-ms" style="margin-top:12px">添加一行</button>
      </div>

      <div class="card" style="margin-bottom:20px">
        <p class="mono-label" style="margin-bottom:16px">维护</p>
        <p class="field__hint" style="margin-bottom:12px">
          LQIP 是「显影」动效的起始帧，正常增删照片时会自动重建。
          只有在直接改过数据库、或从备份恢复过图片时才需要手动重建。
        </p>
        <button class="btn" type="button" id="btn-rebuild">重建 LQIP 样式表</button>
      </div>

      <div style="display:flex;gap:10px;padding-bottom:40px">
        <button class="btn btn--primary" type="button" id="save-settings">保存全部设置</button>
      </div>
    `;

    /* ── 交互 ── */

    // 关于页正文的实时预览，与手记编辑器共用 markdownPreview
    const aboutBody = $('#set-about_body');
    const aboutPreview = $('#about-preview');
    const refreshAboutPreview = () => {
      aboutPreview.innerHTML = markdownPreview(aboutBody.value);
    };
    refreshAboutPreview();
    let aboutTimer;
    on(aboutBody, 'input', () => {
      clearTimeout(aboutTimer);
      aboutTimer = setTimeout(refreshAboutPreview, 160);
    });

    const socialRows = $('#social-rows');
    on($('#add-social'), 'click', () => {
      const i = socialRows.children.length;
      const div = document.createElement('div');
      div.className = 'row-item';
      div.dataset.socialRow = String(i);
      div.innerHTML = `
        <div class="row-item__fields">
          <input type="text" data-social="label" maxlength="24" placeholder="平台名">
          <input type="text" data-social="href" maxlength="300" placeholder="链接">
        </div>
        <div class="row-item__actions">
          <button class="btn btn--sm btn--danger" type="button" data-act="del-social">删除</button>
        </div>`;
      socialRows.appendChild(div);
    });

    const gearRows = $('#gear-rows');
    on($('#add-gear'), 'click', () => {
      const div = document.createElement('div');
      div.className = 'row-item row-item--sortable';
      div.dataset.gearId = 'new';
      div.innerHTML = `
        ${grip(true)}
        <div class="row-item__fields">
          <input type="text" data-gear="role" maxlength="40" placeholder="角色">
          <input type="text" data-gear="detail" maxlength="200" placeholder="具体型号">
        </div>
        <div class="row-item__actions">
          <button class="btn btn--sm btn--danger" type="button" data-act="del-gear">删除</button>
        </div>`;
      gearRows.appendChild(div);
    });

    const msRows = $('#ms-rows');
    on($('#add-ms'), 'click', () => {
      const div = document.createElement('div');
      div.className = 'row-item row-item--sortable';
      div.dataset.msId = 'new';
      div.innerHTML = `
        ${grip(true)}
        <div class="row-item__fields">
          <input type="text" data-ms="year" maxlength="12" placeholder="年份">
          <input type="text" data-ms="title" maxlength="120" placeholder="事件">
        </div>
        <div class="row-item__actions">
          <button class="btn btn--sm btn--danger" type="button" data-act="del-ms">删除</button>
        </div>`;
      msRows.appendChild(div);
    });

    bindRowSorting($('#gear-rows'), 'gearId', '/site/gear/reorder', state.gear);
    bindRowSorting($('#ms-rows'), 'msId', '/site/milestones/reorder', state.milestones);

    on($('#content'), 'click', async (e) => {
      const del = e.target.closest('[data-act^="del-"]');
      if (!del) return;
      const row = del.closest('.row-item');

      if (del.dataset.act === 'del-social') {
        row.remove();
        return;
      }
      if (row.dataset.gearId === 'new' || row.dataset.msId === 'new') {
        row.remove();
        return;
      }

      const ok = await confirmDialog({
        title: '删除这一行',
        message: '删除后保存设置即生效，无法撤销。',
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;

      try {
        if (del.dataset.act === 'del-gear') await api(`/site/gear/${row.dataset.gearId}`, { method: 'DELETE' });
        else await api(`/site/milestones/${row.dataset.msId}`, { method: 'DELETE' });
        row.remove();
        toast('已删除', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });

    on($('#btn-rebuild'), 'click', async (e) => {
      e.currentTarget.disabled = true;
      try {
        const r = await api('/site/rebuild', { method: 'POST' });
        toast(`已重建 ${r.lqip.count} 条占位规则，清理暂存文件 ${r.sweptTmp} 个`, 'ok');
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        e.currentTarget.disabled = false;
      }
    });

    on($('#save-settings'), 'click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '保存中…';

      try {
        // 1. 逐字段设置
        const patch = {};
        $$('[data-setting]').forEach((el) => {
          patch[el.dataset.setting] = el.value;
        });
        await api('/site/settings', { method: 'PATCH', body: patch });

        // 2. 社交链接整体替换
        const social = $$('[data-social-row]')
          .map((row) => ({
            label: row.querySelector('[data-social="label"]').value.trim(),
            href: row.querySelector('[data-social="href"]').value.trim() || '#',
          }))
          .filter((s) => s.label);
        await api('/site/settings', { method: 'PATCH', body: { social } });

        // 3. 器材：先删后建（行数少，逻辑最简单可靠）
        for (const row of $$('[data-gear-id]')) {
          const role = row.querySelector('[data-gear="role"]').value.trim();
          const detail = row.querySelector('[data-gear="detail"]').value.trim();
          if (!role || !detail) continue;
          if (row.dataset.gearId === 'new') {
            await api('/site/gear', { method: 'POST', body: { role, detail } });
          } else {
            await api(`/site/gear/${row.dataset.gearId}`, { method: 'PATCH', body: { role, detail } });
          }
        }

        // 4. 履历
        for (const row of $$('[data-ms-id]')) {
          const year = row.querySelector('[data-ms="year"]').value.trim();
          const title = row.querySelector('[data-ms="title"]').value.trim();
          if (!year || !title) continue;
          if (row.dataset.msId === 'new') {
            await api('/site/milestones', { method: 'POST', body: { year, title } });
          } else {
            await api(`/site/milestones/${row.dataset.msId}`, { method: 'PATCH', body: { year, title } });
          }
        }

        toast('设置已保存', 'ok');
        await refreshContext();
        renderSettings();
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false;
        btn.textContent = '保存全部设置';
      }
    });
  }

  /* ======================================================================
     10 登录设备
     ====================================================================== */

  async function renderSessions() {
    resetListeners();
    setActions('');
    const data = await api('/sessions');
    state.sessions = data.items;

    const uaShort = (ua) => {
      if (!ua) return '未知设备';
      const bits = [];
      if (/iPhone|iPad|Android/.test(ua)) bits.push(/iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : 'Android');
      else if (/Windows/.test(ua)) bits.push('Windows');
      else if (/Mac OS X|Macintosh/.test(ua)) bits.push('macOS');
      else if (/Linux/.test(ua)) bits.push('Linux');
      const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '浏览器';
      return `${bits[0] || '未知系统'} · ${browser}`;
    };

    $('#content').innerHTML = `
      <p class="field__hint" style="margin-bottom:16px">
        当前账号的全部登录设备。踢掉某台设备后，它会被立即登出。改口令时其它设备也会被自动注销。
      </p>
      <div class="card card--flush">
        <table class="table">
          <thead><tr><th>设备</th><th>IP</th><th>最近访问</th><th>到期</th><th></th></tr></thead>
          <tbody>
            ${data.items
              .map(
                (it) => `
              <tr data-session-id="${esc(it.id)}">
                <td>
                  <div style="font-weight:500">${esc(uaShort(it.userAgent))}</div>
                  ${it.id === data.current ? '<span class="badge badge--accent">当前设备</span>' : '<div class="field__hint">登录于 ' + esc(fmtDate(it.createdAt)) + '</div>'}
                </td>
                <td>${esc(it.ip || '—')}</td>
                <td class="audit__time">${fmtDate(it.lastSeenAt)}</td>
                <td class="audit__time">${fmtDate(it.expiresAt)}</td>
                <td class="is-actions">
                  ${it.id === data.current ? '' : '<button class="btn btn--sm btn--danger" type="button" data-act="kill">踢下线</button>'}
                </td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    on($('#content'), 'click', async (e) => {
      const btn = e.target.closest('[data-act="kill"]');
      if (!btn) return;
      const row = btn.closest('[data-session-id]');
      const id = row.dataset.sessionId;
      const ok = await confirmDialog({
        title: '踢掉这台设备',
        message: '该设备上的登录会话会立即失效，需要重新登录。',
        confirmText: '踢下线',
        danger: true,
      });
      if (!ok) return;
      try {
        await api(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('已下线', 'ok');
        renderSessions();
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  }

  /* ======================================================================
     11 操作记录
     ====================================================================== */

  async function renderAudit() {
    resetListeners();
    setActions('');

    if (state.auditFilter === undefined) state.auditFilter = '';
    // 审计可能积累上万条，一次全拉既慢又让页面卡死；每页 50 条 + 翻页
    const PAGE_SIZE = 50;
    const qs = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String((state.filters.auditPage - 1) * PAGE_SIZE),
    });
    if (state.auditFilter) qs.set('targetType', state.auditFilter);
    const data = await api(`/site/audit?${qs}`);
    state.audit = data;

    const types = [
      ['', '全部'],
      ['photo', '照片'],
      ['album', '相册'],
      ['post', '手记'],
      ['setting', '设置'],
      ['gear', '器材'],
      ['milestone', '履历'],
      ['admin_user', '登录'],
      ['session', '会话'],
    ];

    $('#content').innerHTML = `
      <div class="chips" style="margin-bottom:16px">
        ${types
          .map(
            ([v, label]) =>
              `<button class="chip" type="button" data-audit-type="${v}" aria-pressed="${
                state.auditFilter === v
              }">${label}</button>`
          )
          .join('')}
      </div>
      <p class="field__hint" style="margin-bottom:16px">
        记录 ${data.total} 条。登录失败、内容增删改、上传与换图都会留痕，用于误操作回溯与异常排查。
      </p>
      <div class="card card--flush" style="padding:0 20px">
        <div class="audit">${data.items.map(auditRow).join('') || '<p class="field__hint" style="padding:20px">没有匹配的记录</p>'}</div>
      </div>
      ${pagerHtml(state.filters.auditPage, Math.max(1, Math.ceil(data.total / PAGE_SIZE)), data.total)}
    `;

    on($('#content'), 'click', (e) => {
      const pageBtn = e.target.closest('[data-page]');
      if (pageBtn && !pageBtn.disabled) {
        state.filters.auditPage = Number(pageBtn.dataset.page);
        return renderAudit();
      }
      const chip = e.target.closest('[data-audit-type]');
      if (!chip) return;
      state.auditFilter = chip.dataset.auditType;
      state.filters.auditPage = 1; // 换筛选后回到第 1 页
      renderAudit();
    });
  }

  /* ======================================================================
     11b 回收站
     ----------------------------------------------------------------------
     软删除的内容在这里等待「恢复」或「彻底删除」。到期（默认 30 天）由
     服务端定时任务自动彻底删除，所以列表里要让人一眼看到还剩几天。
     ====================================================================== */

  /** 剩余可恢复天数（0 = 今天到期，可能被下一次定时任务清掉） */
  function trashDaysLeft(deletedAt, retentionDays) {
    const elapsed = (Date.now() - new Date(deletedAt).getTime()) / 86400e3;
    return Math.max(0, Math.ceil(retentionDays - elapsed));
  }

  async function renderTrash() {
    resetListeners();
    if (!state.trashTab) state.trashTab = 'photos';
    const tab = state.trashTab;

    const data = await api(tab === 'photos' ? '/photos/trash' : '/posts/trash');
    const { items, total, retentionDays } = data;

    setActions(
      items.length
        ? `<button class="btn btn--danger" type="button" id="trash-empty">清空${tab === 'photos' ? '照片' : '手记'}回收站</button>`
        : ''
    );

    $('#content').innerHTML = `
      <div class="chips" style="margin-bottom:16px">
        <button class="chip" type="button" data-trash-tab="photos" aria-pressed="${tab === 'photos'}">照片</button>
        <button class="chip" type="button" data-trash-tab="posts" aria-pressed="${tab === 'posts'}">手记</button>
      </div>
      <p class="field__hint" style="margin-bottom:16px">
        删除的内容在这里保留 ${retentionDays} 天，到期自动彻底删除。
        恢复内容不会带回它原先的封面位与首页推荐位，需要重新指定。
      </p>
      ${
        items.length === 0
          ? `<div class="card"><p class="field__hint" style="text-align:center;padding:32px 0">回收站是空的</p></div>`
          : tab === 'photos'
            ? `<div class="trash-grid">
                ${items
                  .map(
                    (p) => `
                  <div class="trash-card" data-id="${p.id}">
                    <img class="trash-card__img" src="/assets/images/${esc(p.fileBase)}-sm.jpg" alt="${esc(p.altText || p.title)}" loading="lazy">
                    <div class="trash-card__body">
                      <p class="trash-card__title">${esc(p.title)}</p>
                      <p class="field__hint">${esc(p.slug)} · 删于 ${fmtDate(p.deletedAt)}</p>
                      <p class="field__hint">剩余 ${trashDaysLeft(p.deletedAt, retentionDays)} 天</p>
                    </div>
                    <div class="trash-card__ops">
                      <button class="btn btn--sm" type="button" data-act="restore">恢复</button>
                      <button class="btn btn--sm btn--danger" type="button" data-act="purge">彻底删除</button>
                    </div>
                  </div>`
                  )
                  .join('')}
              </div>`
            : `<div class="card card--flush">
                <table class="table">
                  <thead><tr><th>标题</th><th>状态</th><th>删除时间</th><th>剩余</th><th></th></tr></thead>
                  <tbody>
                    ${items
                      .map(
                        (p) => `
                      <tr data-id="${p.id}">
                        <td>
                          <div style="font-weight:500">${esc(p.title)}</div>
                          <div class="field__hint">${esc(p.slug)}</div>
                        </td>
                        <td>${statusBadge(p.status)}</td>
                        <td>${fmtDate(p.deletedAt)}</td>
                        <td>${trashDaysLeft(p.deletedAt, retentionDays)} 天</td>
                        <td class="is-actions">
                          <button class="btn btn--sm" type="button" data-act="restore">恢复</button>
                          <button class="btn btn--sm btn--danger" type="button" data-act="purge">彻底删除</button>
                        </td>
                      </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>`
      }
      ${total > items.length ? `<p class="field__hint" style="margin-top:12px">仅显示前 ${items.length} 条，共 ${total} 条。彻底删除或恢复前面的条目后可看到更多。</p>` : ''}
    `;

    on($('#content'), 'click', async (e) => {
      const tabBtn = e.target.closest('[data-trash-tab]');
      if (tabBtn) {
        state.trashTab = tabBtn.dataset.trashTab;
        renderTrash();
        return;
      }

      const row = e.target.closest('[data-id]');
      if (!row) return;
      const id = Number(row.dataset.id);
      const item = items.find((x) => x.id === id);
      const base = tab === 'photos' ? '/photos' : '/posts';

      if (e.target.closest('[data-act="restore"]')) {
        try {
          await api(`${base}/${id}/restore`, { method: 'POST' });
          toast(`已恢复「${item?.title || id}」`, 'ok');
          await refreshContext();
          renderTrash();
        } catch (err) {
          toast(err.message, 'err');
        }
      } else if (e.target.closest('[data-act="purge"]')) {
        const ok = await confirmDialog({
          title: '彻底删除',
          message:
            tab === 'photos'
              ? `确定彻底删除「${item?.title || id}」吗？数据库记录与磁盘上的全部派生文件会一并删除，无法撤销。`
              : `确定彻底删除「${item?.title || id}」吗？正文与标签关联会一并删除，无法撤销。`,
          confirmText: '彻底删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await api(`${base}/${id}?hard=1`, { method: 'DELETE' });
          toast('已彻底删除', 'ok');
          await refreshContext();
          renderTrash();
        } catch (err) {
          toast(err.message, 'err');
        }
      }
    });

    const emptyBtn = $('#trash-empty');
    if (emptyBtn) {
      on(emptyBtn, 'click', async () => {
        const ok = await confirmDialog({
          title: '清空回收站',
          message: `将彻底删除这 ${items.length} 条${tab === 'photos' ? '照片（含磁盘文件）' : '手记'}，无法撤销。确定继续吗？`,
          confirmText: '全部彻底删除',
          danger: true,
        });
        if (!ok) return;
        const base = tab === 'photos' ? '/photos' : '/posts';
        let done = 0;
        for (const item of items) {
          try {
            await api(`${base}/${item.id}?hard=1`, { method: 'DELETE' });
            done += 1;
          } catch (err) {
            toast(`「${item.title}」删除失败：${err.message}`, 'err');
          }
        }
        toast(`已彻底删除 ${done} 条`, 'ok');
        await refreshContext();
        renderTrash();
      });
    }
  }

  /* ======================================================================
     12 改密
     ====================================================================== */

  function changePasswordDialog() {
    openModal({
      title: '修改口令',
      body: `
        <div class="field">
          <label for="pw-current">当前口令</label>
          <input type="password" id="pw-current" autocomplete="current-password">
        </div>
        <div class="field">
          <label for="pw-next">新口令（至少 8 位）</label>
          <input type="password" id="pw-next" autocomplete="new-password" minlength="8">
        </div>
        <div class="field">
          <label for="pw-confirm">再输一次</label>
          <input type="password" id="pw-confirm" autocomplete="new-password" minlength="8">
        </div>
        <p class="field__hint">修改成功后，其它设备上的登录会被立即注销，当前设备保持登录。</p>
      `,
      actions: [
        { text: '取消', onClick: closeModal },
        {
          text: '确认修改',
          kind: 'btn--primary',
          onClick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try {
              const r = await api('/password', {
                method: 'POST',
                body: {
                  current: $('#pw-current').value,
                  next: $('#pw-next').value,
                  confirm: $('#pw-confirm').value,
                },
              });
              toast(r.message || '口令已更新', 'ok');
              closeModal();
            } catch (err) {
              toast(err.message, 'err');
              btn.disabled = false;
            }
          },
        },
      ],
    });
  }

  /* ======================================================================
     启动
     ====================================================================== */

  boot();
})();
