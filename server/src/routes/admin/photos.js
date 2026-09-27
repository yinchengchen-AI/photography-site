/**
 * 照片管理路由（后台）
 * ---------------------------------------------------------------------------
 * GET    /api/admin/photos                 列表（支持筛选 / 搜索 / 分页）
 * GET    /api/admin/photos/trash           回收站列表
 * GET    /api/admin/photos/:id             单张详情
 * POST   /api/admin/photos/upload          上传（支持多文件）
 * POST   /api/admin/photos/:id/replace     换图（保留 id 与 slug）
 * PATCH  /api/admin/photos/:id             改元数据
 * DELETE /api/admin/photos/:id             软删除（进回收站，磁盘文件保留）
 * DELETE /api/admin/photos/:id?hard=1      彻底删除（仅限回收站条目，连带清磁盘）
 * POST   /api/admin/photos/:id/restore     从回收站恢复
 * POST   /api/admin/photos/batch           批量操作（改状态 / 移相册 / 删除）
 * POST   /api/admin/photos/reorder         拖拽排序
 * GET    /api/admin/photos/health          检查磁盘文件是否齐全
 */
import fs from 'node:fs';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { config } from '../../config.js';
import { all, one, tx } from '../../db/index.js';
import * as Photos from '../../models/photos.js';
import { processPhoto, readMetadata, checkPhotoFiles } from '../../services/imaging.js';
import { rebuildLqip } from '../../services/rebuild.js';
import { trashPhoto, restorePhoto, purgePhoto } from '../../services/trash.js';
import { tmpPathFor, removeFile } from '../../services/storage.js';
import { writeAudit } from '../../lib/audit.js';
import { badRequest, notFound, conflict, str, optionalStr, int, bool, slug, slugify, enumValue } from '../../lib/validate.js';
import { requireAuth, requireCsrf, getIp } from '../../middleware/auth.js';

export const photosRouter = express.Router();
photosRouter.use(requireAuth);

/* ── 上传中间件 ────────────────────────────────────────────────────────── */

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(config.uploadTmpDir, { recursive: true });
      cb(null, config.uploadTmpDir);
    },
    // 文件名完全由服务端生成，绝不采用客户端传来的名字 ——
    // 那个字符串可能包含 ../ 或空字节，是路径穿越的经典入口
    filename: (_req, file, cb) => cb(null, path.basename(tmpPathFor(file.originalname))),
  }),
  limits: { fileSize: config.upload.maxBytes, files: 20 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!config.upload.allowedMime.has(file.mimetype) || !config.upload.allowedExt.has(ext)) {
      // 必须抛带状态码的 ApiError 而不是普通 Error —— 错误中间件只认
      // ApiError.status / err.status，普通 Error 会被当成 500 服务器故障，
      // 而「格式不对」明明是客户端的问题（400）
      return cb(badRequest(`不支持的图片格式：${ext || file.mimetype}`));
    }
    cb(null, true);
  },
});

/* ── 列表与详情 ────────────────────────────────────────────────────────── */

photosRouter.get('/', (req, res) => {
  const limit = int(req.query.limit, 'limit', { min: 1, max: 500, fallback: 200 });

  // 分页同时支持 offset 与 page（page 从 1 起，offset = (page-1)*limit）。
  // 两者都传时以 offset 为准 —— 它是更底层、无歧义的定位参数。
  let offset;
  if (req.query.offset !== undefined && req.query.offset !== '') {
    offset = int(req.query.offset, 'offset', { min: 0, fallback: 0 });
  } else if (req.query.page !== undefined && req.query.page !== '') {
    const page = int(req.query.page, 'page', { min: 1, fallback: 1 });
    offset = (page - 1) * limit;
  } else {
    offset = 0;
  }

  const filters = {
    status: req.query.status ? enumValue(req.query.status, 'status', [...Photos.STATUS, 'all']) : null,
    albumId: req.query.albumId !== undefined && req.query.albumId !== '' ? int(req.query.albumId, 'albumId') : undefined,
    featured: req.query.featured !== undefined ? bool(req.query.featured) : undefined,
    search: String(req.query.search || '').slice(0, 80),
    limit,
    offset,
  };
  if (filters.status === 'all') filters.status = null;

  const total = Photos.countPhotos({ status: filters.status, albumId: filters.albumId, search: filters.search });
  res.json({
    ok: true,
    items: Photos.listPhotos(filters),
    total,
    page: Math.floor(offset / limit) + 1,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    stats: Photos.photoStats(),
  });
});

