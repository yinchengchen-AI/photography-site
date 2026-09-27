/**
 * 拍摄手记管理路由
 * ---------------------------------------------------------------------------
 * GET    /api/admin/posts
 * GET    /api/admin/posts/trash            回收站列表
 * GET    /api/admin/posts/:id
 * POST   /api/admin/posts
 * PATCH  /api/admin/posts/:id
 * DELETE /api/admin/posts/:id              软删除（进回收站）
 * DELETE /api/admin/posts/:id?hard=1       彻底删除（仅限回收站条目）
 * POST   /api/admin/posts/:id/restore      从回收站恢复
 * GET    /api/admin/posts/meta/tags        全部标签（含使用次数）
 */
import express from 'express';
import { all, one } from '../../db/index.js';
import { config } from '../../config.js';
import * as Posts from '../../models/posts.js';
import { trashPost, restorePost, purgePost } from '../../services/trash.js';
import { writeAudit } from '../../lib/audit.js';
import {
  badRequest,
  notFound,
  conflict,
  str,
  optionalStr,
  int,
  bool,
  slug,
  slugify,
  enumValue,
  tagList,
  safeMarkdown,
} from '../../lib/validate.js';
import { requireAuth, requireCsrf, getIp } from '../../middleware/auth.js';

export const postsRouter = express.Router();
postsRouter.use(requireAuth);

/* ── 列表 ─────────────────────────────────────────────────────────────── */

postsRouter.get('/', (req, res) => {
  const status = req.query.status ? enumValue(req.query.status, 'status', [...Posts.POST_STATUS, 'all']) : null;
  const limit = int(req.query.limit, 'limit', { min: 1, max: 300, fallback: 100 });

  // 与照片列表同一套约定：offset 与 page 二选一，都传时以 offset 为准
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
    status: status === 'all' ? null : status,
    category: req.query.category ? String(req.query.category).slice(0, 24) : null,
    search: String(req.query.search || '').slice(0, 80),
    limit,
    offset,
  };

  const total = Posts.countPosts(filters);
  res.json({
    ok: true,
    items: Posts.listPosts(filters),
    total,
    page: Math.floor(offset / limit) + 1,
    totalPages: Math.max(1, Math.ceil(total / limit)),
    stats: Posts.postStats(),
    categories: listCategories(),
  });
});

postsRouter.get('/meta/tags', (_req, res) => {
  res.json({
    ok: true,
    items: all(
      `SELECT t.name, COUNT(pt.post_id) AS uses
         FROM tag t LEFT JOIN post_tag pt ON pt.tag_id = t.id
        GROUP BY t.id ORDER BY uses DESC, t.name`
    ),
  });
});

// /trash 必须注册在 /:id 之前，否则 "trash" 会被当成 id 参数解析
postsRouter.get('/trash', (req, res) => {
  const limit = int(req.query.limit, 'limit', { min: 1, max: 200, fallback: 60 });
  const offset = int(req.query.offset, 'offset', { min: 0, fallback: 0 });
  res.json({
    ok: true,
    items: Posts.listTrashedPosts({ limit, offset }),
    total: Posts.countTrashedPosts(),
    retentionDays: config.trashRetentionDays,
  });
});

postsRouter.post('/:id/restore', requireCsrf, (req, res) => {
  const id = int(req.params.id, 'id');
  const post = Posts.getPostById(id);
  if (!post || !post.deletedAt) throw notFound('回收站中没有这篇手记');

  restorePost(post);
  writeAudit({
    adminId: req.admin.id,
    action: 'restore',
    targetType: 'post',
    targetId: post.slug,
    detail: `从回收站恢复手记「${post.title}」`,
    ip: getIp(req),
  });
  res.json({ ok: true, item: Posts.getPostById(id) });
});

postsRouter.get('/:id', (req, res) => {
  const post = Posts.getPostById(int(req.params.id, 'id'));
  if (!post) throw notFound('手记不存在');
  res.json({ ok: true, item: post });
});

/* ── 写入 ─────────────────────────────────────────────────────────────── */

function parseBody(body) {
  const out = {};

  if (body.slug !== undefined && body.slug !== '') out.slug = slug(body.slug, 'slug');
  if (body.title !== undefined) out.title = str(body.title, '标题', { min: 1, max: 120 });
  if (body.standfirst !== undefined) out.standfirst = optionalStr(body.standfirst, '导语', { max: 400 });
  if (body.bodyMd !== undefined) out.bodyMd = safeMarkdown(body.bodyMd);
  if (body.category !== undefined) out.category = optionalStr(body.category, '分类', { max: 24 });
  if (body.readingTime !== undefined) out.readingTime = int(body.readingTime, '阅读时长', { min: 0, max: 600 });
  if (body.coverPhotoId !== undefined) {
    out.coverPhotoId = body.coverPhotoId === '' || body.coverPhotoId === null
      ? null
      : int(body.coverPhotoId, 'coverPhotoId', { min: 1 });
  }
  if (body.isFeatured !== undefined) out.isFeatured = bool(body.isFeatured);
  if (body.tags !== undefined) out.tags = tagList(body.tags);

  if (body.status !== undefined) {
    out.status = enumValue(body.status, 'status', Posts.POST_STATUS);
  }

  // 阅读时长没填就按中文阅读速度估一个（350 字/分钟）
  if (out.readingTime === undefined && out.bodyMd) {
    out.readingTime = Math.max(1, Math.round(out.bodyMd.replace(/\s/g, '').length / 350));
  }

  return out;
}

