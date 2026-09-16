/**
 * 鉴权中间件
 * ---------------------------------------------------------------------------
 * 三道关：
 *   1. attachAdmin —— 解析 Cookie，把会话挂到 req.admin（不拦截）
 *   2. requireAuth —— 没登录直接 401
 *   3. requireCsrf  —— 写操作必须带上与会话匹配的 CSRF 令牌
 *
 * 为什么要单独的 CSRF 令牌，SameSite=Lax 不够吗？
 *   Lax 能挡住跨站 POST 表单，但挡不住同站子域被入侵、浏览器插件、
 *   以及未来某次配置失误把 SameSite 改成 None。多一道双提交令牌成本极低。
 */
import { config } from '../config.js';
import { unauthorized, forbidden } from '../lib/validate.js';
import { getSession, parseCookies, cookieName } from '../lib/session.js';

/**
 * 取客户端 IP。
 * 只有明确配置了 TRUST_PROXY=1（即确实部署在 Nginx 后面）才信 X-Forwarded-For，
 * 否则任何人都能伪造这个头来绕过 IP 限流。
 */
export function getIp(req) {
  if (config.trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
  }
  return req.socket?.remoteAddress || '';
}

/** 解析会话，挂到 req.admin / req.session / req.csrfToken */
export function attachAdmin(req, _res, next) {
  req.cookies = parseCookies(req.headers.cookie);
  const token = req.cookies[cookieName];

  req.sessionToken = token || null;
  req.admin = null;
  req.csrfToken = null;

  if (token) {
    const s = getSession(token);
    if (s) {
      req.admin = {
        id: s.admin_id,
        username: s.username,
        displayName: s.display_name,
      };
      req.csrfToken = s.csrf_token;
    }
  }

  next();
}

/** 登录校验。后台页面与后台 API 全部走它。 */
export function requireAuth(req, res, next) {
  if (!req.admin) {
    // 页面请求重定向到登录页，API 请求返回 JSON —— 前端体验不一样。
    // 注意用 originalUrl 而不是 path：路由挂载在 /api/admin/photos 时，
    // 进入中间件的 req.path 已经被剥成 '/'，判断会失效。
    const wantsJson = isApiRequest(req);
    if (wantsJson) return next(unauthorized());
    return res.redirect('/admin/login?next=' + encodeURIComponent(req.originalUrl));
  }
  next();
}

/** 请求是不是打给 API 的（而不是浏览器直接访问页面） */
export function isApiRequest(req) {
  if ((req.originalUrl || req.url || '').startsWith('/api/')) return true;
  const accept = req.headers.accept || '';
  // 浏览器地址栏访问发的是 text/html；fetch/XHR 通常带 application/json 或 */*
  return accept.includes('application/json');
}

/**
 * CSRF 校验。只对「会改数据」的方法生效。
 * 令牌放在 X-CSRF-Token 头里，前端从 /api/admin/session 拿到后缓存。
 */
export function requireCsrf(req, _res, next) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();

  if (!req.admin || !req.csrfToken) return next(unauthorized());

  const sent =
    req.get('x-csrf-token') ||
    (req.body && typeof req.body === 'object' ? req.body._csrf : '') ||
    '';

  if (!sent || sent !== req.csrfToken) {
    return next(forbidden('CSRF 校验失败，请刷新页面后重试'));
  }
  next();
}
