/**
 * 会话管理
 * ---------------------------------------------------------------------------
 * 为什么用「服务端会话 + httpOnly Cookie」而不是 JWT：
 *   这套后台需要「登出即失效」「改密后踢掉全部设备」「看当前登录设备」这类能力。
 *   JWT 是无状态的，要做到同样的事必须再维护一张黑名单表 —— 那就等于
 *   既付了 JWT 的复杂度，又没拿到它的好处。这里是单机单库，会话表最直接。
 *
 * 安全要点：
 *   · Cookie 里放的是随机 token，数据库里存的是它的 SHA-256，拖库也无法直接冒用
 *   · httpOnly 阻断 XSS 读取；SameSite=Lax 挡掉跨站表单提交
 *   · 另有 CSRF 双提交令牌，写操作必须回传，防止 SameSite 覆盖不到的边界情况
 *   · 过期时间存进库，改密/登出时直接删行，立即失效
 */
import crypto from 'node:crypto';
import { config } from '../config.js';
import { one, run, all } from '../db/index.js';
import { newToken, sha256 } from './password.js';

const { cookieName, ttlHours } = config.session;

/* ── Cookie 读写 ─────────────────────────────────────────────────────────── */

/**
 * 极简 Cookie 解析。不引 cookie-parser —— 只解析一个 header，
 * 为此装个包不划算，且少一个依赖少一份供应链风险。
 */
export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function setCookie(res, name, value, opts = {}) {
  const bits = [`${name}=${encodeURIComponent(value)}`];
  bits.push(`Path=${opts.path || '/'}`);
  if (opts.maxAge !== undefined) bits.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts.httpOnly !== false) bits.push('HttpOnly');
  bits.push(`SameSite=${opts.sameSite || 'Lax'}`);
  // 生产环境必须走 HTTPS；本地开发用 http，加 Secure 会导致 cookie 根本不下发
  if (opts.secure ?? config.env === 'production') bits.push('Secure');
  res.append('Set-Cookie', bits.join('; '));
}

export function clearCookie(res, name) {
  setCookie(res, name, '', { maxAge: 0 });
}

/* ── 会话生命周期 ────────────────────────────────────────────────────────── */

function expiresAt(hours = ttlHours) {
  return new Date(Date.now() + hours * 3600 * 1000).toISOString();
}

/** 登录成功后创建会话，返回下发用的 token */
export function createSession(adminId, { ip, userAgent } = {}) {
  const { token, tokenHash } = newToken();
  const csrfToken = crypto.randomBytes(24).toString('base64url');

  run(
    `INSERT INTO session (token_hash, admin_id, csrf_token, ip, user_agent, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [tokenHash, adminId, csrfToken, ip || '', (userAgent || '').slice(0, 255), expiresAt()]
  );

  return { token, csrfToken };
}

/** 按 token 取会话（含管理员信息）。过期或管理员停用则返回 null 并顺手清理。 */
export function getSession(token) {
  if (!token) return null;

  const row = one(
    `SELECT s.token_hash, s.admin_id, s.csrf_token, s.expires_at, s.last_seen_at,
            u.username, u.display_name, u.is_active
       FROM session s
       JOIN admin_user u ON u.id = s.admin_id
      WHERE s.token_hash = ?`,
    [sha256(token)]
  );

  if (!row) return null;

  if (new Date(row.expires_at).getTime() <= Date.now()) {
    destroySession(token);
    return null;
  }
  if (!row.is_active) {
    destroySession(token);
    return null;
  }

  // 节流刷新 last_seen_at：每个请求都写一次会产生大量无意义的写放大
  const seen = new Date(row.last_seen_at).getTime();
  if (Date.now() - seen > 5 * 60 * 1000) {
    run(`UPDATE session SET last_seen_at = ? WHERE token_hash = ?`, [
      new Date().toISOString(),
      row.token_hash,
    ]);
  }

  return row;
}

export function destroySession(token) {
  if (!token) return;
  run('DELETE FROM session WHERE token_hash = ?', [sha256(token)]);
}

/** 改密或强制下线时用：清掉某管理员的全部会话 */
export function destroyAllSessions(adminId, { keepToken } = {}) {
  if (keepToken) {
    run('DELETE FROM session WHERE admin_id = ? AND token_hash != ?', [
      adminId,
      sha256(keepToken),
    ]);
  } else {
    run('DELETE FROM session WHERE admin_id = ?', [adminId]);
  }
}

/** 清理过期会话。由定时器调用，避免表无限膨胀。 */
export function purgeExpiredSessions() {
  return run('DELETE FROM session WHERE expires_at <= ?', [new Date().toISOString()]).changes;
}

/** 后台「当前登录设备」列表 */
export function listSessions(adminId) {
  return all(
    `SELECT token_hash, ip, user_agent, created_at, last_seen_at, expires_at
       FROM session WHERE admin_id = ? ORDER BY last_seen_at DESC`,
    [adminId]
  );
}

export { cookieName };