postsRouter.post('/', requireCsrf, (req, res) => {
  const data = parseBody(req.body);
  if (!data.title) throw badRequest('标题必填');

  const base = data.slug || slugify(data.title, 'post');
  let finalSlug = base;
  let n = 2;
  while (Posts.postSlugExists(finalSlug)) finalSlug = `${base}-${n++}`;

  if (data.coverPhotoId) {
    if (!one('SELECT id FROM photo WHERE id = ? AND deleted_at IS NULL', [data.coverPhotoId])) {
      throw badRequest('封面照片不存在');
    }
  }

  const status = data.status || 'draft';
  const id = Posts.createPost({
    ...data,
    slug: finalSlug,
    status,
    publishedAt: Posts.resolvePublishedAt(status, null),
  });

  writeAudit({
    adminId: req.admin.id,
    action: 'create',
    targetType: 'post',
    targetId: finalSlug,
    detail: `新建手记「${data.title}」（${status}）`,
    ip: getIp(req),
  });
  res.status(201).json({ ok: true, item: Posts.getPostById(id) });
});

postsRouter.patch('/:id', requireCsrf, (req, res) => {
  const id = int(req.params.id, 'id');
  const post = Posts.getPostById(id);
  if (!post) throw notFound('手记不存在');

  const data = parseBody(req.body);

  if (data.slug && data.slug !== post.slug) {
    if (Posts.postSlugExists(data.slug, id)) throw conflict(`slug「${data.slug}」已被占用`);
  }
  if (data.coverPhotoId) {
    if (!one('SELECT id FROM photo WHERE id = ? AND deleted_at IS NULL', [data.coverPhotoId])) {
      throw badRequest('封面照片不存在');
    }
  }

  // 状态流转时补上发布时间：草稿转已发布必须有 published_at，否则前台排序会乱
  const nextStatus = data.status || post.status;
  if (data.status && data.status !== post.status) {
    data.publishedAt = Posts.resolvePublishedAt(data.status, post.publishedAt);
  } else if (!post.publishedAt && nextStatus === 'published') {
    data.publishedAt = Posts.resolvePublishedAt('published', null);
  }

  Posts.updatePost(id, data);
  writeAudit({
    adminId: req.admin.id,
    action: 'update',
    targetType: 'post',
    targetId: data.slug || post.slug,
    detail: data.status && data.status !== post.status
      ? `状态：${post.status} → ${data.status}`
      : '更新手记内容',
    ip: getIp(req),
  });
  res.json({ ok: true, item: Posts.getPostById(id) });
});

postsRouter.delete('/:id', requireCsrf, (req, res) => {
  const id = int(req.params.id, 'id');
  const post = Posts.getPostById(id);
  if (!post) throw notFound('手记不存在');

  // ?hard=1 彻底删除，只接受已在回收站里的条目（与照片同一条约）
  if (req.query.hard === '1' || req.query.hard === 'true') {
    if (!post.deletedAt) throw conflict('手记不在回收站中；请先执行常规删除');
    purgePost(post);
    writeAudit({
      adminId: req.admin.id,
      action: 'purge',
      targetType: 'post',
      targetId: post.slug,
      detail: `彻底删除手记「${post.title}」`,
      ip: getIp(req),
    });
    res.json({ ok: true });
    return;
  }

  if (post.deletedAt) throw conflict('手记已在回收站中');

  // 软删除：标签关联保留（post_tag 行不动），恢复时标签原样回来；
  // 彻底删除时才由外键 CASCADE + pruneTags 清理
  trashPost(post);
  writeAudit({
    adminId: req.admin.id,
    action: 'trash',
    targetType: 'post',
    targetId: post.slug,
    detail: `删除手记「${post.title}」（进回收站，${config.trashRetentionDays} 天后自动彻底删除）`,
    ip: getIp(req),
  });
  res.json({ ok: true, trashed: true });
});

/* ── 内部工具 ─────────────────────────────────────────────────────────── */

function listCategories() {
  return all(
    `SELECT category AS name, COUNT(*) AS n FROM post
      WHERE category != '' AND deleted_at IS NULL GROUP BY category ORDER BY n DESC`
  );
}