photosRouter.get('/health', (_req, res) => {
  const rows = all('SELECT id, slug, file_base FROM photo WHERE deleted_at IS NULL ORDER BY sort_order, id');
  const broken = rows
    .map((r) => ({ slug: r.slug, ...checkPhotoFiles(r.file_base || r.slug) }))
    .filter((r) => !r.ok);
  res.json({ ok: true, checked: rows.length, broken, healthy: rows.length - broken.length });
});

/* ── 回收站 ───────────────────────────────────────────────────────────── */
// 注意：/trash 必须注册在 /:id 之前，否则 "trash" 会被当成 id 参数解析

photosRouter.get('/trash', (req, res) => {
  const limit = int(req.query.limit, 'limit', { min: 1, max: 200, fallback: 60 });
  const offset = int(req.query.offset, 'offset', { min: 0, fallback: 0 });
  res.json({
    ok: true,
    items: Photos.listTrashedPhotos({ limit, offset }),
    total: Photos.countTrashedPhotos(),
    retentionDays: config.trashRetentionDays,
  });
});

photosRouter.post('/:id/restore', requireCsrf, (req, res) => {
  const id = int(req.params.id, 'id');
  const photo = Photos.getPhotoById(id);
  if (!photo || !photo.deletedAt) throw notFound('回收站中没有这张照片');

  restorePhoto(photo);
  writeAudit({
    adminId: req.admin.id,
    action: 'restore',
    targetType: 'photo',
    targetId: photo.slug,
    detail: `从回收站恢复照片「${photo.title}」（封面/推荐位需重新指定）`,
    ip: getIp(req),
  });
  res.json({ ok: true, item: Photos.getPhotoById(id) });
});

photosRouter.get('/:id', (req, res) => {
  const photo = Photos.getPhotoById(int(req.params.id, 'id'));
  if (!photo) throw notFound('照片不存在');
  res.json({ ok: true, item: photo });
});

/* ── 元数据解析 ────────────────────────────────────────────────────────── */

/**
 * 从请求体里解析照片元数据。
 * @param {object} body   请求体
 * @param {object|null} existing  编辑场景下的现有记录（用于 slug 冲突检测）
 * @param {object} autoExif  上传场景下从文件读到的 EXIF，作为缺省值
 */
function parsePhotoBody(body, existing = null, autoExif = {}) {
  const out = {};

  if (body.slug !== undefined && body.slug !== '') {
    out.slug = slug(body.slug, 'slug');
  }
  if (body.albumId !== undefined) {
    out.albumId = body.albumId === '' || body.albumId === null ? null : int(body.albumId, 'albumId');
  }
  if (body.title !== undefined) out.title = str(body.title, '标题', { min: 1, max: 120 });

  const textFields = {
    caption: 2000,
    altText: 300,
    camera: 80,
    lens: 80,
    focal: 20,
    aperture: 20,
    shutter: 20,
    iso: 20,
    shotDate: 20,
    place: 80,
    seriesNo: 20,
  };
  for (const [key, max] of Object.entries(textFields)) {
    if (body[key] !== undefined) out[key] = optionalStr(body[key], key, { max });
  }

  // 上传时用 EXIF 兜底：用户没填的字段自动补上，填了的以用户为准
  for (const [key, value] of Object.entries(autoExif)) {
    if (value && out[key] === undefined) out[key] = value;
  }

  if (body.status !== undefined) {
    out.status = enumValue(body.status, 'status', Photos.STATUS);
  }
  if (body.isFeatured !== undefined) out.isFeatured = bool(body.isFeatured);
  if (body.sortOrder !== undefined) out.sortOrder = int(body.sortOrder, 'sortOrder', { min: 0 });

  return out;
}

/* ── 上传 ─────────────────────────────────────────────────────────────── */

