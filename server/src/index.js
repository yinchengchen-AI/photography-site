/**
 * 服务入口
 * ---------------------------------------------------------------------------
 * 装配顺序很重要，从上到下依次是：
 *   基础中间件（body 解析 / CSP nonce / 斜杠折叠）→ 安全响应头 → 静态资源
 *   → 会话 → 站点上下文 → 后台 API → 后台页面入口 → 前台 SSR → 404 → 错误处理
 *
 * 部署形态：Nginx 在前面（TLS、静态文件、页面缓存），Node 只处理动态请求。
 * 见 docs/后端技术方案与数据存储设计.md
 */
import express from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import { getDb, ensureDirs } from './db/index.js';
import { migrate } from './db/migrate.js';
import { attachAdmin } from './middleware/auth.js';
import { notFoundHandler, errorHandler } from './middleware/errors.js';
import { authRouter } from './routes/auth.js';
import { photosRouter } from './routes/admin/photos.js';
import { albumsRouter } from './routes/admin/albums.js';
import { postsRouter } from './routes/admin/posts.js';
import { siteRouter } from './routes/admin/site.js';
import { pagesRouter } from './routes/pages.js';
import { getSettings } from './models/settings.js';
import { listAlbumsWithCounts } from './models/albums.js';
import { purgeExpiredSessions } from './lib/session.js';
import { sweepTmp } from './services/storage.js';
import { purgeExpiredTrash } from './services/trash.js';
import { helpers } from './views-helpers.js';

/* ── 启动前置 ─────────────────────────────────────────────────────────── */

ensureDirs();
getDb();
migrate({ silent: config.env === 'production' });

export const app = express();

// 部署在 Nginx 后面时，req.protocol / req.ip 要靠它才对
app.set('trust proxy', config.trustProxy ? 1 : false);
app.set('view engine', 'ejs');
app.set('views', path.join(config.serverRoot, 'views'));
app.set('x-powered-by', false); // 不暴露技术栈，少一个被针对性扫描的理由

/* ── 基础中间件 ───────────────────────────────────────────────────────── */

// 图片上传是 multipart，不经过 body parser；这里只处理 JSON 与表单
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false, limit: '2mb' }));

/** 每个请求一个 CSP nonce，用于放行页面里那一个内联脚本 */
app.use((req, res, next) => {
  res.locals.cspNonce = crypto.randomBytes(16).toString('base64');
  next();
});

/**
 * 折叠重复斜杠（//gallery → /gallery）。
 * Nginx 的 merge_slashes 默认是开的，生产环境本来遇不到；
 * 但直接用 node 起服务、或前面挂了别的代理时，畸形路径会变成 404，
 * 而且搜索引擎偶尔会把 // 形式的链接当成另一个页面收录。
 */
app.use((req, res, next) => {
  if (!req.url.includes('//')) return next();
  const [pathPart, query] = req.url.split('?');
  const collapsed = pathPart.replace(/\/{2,}/g, '/');
  res.redirect(301, query ? `${collapsed}?${query}` : collapsed);
});

/* ── 安全响应头 ───────────────────────────────────────────────────────── */

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
  if (config.env === 'production') {
    res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  // 前台页面：脚本只允许自己和带 nonce 的那一个内联块；
  // 样式允许 inline，因为版式里大量使用 style="--ar: …" 这类内联变量
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${res.locals.cspNonce}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    "form-action 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
  ];
  res.set('Content-Security-Policy', directives.join('; '));
  next();
});

/* ── 静态资源 ─────────────────────────────────────────────────────────────
   开发环境由 Node 直接发；生产环境这些路径会被 Nginx 拦截，根本到不了这里。 */

const staticOpts = { maxAge: config.env === 'production' ? '7d' : 0, index: false };
app.use('/styles', express.static(path.join(config.siteRoot, 'styles'), staticOpts));
app.use('/scripts', express.static(path.join(config.siteRoot, 'scripts'), staticOpts));
app.use(
  '/assets',
  express.static(path.join(config.siteRoot, 'assets'), {
    ...staticOpts,
    maxAge: config.env === 'production' ? '30d' : 0,
    setHeaders: (res) => res.set('Cache-Control', 'public, max-age=2592000'),
  })
);

