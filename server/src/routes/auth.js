/**
 * 鉴权路由
 * ---------------------------------------------------------------------------
 * GET  /api/admin/bootstrap  是否已完成初始化（决定 /admin 显示登录还是创建管理员）
 * POST /api/admin/setup      创建第一个管理员（已有管理员后永久关闭）
 * POST /api/admin/login      登录
 * POST /api/admin/logout     登出
 * GET  /api/admin/session    当前会话（前端启动时拿 CSRF 令牌）
 * POST /api/admin/password   改密
 * GET  /api/admin/sessions   当前账号的登录设备
 * DELETE /api/admin/sessions/:id  踢掉某个设备（:id 是会话 token 的 SHA-256）
 *
 * 登录接口是整站唯一的爆破面，防护做了三层：
 *   1. IP 级滑动窗口限流（内存）—— 挡住单 IP 高频尝试
 *   2. 账号级失败计数 + 锁定（数据库）—— 挡住换 IP 的慢速爆破
 *   3. 无论用户是否存在都走一次 scrypt —— 消除"用户名是否存在"的时间侧信道
 */
import express from 'express';
import { config } from '../config.js';
import { one, run } from '../db/index.js';
import { verifyPassword, hashPassword, sha256 } from '../lib/password.js';
import {
  createSession,
  destroySession,
  destroyAllSessions,
  listSessions,
  setCookie,
  clearCookie,
  cookieName,
} from '../lib/session.js';
import { rateLimit, rateLimitReset } from '../lib/ratelimit.js';
import { writeAudit } from '../lib/audit.js';
import { badRequest, unauthorized, tooMany, str } from '../lib/validate.js';
import { requireAuth, requireCsrf, getIp } from '../middleware/auth.js';

export const authRouter = express.Router();

/** 首次部署时数据库里没有任何管理员，允许在网页上创建第一个账号 */
export function adminCount() {
  return one('SELECT COUNT(*) AS n FROM admin_user')?.n ?? 0;
}

authRouter.get('/bootstrap', (req, res) => {
  res.json({ ok: true, needsSetup: adminCount() === 0 });
});

authRouter.post('/setup', async (req, res) => {
  // 只要已经存在管理员，这个接口就永久关闭
  if (adminCount() > 0) throw unauthorized('系统已完成初始化');

  const username = str(req.body?.username, '用户名', { min: 3, max: 32 });
  const password = str(req.body?.password, '口令', { min: 8, max: 200 });
  const displayName = String(req.body?.displayName || '').slice(0, 32);
  const confirm = String(req.body?.confirm || '');
  if (confirm && confirm !== password) throw badRequest('两次输入的口令不一致');

  const hash = await hashPassword(password);
  run('INSERT INTO admin_user (username, password_hash, display_name) VALUES (?, ?, ?)', [
    username,
    hash,
    displayName,
  ]);

  writeAudit({
    action: 'create',
    targetType: 'admin_user',
    targetId: username,
    detail: '初始化管理员账号',
    ip: getIp(req),
  });

  res.json({ ok: true, message: '管理员已创建，请登录' });
});

/* ── 登录 ─────────────────────────────────────────────────────────────── */