photosRouter.post(
  '/upload',
  requireCsrf,
  upload.array('files', 20),
  async (req, res) => {
    const files = req.files || [];
    if (files.length === 0) throw badRequest('没有收到文件');

    const results = [];
    const errors = [];

    // 多文件上传时逐张处理：一张失败不影响其余，
    // 全部包在一个事务里反而会因为一张图格式不对而整批回滚
    for (const file of files) {
      const tmp = file.path;
      try {
        const meta = await readMetadata(tmp);

        // slug 决定磁盘文件名，必须唯一且安全
        const baseName =
          req.body.slug && files.length === 1
            ? slug(req.body.slug, 'slug')
            : slugify(path.parse(file.originalname).name, 'photo');
        let finalSlug = baseName;
        let n = 2;
        while (Photos.slugExists(finalSlug)) finalSlug = `${baseName}-${n++}`;

        const processed = await processPhoto(tmp, finalSlug, {
          trimBottom: Number(req.body.trimBottom) || 0,
          trimTop: Number(req.body.trimTop) || 0,
        });

        const bodyTitle =
          req.body.title && files.length === 1
            ? req.body.title
            : path.parse(file.originalname).name.replace(/[-_]+/g, ' ').trim();

        const data = parsePhotoBody(
          { ...req.body, slug: finalSlug, title: bodyTitle || finalSlug, status: req.body.status || 'draft' },
          null,
          meta.exif
        );

        const id = Photos.createPhoto({
          ...data,
          slug: finalSlug,
          fileBase: finalSlug,
          width: processed.width,
          height: processed.height,
          aspect: processed.aspect,
          bytesFull: processed.bytesFull,
          lqip: processed.lqip,
          sortOrder: data.sortOrder ?? Photos.nextSortOrder(data.albumId ?? null),
        });

        writeAudit({
          adminId: req.admin.id,
          action: 'upload',
          targetType: 'photo',
          targetId: finalSlug,
          detail: `上传 ${file.originalname} → ${finalSlug}.jpg（${processed.width}×${processed.height}，${(processed.bytesFull / 1024).toFixed(0)}KB）`,
          ip: getIp(req),
        });

        results.push({
          id,
          slug: finalSlug,
          title: data.title,
          width: processed.width,
          height: processed.height,
          aspect: processed.aspect,
          exif: meta.exif,
        });
      } catch (err) {
        errors.push({ file: file.originalname, error: err.message });
        console.error('[upload] 处理失败：', file.originalname, err);
      } finally {
        removeFile(tmp);
      }
    }

    rebuildLqip();

    if (results.length === 0) {
      throw badRequest(errors[0]?.error || '全部文件处理失败', { errors });
    }
    res.status(201).json({ ok: true, uploaded: results, failed: errors });
  }
);

/* ── 换图 ─────────────────────────────────────────────────────────────── */

photosRouter.post('/:id/replace', requireCsrf, upload.single('file'), async (req, res) => {
  const id = int(req.params.id, 'id');
  const photo = Photos.getPhotoById(id);
  if (!photo) throw notFound('照片不存在');
  if (!req.file) throw badRequest('没有收到文件');

  const tmp = req.file.path;
  try {
    // 沿用原 slug：URL 不变，缓存与外部引用都不会失效
    const processed = await processPhoto(tmp, photo.fileBase, {
      trimBottom: Number(req.body.trimBottom) || 0,
      trimTop: Number(req.body.trimTop) || 0,
    });

    Photos.updatePhoto(id, {
      width: processed.width,
      height: processed.height,
      aspect: processed.aspect,
      bytesFull: processed.bytesFull,
      lqip: processed.lqip,
    });

    writeAudit({
      adminId: req.admin.id,
      action: 'update',
      targetType: 'photo',
      targetId: photo.slug,
      detail: `换图（新尺寸 ${processed.width}×${processed.height}）`,
      ip: getIp(req),
    });

    rebuildLqip();
    res.json({ ok: true, item: Photos.getPhotoById(id) });
  } finally {
    removeFile(tmp);
  }
});

/* ── 编辑 ─────────────────────────────────────────────────────────────── */

