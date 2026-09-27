/**
 * 站点内容与运维路由
 * ---------------------------------------------------------------------------
 * GET/PATCH /api/admin/site/settings     站点设置（署名、邮箱、社交链接…）
 * GET/POST/PATCH/DELETE /api/admin/site/gear        器材清单
 * GET/POST/PATCH/DELETE /api/admin/site/milestones  履历时间线
 * GET  /api/admin/site/stats             后台首页概览
 * GET  /api/admin/site/audit             操作记录
 * POST /api/admin/site/rebuild           手动重建 LQIP 样式表
 */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../config.js';
import { all, one } from '../../db/index.js';
import { getSettings, setSettings, setSocial } from '../../models/settings.js';
import * as About from '../../models/about.js';
import * as Photos from '../../models/photos.js';
import * as Posts from '../../models/posts.js';
import * as Albums from '../../models/albums.js';
import { rebuildLqip } from '../../services/rebuild.js';
import { listAudit, countAudit, writeAudit } from '../../lib/audit.js';
import { diskUsage, sweepTmp } from '../../services/storage.js';
import { badRequest, notFound, str, optionalStr, int } from '../../lib/validate.js';
import { requireAuth, requireCsrf, getIp } from '../../middleware/auth.js';

export const siteRouter = express.Router();
siteRouter.use(requireAuth);

/* ── 设置 ─────────────────────────────────────────────────────────────── */

siteRouter.get('/settings', (_req, res) => {
  res.json({ ok: true, settings: getSettings() });
});

siteRouter.patch('/settings', requireCsrf, (req, res) => {
  const body = req.body || {};
  const patch = {};

  // 只接受字符串字段，社交链接走单独的 JSON 通道。
  // 正文字段（关于页自述）允许长文，不能和短字段共用 500 的上限，
  // 否则管理员写的自述会在保存时被静默截断。
  const LONG_FIELDS = new Set(['about_body', 'about_intro']);
  for (const [key, value] of Object.entries(body)) {
    if (key === 'social') continue;
    if (typeof value !== 'string') continue;
    patch[key] = value.slice(0, LONG_FIELDS.has(key) ? 20000 : 500);
  }

  const n = setSettings(patch);
  if (body.social !== undefined) setSocial(body.social);

  writeAudit({
    adminId: req.admin.id,
    action: 'update',
    targetType: 'setting',
    detail: `更新站点设置（${Object.keys(patch).length + (body.social !== undefined ? 1 : 0)} 个字段）`,
    ip: getIp(req),
  });
  res.json({ ok: true, updated: n, settings: getSettings() });
});

/* ── 器材 ─────────────────────────────────────────────────────────────── */

siteRouter.get('/gear', (_req, res) => {
  res.json({ ok: true, items: About.listGear() });
});

siteRouter.post('/gear', requireCsrf, (req, res) => {
  const role = str(req.body?.role, '角色', { min: 1, max: 40 });
  const detail = str(req.body?.detail, '内容', { min: 1, max: 200 });
  const id = About.createGear({ role, detail, sortOrder: req.body?.sortOrder });
  writeAudit({ adminId: req.admin.id, action: 'create', targetType: 'gear', targetId: String(id), detail: `${role}：${detail}`, ip: getIp(req) });
  res.status(201).json({ ok: true, items: About.listGear() });
});

siteRouter.patch('/gear/:id', requireCsrf, (req, res) => {
  const id = int(req.params.id, 'id');
  const data = {};
  if (req.body?.role !== undefined) data.role = str(req.body.role, '角色', { min: 1, max: 40 });
  if (req.body?.detail !== undefined) data.detail = optionalStr(req.body.detail, '内容', { max: 200 });
  if (req.body?.sortOrder !== undefined) data.sortOrder = int(req.body.sortOrder, 'sortOrder', { min: 0 });
  About.updateGear(id, data);
  res.json({ ok: true, items: About.listGear() });
});

siteRouter.delete('/gear/:id', requireCsrf, (req, res) => {
  // DELETE 按 id 命中 0 行即记录本不存在，返回 404，与相册/手记一致
  const changes = About.deleteGear(int(req.params.id, 'id'));
  if (!changes) throw notFound('器材不存在');
  res.json({ ok: true, items: About.listGear() });
});

siteRouter.post('/gear/reorder', requireCsrf, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => int(x, 'id', { min: 1 })) : null;
  if (!ids?.length) throw badRequest('ids 必须是非空数组');
  About.reorderGear(ids);
  res.json({ ok: true, items: About.listGear() });
});

/* ── 履历 ─────────────────────────────────────────────────────────────── */

siteRouter.get('/milestones', (_req, res) => {
  res.json({ ok: true, items: About.listMilestones() });
});