// 管理后台前端（纯静态单页 + 原生 JS）
app.use(
  '/admin',
  express.static(path.join(config.serverRoot, 'public', 'admin'), {
    index: false,
    // 关掉目录重定向：否则请求 /admin 会被 301 到 /admin/，
    // 而下面的路由只匹配 /admin，最后变成 404
    redirect: false,
    maxAge: 0,
  })
);

/* ── 会话 ─────────────────────────────────────────────────────────────── */
app.use(attachAdmin);

/* ── 站点上下文（模板全局变量）────────────────────────────────────────── */

app.use((req, res, next) => {
  const settings = getSettings();
  req.site = { settings };

  res.locals.s = settings;
  res.locals.albums = listAlbumsWithCounts();
  res.locals.h = helpers;
  res.locals.year = new Date().getFullYear();
  res.locals.helpers = helpers;
  // 各页面自行覆盖的默认值，避免模板里到处判空
  res.locals.title = settings.site_title;
  res.locals.description = settings.site_description;
  res.locals.canonical = null;
  res.locals.ogType = 'website';
  res.locals.ogImage = null;
  res.locals.preloadImage = null;
  res.locals.current = null;
  next();
});

/* ── 后台 API ─────────────────────────────────────────────────────────── */

app.use('/api/admin', authRouter);
app.use('/api/admin/photos', photosRouter);
app.use('/api/admin/albums', albumsRouter);
app.use('/api/admin/posts', postsRouter);
app.use('/api/admin/site', siteRouter);

/** 健康检查：给 Nginx / 监控用，不查库也不读盘，只表示进程活着 */
app.get('/api/health', (_req, res) => res.json({ ok: true, ts: Date.now() }));

/* ── 后台页面入口 ─────────────────────────────────────────────────────── */

const adminShell = (_req, res) =>
  res.sendFile(path.join(config.serverRoot, 'public', 'admin', 'index.html'));

app.get(['/admin', '/admin/', '/admin/login'], adminShell);

/* ── 前台页面 ─────────────────────────────────────────────────────────── */
app.use(pagesRouter);

/* ── 兜底 ─────────────────────────────────────────────────────────────── */
app.use(notFoundHandler);
app.use(errorHandler);

/* ── 启动 ─────────────────────────────────────────────────────────────── */

const server = app.listen(config.port, config.host, () => {
  const adminMode = getDb().prepare('SELECT COUNT(*) AS n FROM admin_user').get().n;
  console.log(`\n  摄影站后端已启动`);
  console.log(`  前台   http://${config.host}:${config.port}/`);
  console.log(`  后台   http://${config.host}:${config.port}/admin`);
  console.log(`  环境   ${config.env}   数据库 ${config.dbFile}`);
  if (adminMode === 0) {
    console.log(`\n  ⚠ 还没有管理员账号，请先打开 /admin 完成初始化，或执行 npm run create-admin`);
  }
  console.log('');
});

/* ── 定时维护 ─────────────────────────────────────────────────────────── */

// 过期会话与残留临时文件：不清理的话，前者让会话表无限增长，
// 后者会在上传中断时慢慢吃掉磁盘
const maintenance = setInterval(
  () => {
    try {
      const sessions = purgeExpiredSessions();
      const tmp = sweepTmp();
      // 回收站到期清理（TRASH_RETENTION_DAYS，默认 30 天）
      const trash = purgeExpiredTrash();
      if (sessions || tmp || trash.photos || trash.posts) {
        console.log(
          `[maintenance] 清理过期会话 ${sessions} 条、临时文件 ${tmp} 个、回收站条目 照片 ${trash.photos} / 手记 ${trash.posts}`
        );
      }
    } catch (err) {
      console.error('[maintenance] 失败：', err.message);
    }
  },
  30 * 60 * 1000
);
maintenance.unref?.();

/* ── 优雅退出 ─────────────────────────────────────────────────────────── */

function shutdown(signal) {
  console.log(`\n收到 ${signal}，正在关闭…`);
  server.close(() => {
    clearInterval(maintenance);
    process.exit(0);
  });
  // 兜底：10 秒内没关干净就强退，避免 systemd 一直等
  setTimeout(() => process.exit(0), 10000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

export default app;

// 只在直接运行时才提示未捕获异常（被 import 时不该挂监听）
if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  process.on('unhandledRejection', (reason) => {
    console.error('[unhandledRejection]', reason);
  });
}