authRouter.post('/login', async (req, res) => {
  const ip = getIp(req);

  // 第一层：IP 限流。15 分钟内最多 10 次尝试。
  const gate = rateLimit(`login:${ip}`, 10, 15 * 60 * 1000);
  if (!gate.ok) {
    res.set('Retry-After', String(gate.retryAfter));
    // 429 而不是 400：语义上这是限流不是参数错误，
    // 监控和前端都可能按状态码区分「你发错了」和「你发太多了」
    throw tooMany(`尝试过于频繁，请 ${gate.retryAfter} 秒后再试`);
  }

  const username = str(req.body?.username, '用户名', { min: 1, max: 32 });
  const password = str(req.body?.password, '口令', { min: 1, max: 200 });

  const admin = one(
    `SELECT id, username, display_name, password_hash, is_active, failed_count, locked_until
       FROM admin_user WHERE username = ?`,
    [username]
  );

  // 第二层：账号锁定
  if (admin?.locked_until && new Date(admin.locked_until).getTime() > Date.now()) {
    const mins = Math.ceil((new Date(admin.locked_until).getTime() - Date.now()) / 60000);
    writeAudit({
      adminId: admin.id,
      action: 'login_locked',
      targetType: 'admin_user',
      targetId: admin.username,
      detail: `账号锁定中，拒绝登录（还剩 ${mins} 分钟）`,
      ip,
    });
    throw unauthorized(`账号已锁定，请 ${mins} 分钟后再试`);
  }

  // 第三层：无论账号是否存在都做一次同成本的哈希校验，避免时间侧信道。
  // 用户不存在时，对着一个固定的假哈希算 —— 耗时与真实校验一致。
  const storedHash = admin?.password_hash || FAKE_HASH;
  const passwordOk = await verifyPassword(password, storedHash);
  const ok = !!admin && admin.is_active && passwordOk;

  if (!ok) {
    if (admin) {
      const failed = (admin.failed_count || 0) + 1;
      const shouldLock = failed >= config.session.maxFailures;
      run(
        `UPDATE admin_user
            SET failed_count = ?,
                locked_until = ?,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE id = ?`,
        [
          failed,
          shouldLock
            ? new Date(Date.now() + config.session.lockMinutes * 60000).toISOString()
            : admin.locked_until,
          admin.id,
        ]
      );
      writeAudit({
        adminId: admin.id,
        action: 'login_failed',
        targetType: 'admin_user',
        targetId: admin.username,
        detail: shouldLock ? `连续失败 ${failed} 次，已锁定` : `口令错误（第 ${failed} 次）`,
        ip,
      });
    } else {
      writeAudit({
        action: 'login_failed',
        targetType: 'admin_user',
        targetId: username,
        detail: '用户名不存在',
        ip,
      });
    }
    throw unauthorized('用户名或口令不正确');
  }

  // 登录成功：清失败计数、记录时间、开新会话
  run(
    `UPDATE admin_user
        SET failed_count = 0, locked_until = NULL, last_login_at = ?, 
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [new Date().toISOString(), admin.id]
  );

  const { token, csrfToken } = createSession(admin.id, {
    ip,
    userAgent: req.get('user-agent'),
  });

  setCookie(res, cookieName, token, {
    maxAge: config.session.ttlHours * 3600,
    httpOnly: true,
    sameSite: 'Lax',
  });
  rateLimitReset(`login:${ip}`);

  writeAudit({
    adminId: admin.id,
    action: 'login',
    targetType: 'admin_user',
    targetId: admin.username,
    detail: '登录成功',
    ip,
  });

  res.json({
    ok: true,
    admin: { username: admin.username, displayName: admin.display_name },
    csrfToken,
  });
});

/* ── 会话 ─────────────────────────────────────────────────────────────── */

authRouter.get('/session', (req, res) => {
  if (!req.admin) return res.json({ ok: true, authenticated: false });
  res.json({
    ok: true,
    authenticated: true,
    admin: req.admin,
    csrfToken: req.csrfToken,
  });
});

authRouter.post('/logout', requireCsrf, (req, res) => {
  destroySession(req.sessionToken);
  clearCookie(res, cookieName);
  writeAudit({
    adminId: req.admin?.id,
    action: 'logout',
    targetType: 'session',
    detail: '主动登出',
    ip: getIp(req),
  });
  res.json({ ok: true });
});

/* ── 改密 ─────────────────────────────────────────────────────────────── */

authRouter.post('/password', requireAuth, requireCsrf, async (req, res) => {
  const current = str(req.body?.current, '当前口令', { min: 1, max: 200 });
  const next = str(req.body?.next, '新口令', { min: 8, max: 200 });
  const confirm = String(req.body?.confirm || next);
  if (next !== confirm) throw badRequest('两次输入的新口令不一致');
  if (next === current) throw badRequest('新口令不能与当前口令相同');

  const row = one('SELECT password_hash FROM admin_user WHERE id = ?', [req.admin.id]);
  if (!(await verifyPassword(current, row.password_hash))) {
    throw badRequest('当前口令不正确');
  }

  const hash = await hashPassword(next);
  run(
    `UPDATE admin_user SET password_hash = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [hash, req.admin.id]
  );

  // 改密后踢掉其它设备，但保留当前这台 —— 否则刚改完就被登出，体验很突兀
  destroyAllSessions(req.admin.id, { keepToken: req.sessionToken });

  writeAudit({
    adminId: req.admin.id,
    action: 'update',
    targetType: 'admin_user',
    targetId: req.admin.username,
    detail: '修改口令，已注销其它设备',
    ip: getIp(req),
  });

  res.json({ ok: true, message: '口令已更新，其它设备已被登出' });
});

/* ── 登录设备 ─────────────────────────────────────────────────────────── */

authRouter.get('/sessions', requireAuth, (req, res) => {
  const rows = listSessions(req.admin.id);
  res.json({
    ok: true,
    // 前端据此标出「当前设备」，不返回明文 token
    current: req.sessionToken ? sha256(req.sessionToken) : null,
    items: rows.map((r) => ({
      id: r.token_hash,
      ip: r.ip,
      userAgent: r.user_agent,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      expiresAt: r.expires_at,
    })),
  });
});

authRouter.delete('/sessions/:id', requireAuth, requireCsrf, (req, res) => {
  const id = String(req.params.id);
  const owned = one('SELECT token_hash FROM session WHERE token_hash = ? AND admin_id = ?', [
    id,
    req.admin.id,
  ]);
  if (!owned) throw badRequest('会话不存在');

  run('DELETE FROM session WHERE token_hash = ?', [id]);
  writeAudit({
    adminId: req.admin.id,
    action: 'delete',
    targetType: 'session',
    targetId: id.slice(0, 12),
    detail: '踢出登录设备',
    ip: getIp(req),
  });
  res.json({ ok: true });
});

/**
 * 用户不存在时用的假哈希，格式与真实哈希一致。
 * 值本身不重要，重要的是让 scrypt 真的跑一遍，使两条分支耗时相同。
 */
export const FAKE_HASH =
  'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' +
  'Y2FsaWJyYXRpb24tb25seS1ub3QtYS1yZWFsLXBhc3N3b3JkLWhhc2gtdmFsdWUtMDAwMDAwMDAwMDA=';