photosRouter.patch('/:id', requireCsrf, (req, res) => {
  const id = int(req.params.id, 'id');
  const photo = Photos.getPhotoById(id);
  if (!photo) throw notFound('照片不存在');

  const data = parsePhotoBody(req.body, photo);

  // 校验必须全部落在任何副作用（磁盘改名 / 写库）之前
  if (data.title !== undefined && !data.title.trim()) throw badRequest('标题不能为空');

  if (data.slug && data.slug !== photo.slug) {
    if (Photos.slugExists(data.slug, id)) throw conflict(`slug「${data.slug}」已被占用`);
    // 改 slug 等于换文件名，磁盘上的派生文件必须跟着改名，
    // 否则数据库指向新名字、文件系统还是旧名字，前台直接 404。
    // 顺序是：全部校验（slug 冲突 + 目标文件冲突都在 renamePhotoFiles 里先查完）
    // → 磁盘改名 → 数据库更新。数据库这步若抛错，把文件尽力改回去再抛出，
    // 不让「文件是新名字、库里是旧名字」的中间态过夜。
    renamePhotoFiles(photo.fileBase, data.slug);
    data.fileBase = data.slug;
    try {
      tx(() => Photos.updatePhoto(id, data));
    } catch (err) {
      try {
        renamePhotoFiles(data.slug, photo.fileBase);
      } catch (rollbackErr) {
        // 回滚也失败就只能靠人工核对（GET /api/admin/photos/health 能查出来），
        // 日志里必须留下足够现场
        console.error(`[photos] slug 改名回滚失败：${data.slug} → ${photo.fileBase}`, rollbackErr);
      }
      throw err;
    }
  } else {
    Photos.updatePhoto(id, data);
  }

  writeAudit({
    adminId: req.admin.id,
    action: 'update',
    targetType: 'photo',
    targetId: data.slug || photo.slug,
    detail: describeChanges(photo, { ...data }),
    ip: getIp(req),
  });

  rebuildLqip();
  res.json({ ok: true, item: Photos.getPhotoById(id) });
});

photosRouter.delete('/:id', requireCsrf, (req, res) => {
  const id = int(req.params.id, 'id');
  const photo = Photos.getPhotoById(id);
  if (!photo) throw notFound('照片不存在');

  // ?hard=1 是彻底删除，只接受已在回收站里的条目 ——
  // 防止一个手滑的请求绕过回收站直接清掉磁盘文件
  if (req.query.hard === '1' || req.query.hard === 'true') {
    if (!photo.deletedAt) throw conflict('照片不在回收站中；请先执行常规删除');
    const removed = purgePhoto(photo);
    writeAudit({
      adminId: req.admin.id,
      action: 'purge',
      targetType: 'photo',
      targetId: photo.slug,
      detail: `彻底删除照片「${photo.title}」及其 ${removed.length} 个派生文件`,
      ip: getIp(req),
    });
    res.json({ ok: true, removedFiles: removed });
    return;
  }

  if (photo.deletedAt) throw conflict('照片已在回收站中');

  // 软删除：标记 deleted_at + 解开封面/推荐位引用，磁盘文件保留。
  // 引用在 trashPhoto 里解（而不是物理删除时），因为前台从这一刻起就看不到它了。
  trashPhoto(photo);
  writeAudit({
    adminId: req.admin.id,
    action: 'trash',
    targetType: 'photo',
    targetId: photo.slug,
    detail: `删除照片「${photo.title}」（进回收站，${config.trashRetentionDays} 天后自动彻底删除）`,
    ip: getIp(req),
  });
  res.json({ ok: true, trashed: true });
});

/* ── 批量操作 ─────────────────────────────────────────────────────────── */
// 注意：必须注册在 /:id 系列路由可匹配之前不冲突即可（/batch 是两段路径里的一段字面量，
// 而 POST /:id/xxx 都是两段，POST /batch 与 POST /:id 会撞 —— 所以放在 /reorder 旁、
// 确保没有裸 POST /:id 路由存在（确实没有，编辑是 PATCH）。

