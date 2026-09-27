/**
 * 相册（分类）管理路由
 * ---------------------------------------------------------------------------
 * GET    /api/admin/albums
 * POST   /api/admin/albums
 * PATCH  /api/admin/albums/:id
 * DELETE /api/admin/albums/:id        —— 不删照片，照片退回「未分类」
 * POST   /api/admin/albums/reorder
 */
import express from 'express';
import * as Albums from '../../models/albums.js';
import { one } from '../../db/index.js';
import { writeAudit } from '../../lib/audit.js';
import { badRequest, notFound, conflict, str, optionalStr, int, bool, slug } from '../../lib/validate.js';
import { requireAuth, requireCsrf, getIp } from '../../middleware/auth.js';

export const albumsRouter = express.Router();
albumsRouter.use(requireAuth);

albumsRouter.get('/', (_req, res) => {
  res.json({ ok: true, items: Albums.listAlbums({ includeHidden: true }) });
});

albumsRouter.get('/:id', (req, res) => {
  const album = Albums.getAlbumById(int(req.params.id, 'id'));
  if (!album) throw notFound('相册不存在');
  res.json({ ok: true, item: album });
});

function parseBody(body) {
  const out = {};
  if (body.slug !== undefined) out.slug = slug(body.slug, 'slug');
  if (body.name !== undefined) out.name = str(body.name, '名称', { min: 1, max: 40 });
  if (body.nameEn !== undefined) out.nameEn = optionalStr(body.nameEn, 'nameEn', { max: 40 });
  if (body.description !== undefined) out.description = optionalStr(body.description, 'description', { max: 300 });
  if (body.seriesNo !== undefined) out.seriesNo = optionalStr(body.seriesNo, 'seriesNo', { max: 20 });
  if (body.period !== undefined) out.period = optionalStr(body.period, 'period', { max: 40 });
  if (body.note !== undefined) out.note = optionalStr(body.note, 'note', { max: 40 });
  if (body.sortOrder !== undefined) out.sortOrder = int(body.sortOrder, 'sortOrder', { min: 0 });
  if (body.isVisible !== undefined) out.isVisible = bool(body.isVisible, true);
  if (body.coverPhotoId !== undefined) {
    out.coverPhotoId = body.coverPhotoId === '' || body.coverPhotoId === null
      ? null
      : int(body.coverPhotoId, 'coverPhotoId', { min: 1 });
  }
  return out;
}

albumsRouter.post('/', requireCsrf, (req, res) => {
  const data = parseBody(req.body);
  if (!data.slug || !data.name) throw badRequest('slug 与名称必填');
  if (Albums.getAlbumBySlug(data.slug)) throw conflict(`slug「${data.slug}」已存在`);

  const id = Albums.createAlbum(data);
  writeAudit({
    adminId: req.admin.id,
    action: 'create',
    targetType: 'album',
    targetId: data.slug,
    detail: `新建相册「${data.name}」`,
    ip: getIp(req),
  });
  res.status(201).json({ ok: true, item: Albums.getAlbumById(id) });
});

albumsRouter.patch('/:id', requireCsrf, (req, res) => {
  const id = int(req.params.id, 'id');
  const album = Albums.getAlbumById(id);
  if (!album) throw notFound('相册不存在');

  const data = parseBody(req.body);
  if (data.slug && data.slug !== album.slug) {
    const dup = Albums.getAlbumBySlug(data.slug);
    if (dup) throw conflict(`slug「${data.slug}」已被占用`);
  }
  if (data.coverPhotoId) {
    const photo = one('SELECT id FROM photo WHERE id = ? AND deleted_at IS NULL', [data.coverPhotoId]);
    if (!photo) throw badRequest('封面照片不存在');
  }

  Albums.updateAlbum(id, data);
  writeAudit({
    adminId: req.admin.id,
    action: 'update',
    targetType: 'album',
    targetId: data.slug || album.slug,
    detail: '更新相册信息',
    ip: getIp(req),
  });
  res.json({ ok: true, item: Albums.getAlbumById(id) });
});

albumsRouter.delete('/:id', requireCsrf, (req, res) => {
  const id = int(req.params.id, 'id');
  const album = Albums.getAlbumById(id);
  if (!album) throw notFound('相册不存在');

  // 外键 ON DELETE SET NULL 会把照片的 album_id 置空，
  // 照片本体与磁盘文件都不动 —— 误删分类不该毁掉作品
  Albums.deleteAlbum(id);
  const orphaned = one('SELECT COUNT(*) AS n FROM photo WHERE album_id IS NULL')?.n ?? 0;

  writeAudit({
    adminId: req.admin.id,
    action: 'delete',
    targetType: 'album',
    targetId: album.slug,
    detail: `删除相册「${album.name}」，其照片退回未分类（当前未分类共 ${orphaned} 张）`,
    ip: getIp(req),
  });
  res.json({ ok: true, orphaned });
});

albumsRouter.post('/reorder', requireCsrf, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => int(x, 'id', { min: 1 })) : null;
  if (!ids || !ids.length) throw badRequest('ids 必须是非空数组');
  const n = Albums.reorderAlbums(ids);
  writeAudit({
    adminId: req.admin.id,
    action: 'update',
    targetType: 'album',
    detail: `重排 ${n} 个相册`,
    ip: getIp(req),
  });
  res.json({ ok: true, count: n });
});
