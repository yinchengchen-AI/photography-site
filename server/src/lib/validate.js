/**
 * 参数校验与清洗
 * ---------------------------------------------------------------------------
 * 后台的所有写操作都必须过这里。API 暴露在公网上，
 * 「前端会校验」不是理由 —— 攻击者直接用 curl。
 */

/** 业务异常：带 HTTP 状态码，交给统一错误中间件处理 */
export class ApiError extends Error {
  constructor(status, message, details = undefined) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (msg, details) => new ApiError(400, msg, details);
export const unauthorized = (msg = '未登录或会话已失效') => new ApiError(401, msg);
export const forbidden = (msg = '没有权限') => new ApiError(403, msg);
export const notFound = (msg = '资源不存在') => new ApiError(404, msg);
export const conflict = (msg) => new ApiError(409, msg);
export const tooMany = (msg = '请求过于频繁，请稍后再试') => new ApiError(429, msg);

/** 必填字符串 */
export function str(value, field, { max = 500, min = 0, trim = true } = {}) {
  const v = trim && typeof value === 'string' ? value.trim() : value;
  if (typeof v !== 'string') throw badRequest(`${field} 必须是字符串`);
  if (v.length < min) throw badRequest(`${field} 至少 ${min} 个字符`);
  if (v.length > max) throw badRequest(`${field} 不能超过 ${max} 个字符`);
  return v;
}

export function optionalStr(value, field, opts = {}) {
  if (value === undefined || value === null) return '';
  return str(value, field, opts);
}

/** 整数范围校验 */
export function int(value, field, { min = 0, max = 1e9, fallback = 0 } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw badRequest(`${field} 必须是整数`);
  if (n < min || n > max) throw badRequest(`${field} 必须在 ${min} 到 ${max} 之间`);
  return n;
}

/** 布尔（接受 true/false、1/0、"1"/"0"、"on"）—— 表单和 JSON 两种来源都要兼容 */
export function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const s = String(value).toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(s)) return true;
  if (['0', 'false', 'off', 'no'].includes(s)) return false;
  return fallback;
}

/** 枚举 */
export function enumValue(value, field, allowed, fallback) {
  if (value === undefined || value === null || value === '') {
    if (fallback !== undefined) return fallback;
    throw badRequest(`${field} 必填，可选值：${allowed.join(' / ')}`);
  }
  const v = String(value);
  if (!allowed.includes(v)) throw badRequest(`${field} 只能是 ${allowed.join(' / ')}`);
  return v;
}

/**
 * slug 校验：同时决定磁盘文件名，所以必须严格。
 * 只允许小写字母、数字、连字符，且必须以字母或数字开头结尾。
 */
export function slug(value, field = 'slug') {
  const v = str(value, field, { max: 80, min: 1 }).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(v)) {
    throw badRequest(`${field} 只能用小写字母、数字和连字符，且不能以连字符开头或结尾`);
  }
  if (v.includes('--')) throw badRequest(`${field} 不能出现连续连字符`);
  return v;
}

/** 中文标题转 slug 会得到空串，所以额外提供一个「从任意文本生成安全 slug」的工具 */
export function slugify(value, fallback = 'item') {
  const base = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/[\u4e00-\u9fa5]/g, '') // 中文不进文件名：不同系统编码不一致，容易出乱码
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return base || `${fallback}-${Date.now().toString(36)}`;
}

/** 标签数组：去重、去空、限长 */
export function tagList(value, { max = 8 } = {}) {
  if (value === undefined || value === null) return [];
  const arr = Array.isArray(value) ? value : String(value).split(/[,，、\s]+/);
  const seen = new Set();
  const out = [];
  for (const raw of arr) {
    const t = String(raw).trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t.slice(0, 24));
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Markdown 正文的入库校验。
 * 这里只做长度检查，不做任何转义 —— 转义发生在渲染侧：
 * views-helpers.js 的 markdown() 会先整体 HTML 转义、再按 Markdown 子集
 * 重建标签，链接协议也在那里过白名单。职责这么划分是因为原文要原样存库
 * （管理员下次编辑时看到的是自己写的 Markdown，不是转义后的产物），
 * 安全边界只留在「渲染出去」那一个出口。
 */
export function safeMarkdown(value, { max = 200000 } = {}) {
  const raw = typeof value === 'string' ? value : '';
  if (raw.length > max) throw badRequest(`正文不能超过 ${max} 个字符`);
  return raw;
}