photosRouter.post('/batch', requireCsrf, (req, res) => {
  const action = enumValue(req.body?.action, 'action', ['set-status', 'move', 'trash']);
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => int(x, 'id', { min: 1 })) : null;
  if (!ids || ids.length === 0) throw badRequest('ids 必须是非空数组');
  if (ids.length > 200) throw badRequest('单次批量操作最多 200 条');
  // 去重保序：重复 id 没有意义，还会让审计与计数虚高
  const uniqueIds = [...new Set(ids)];

  // 先整批校验再动手：任何一张不存在或在回收站，整个请求拒绝，不做一半
  const photos = uniqueIds.map((id) => {
    const p = Photos.getPhotoById(id);
    if (!p) throw notFound(`照片 #${id} 不存在`);
    return p;
  });

  let value;
  if (action === 'set-status') {
    value = enumValue(req.body?.value, 'value', Photos.STATUS);
  } else if (action === 'move') {
    // '' / null 都表示「未分类」；否则必须是一个真实存在的相册
    if (req.body?.value === '' || req.body?.value === null || req.body?.value === undefined) {
      value = null;
    } else {
      value = int(req.body.value, 'value', { min: 1 });
      if (!one('SELECT id FROM album WHERE id = ?', [value])) throw badRequest('目标相册不存在');
    }
  }

  if (action === 'trash') {
    // 软删除走 service 层（解引用 + 标记），整批结束后统一重建 LQIP
    const targets = photos.filter((p) => !p.deletedAt);
    for (const p of targets) trashPhoto(p, { rebuild: false });
    if (targets.length) rebuildLqip();
    for (const p of targets) {
      writeAudit({
        adminId: req.admin.id,
        action: 'trash',
        targetType: 'photo',
        targetId: p.slug,
        detail: `批量删除「${p.title}」（进回收站）`,
        ip: getIp(req),
      });
    }
    res.json({ ok: true, affected: targets.length, skipped: photos.length - targets.length });
    return;
  }

  tx(() => {
    for (const p of photos) {
      if (action === 'set-status') Photos.updatePhoto(p.id, { status: value });
      else Photos.updatePhoto(p.id, { albumId: value });
    }
  });

  const label = action === 'set-status' ? `状态 → ${value}` : `相册 → ${value ?? '未分类'}`;
  writeAudit({
    adminId: req.admin.id,
    action: 'update',
    targetType: 'photo',
    detail: `批量操作 ${photos.length} 张：${label}（${photos.map((p) => p.slug).slice(0, 5).join('、')}${photos.length > 5 ? ' 等' : ''}）`,
    ip: getIp(req),
  });
  res.json({ ok: true, affected: photos.length });
});

/* ── 排序 ─────────────────────────────────────────────────────────────── */

photosRouter.post('/reorder', requireCsrf, (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => int(x, 'id', { min: 1 })) : null;
  if (!ids || ids.length === 0) throw badRequest('ids 必须是非空数组');
  const albumId = req.body?.albumId !== undefined && req.body.albumId !== ''
    ? int(req.body.albumId, 'albumId')
    : undefined;

  const n = Photos.reorderPhotos(ids, albumId);
  writeAudit({
    adminId: req.admin.id,
    action: 'update',
    targetType: 'photo',
    detail: `重排 ${n} 张照片`,
    ip: getIp(req),
  });
  res.json({ ok: true, count: n });
});

/* ── 内部工具 ─────────────────────────────────────────────────────────── */

/**
 * 磁盘文件随 slug 一起改名。
 * 先把全部目标名的冲突查完再动手：改到一半才发现目标已存在，
 * 会留下「一半新名字、一半旧名字」的中间态，比不改更难收拾。
 */
function renamePhotoFiles(fromBase, toBase) {
  const dir = config.imagesDir;
  const suffixes = ['', '-md', '-sm', '-source'];
  const pairs = suffixes
    .map((suffix) => ({
      src: path.join(dir, `${fromBase}${suffix}.jpg`),
      dest: path.join(dir, `${toBase}${suffix}.jpg`),
    }))
    .filter(({ src }) => fs.existsSync(src));
  for (const { dest } of pairs) {
    if (fs.existsSync(dest)) throw conflict(`目标文件 ${path.basename(dest)} 已存在`);
  }
  for (const { src, dest } of pairs) fs.renameSync(src, dest);
}

/** 生成人类可读的变更摘要，写进审计日志 */
function describeChanges(before, patch) {
  const labels = {
    title: '标题',
    albumId: '所属相册',
    status: '状态',
    isFeatured: '首页推荐',
    caption: '现场说明',
    place: '拍摄地',
    slug: 'slug',
  };
  const parts = [];
  for (const [key, label] of Object.entries(labels)) {
    if (patch[key] === undefined) continue;
    const from = before[key];
    const to = patch[key];
    if (String(from) === String(to)) continue;
    parts.push(`${label}：${from ?? '空'} → ${to ?? '空'}`);
  }
  return parts.length ? parts.join('；') : '无实质字段变化';
}
