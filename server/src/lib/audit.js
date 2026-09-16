/**
 * 操作审计
 * ---------------------------------------------------------------------------
 * 单人站也需要留痕：误删一张照片后能查到"什么时候、从哪个 IP 删的"；
 * 真被入侵时，审计日志是唯一能还原现场的东西。
 *
 * 审计写入失败绝不能影响主流程 —— 内容已经改成功了，
 * 不能因为记日志抛错而让用户看到 500。所以这里吞掉异常并打到 stderr。
 */
import { run, all, one } from '../db/index.js';

export function writeAudit({
  adminId = null,
  action,
  targetType,
  targetId = '',
  detail = '',
  ip = '',
}) {
  try {
    run(
      `INSERT INTO audit_log (admin_id, action, target_type, target_id, detail, ip)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [adminId, action, targetType, String(targetId), String(detail).slice(0, 500), ip]
    );
  } catch (err) {
    console.error('[audit] 写入失败：', err.message);
  }
}

/** 分页读取审计日志（后台「操作记录」页） */
export function listAudit({ limit = 80, offset = 0, targetType = null } = {}) {
  const capped = Math.min(Math.max(Number(limit) || 80, 1), 300);
  const skip = Math.max(Number(offset) || 0, 0);

  if (targetType) {
    return all(
      `SELECT a.id, a.action, a.target_type, a.target_id, a.detail, a.ip, a.created_at,
              u.username, u.display_name
         FROM audit_log a
         LEFT JOIN admin_user u ON u.id = a.admin_id
        WHERE a.target_type = ?
        ORDER BY a.id DESC LIMIT ? OFFSET ?`,
      [targetType, capped, skip]
    );
  }

  return all(
    `SELECT a.id, a.action, a.target_type, a.target_id, a.detail, a.ip, a.created_at,
            u.username, u.display_name
       FROM audit_log a
       LEFT JOIN admin_user u ON u.id = a.admin_id
      ORDER BY a.id DESC LIMIT ? OFFSET ?`,
    [capped, skip]
  );
}

export function countAudit(targetType = null) {
  const row = targetType
    ? one('SELECT COUNT(*) AS n FROM audit_log WHERE target_type = ?', [targetType])
    : one('SELECT COUNT(*) AS n FROM audit_log');
  return row ? row.n : 0;
}