siteRouter.post('/milestones', requireCsrf, (req, res) => {
  const year = str(req.body?.year, '年份', { min: 1, max: 12 });
  const title = str(req.body?.title, '标题', { min: 1, max: 120 });
  const detail = optionalStr(req.body?.detail, '说明', { max: 300 });
  const id = About.createMilestone({ year, title, detail, sortOrder: req.body?.sortOrder });
  writeAudit({ adminId: req.admin.id, action: 'create', targetType: 'milestone', targetId: String(id), detail: `${year} ${title}`, ip: getIp(req) });
  res.status(201).json({ ok: true, items: About.listMilestones() });
});

siteRouter.patch('/milestones/:id', requireCsrf, (req, res) => {
  const id = int(req.params.id, 'id');
  const data = {};
  if (req.body?.year !== undefined) data.year = str(req.body.year, '年份', { min: 1, max: 12 });
  if (req.body?.title !== undefined) data.title = str(req.body.title, '标题', { min: 1, max: 120 });
  if (req.body?.detail !== undefined) data.detail = optionalStr(req.body.detail, '说明', { max: 300 });
  if (req.body?.sortOrder !== undefined) data.sortOrder = int(req.body.sortOrder, 'sortOrder', { min: 0 });
  About.updateMilestone(id, data);
  res.json({ ok: true, items: About.listMilestones() });
});

siteRouter.delete('/milestones/:id', requireCsrf, (req, res) => {
  const changes = About.deleteMilestone(int(req.params.id, 'id'));
  if (!changes) throw notFound('履历不存在');
  res.json({ ok: true, items: About.listMilestones() });
});

siteRouter.post('/milestones/reorder', requireCsrf, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => int(x, 'id', { min: 1 })) : null;
  if (!ids?.length) throw badRequest('ids 必须是非空数组');
  About.reorderMilestones(ids);
  res.json({ ok: true, items: About.listMilestones() });
});

/* ── 概览 ─────────────────────────────────────────────────────────────── */

siteRouter.get('/stats', (_req, res) => {
  const disk = diskUsage();
  const albums = Albums.listAlbums({ includeHidden: true });
  const orphan = one('SELECT COUNT(*) AS n FROM photo WHERE album_id IS NULL AND deleted_at IS NULL')?.n ?? 0;

  res.json({
    ok: true,
    photos: Photos.photoStats(),
    posts: Posts.postStats(),
    albums: { total: albums.length, hidden: albums.filter((a) => !a.isVisible).length, orphanPhotos: orphan },
    storage: { ...disk, human: `${(disk.bytes / 1024 / 1024).toFixed(1)} MB` },
    audit: { total: countAudit() },
    recent: listAudit({ limit: 12 }),
    missingFiles: sampleMissingFiles(),
  });
});

/**
 * 抽查最近 60 张照片，看磁盘上的三档文件是否齐全。
 * 不做全量扫描 —— 图片上千后逐个 stat 会让这个接口明显变慢，
 * 而"最近改动的图缺文件"才是真正需要立刻知道的事。
 * 需要完整核对时用 GET /api/admin/photos/health。
 */
function sampleMissingFiles(limit = 60) {
  const rows = all('SELECT slug, file_base FROM photo WHERE deleted_at IS NULL ORDER BY id DESC LIMIT ?', [limit]);
  const missing = [];
  for (const r of rows) {
    const base = r.file_base || r.slug;
    const absent = ['', '-md', '-sm'].filter(
      (suffix) => !fs.existsSync(path.join(config.imagesDir, `${base}${suffix}.jpg`))
    );
    if (absent.length) missing.push({ slug: r.slug, absent });
  }
  return missing;
}

/* ── 审计日志 ─────────────────────────────────────────────────────────── */

siteRouter.get('/audit', (req, res) => {
  const limit = int(req.query.limit, 'limit', { min: 1, max: 300, fallback: 80 });
  const offset = int(req.query.offset, 'offset', { min: 0, fallback: 0 });
  const targetType = req.query.targetType ? String(req.query.targetType).slice(0, 24) : null;
  res.json({
    ok: true,
    items: listAudit({ limit, offset, targetType }),
    total: countAudit(targetType),
  });
});

/* ── 维护 ─────────────────────────────────────────────────────────────── */

siteRouter.post('/rebuild', requireCsrf, (req, res) => {
  const lqip = rebuildLqip();
  // 只清理超过 5 分钟的暂存残留，不能传 0 —— rebuild 不阻断上传，
  // 而一张大图从落盘到处理完要几秒，传 0 会把正在处理中的文件一起删掉
  const swept = sweepTmp(5 * 60 * 1000);
  writeAudit({
    adminId: req.admin.id,
    action: 'rebuild',
    targetType: 'setting',
    detail: `重建 LQIP（${lqip.count} 条），清理暂存文件 ${swept} 个`,
    ip: getIp(req),
  });
  res.json({ ok: true, lqip, sweptTmp: swept });
});
