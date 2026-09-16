/**
 * 统一错误处理
 * ---------------------------------------------------------------------------
 * 两条原则：
 *   1. 客户端只看到「能做什么」的提示，看不到堆栈、SQL、文件路径
 *   2. 服务端日志必须拿到完整现场 —— 否则线上排障只能靠猜
 *
 * Express 5 会自动把 async 路由里 reject 的 Promise 转到 next(err)，
 * 所以路由里不需要到处写 try/catch。
 */
import { config } from '../config.js';
import { ApiError } from '../lib/validate.js';
import { isApiRequest } from './auth.js';

/**
 * 错误页兜底上下文。
 * 如果错误发生在「站点上下文中间件」之前（例如数据库连不上），
 * res.locals.s 还没被赋值，而 404/error 模板里的页眉页脚都要用它 ——
 * 不兜住的话，错误页本身会再抛一次异常，用户看到的将是 Express 的默认堆栈页。
 */
const FALLBACK_SITE = {
  photographer: '',
  photographer_latin: 'PHOTOGRAPHER',
  site_name: '站点',
  tagline: '',
  email: '',
  city: '',
  location_label: '',
  icp_record: '',
  footer_note: '',
  social: [],
};

function ensureRenderContext(res) {
  if (!res.locals.s) res.locals.s = FALLBACK_SITE;
  if (!res.locals.h) res.locals.h = {};
  if (!res.locals.albums) res.locals.albums = [];
  if (!res.locals.cspNonce) res.locals.cspNonce = '';
  if (!res.locals.year) res.locals.year = new Date().getFullYear();
  if (res.locals.current === undefined) res.locals.current = null;
  if (res.locals.ogType === undefined) res.locals.ogType = 'website';
  if (res.locals.ogImage === undefined) res.locals.ogImage = null;
  if (res.locals.preloadImage === undefined) res.locals.preloadImage = null;
  if (res.locals.description === undefined) res.locals.description = '';
  if (res.locals.canonical === undefined) res.locals.canonical = null;
  // 404 模板也会读 message。不兜住的话，访问一个畸形路径时
  // 「错误页」自己会再抛一次 ReferenceError，最终变成 500 ——
  // 一个本该 404 的请求把日志刷成服务器故障。
  if (res.locals.message === undefined) res.locals.message = '';
  if (res.locals.status === undefined) res.locals.status = 404;
}

/** 404：区分 API 与页面 */
export function notFoundHandler(req, res) {
  if (isApiRequest(req)) {
    return res.status(404).json({ ok: false, error: '接口不存在' });
  }
  ensureRenderContext(res);
  res.locals.title = '页面不存在';
  res.status(404).render('404');
}

export function errorHandler(err, req, res, _next) {
  const status = err instanceof ApiError ? err.status : err.status || 500;
  const isServerError = status >= 500;

  // 5xx 打完整堆栈；4xx 只记一行 —— 否则被人扫接口时日志会被刷爆
  if (isServerError) {
    console.error(`[error] ${req.method} ${req.originalUrl}`, err);
  } else {
    console.warn(`[warn] ${req.method} ${req.originalUrl} -> ${status} ${err.message}`);
  }

  // 文件上传超限，multer 抛的是带 code 的普通 Error
  if (err.code === 'LIMIT_FILE_SIZE') {
    const mb = Math.round(config.upload.maxBytes / 1024 / 1024);
    return res.status(413).json({ ok: false, error: `文件超过 ${mb}MB 上限` });
  }

  // 其余 MulterError（数量超限、字段名不符等）同样是客户端错误，
  // 不能漏到下面的 500 分支 —— 否则一次格式错误的批量上传会把日志刷成服务器故障
  if (err.name === 'MulterError') {
    return res.status(400).json({ ok: false, error: `上传请求不合法：${err.code}` });
  }

  const wantsJson = isApiRequest(req);

  if (wantsJson) {
    const payload = {
      ok: false,
      error: isServerError && config.env === 'production' ? '服务器内部错误' : err.message,
    };
    if (err.details) payload.details = err.details;
    return res.status(status).json(payload);
  }

  ensureRenderContext(res);
  res.locals.title = isServerError ? '服务器出错' : '请求有误';
  res.status(status).render('error', {
    status,
    message: isServerError && config.env === 'production' ? '服务器内部错误' : err.message,
  });
}
