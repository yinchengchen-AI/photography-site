/**
 * 拍摄手记模型
 * ---------------------------------------------------------------------------
 * 正文存 Markdown 源文而不是 HTML：
 *   · 排版规则改动时，历史文章自动跟着变（存 HTML 就得批量重刷）
 *   · 导出、备份、迁移都只依赖一种纯文本格式
 *   · 渲染时的转义由渲染函数统一负责，管理员误贴 HTML 也不会把页面搞崩
 */
import { all, one, run, lastId, scalar, tx } from '../db/index.js';

export const POST_STATUS = ['draft', 'published', 'archived'];

function toPublic(row) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    standfirst: row.standfirst,
    bodyMd: row.body_md,
    coverPhotoId: row.cover_photo_id,
    coverSlug: row.cover_slug || '',
    category: row.category,
    readingTime: row.reading_time,
    status: row.status,
    isFeatured: !!row.is_featured,
    publishedAt: row.published_at,
    deletedAt: row.deleted_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    tags: row.tag_names ? String(row.tag_names).split('\u001f').filter(Boolean) : [],
  };
}

/**
 * 标签用 group_concat 一次取回，避免 N+1 查询。
 * 分隔符用 \u001f（单元分隔符）而不是逗号 —— 标签本身可能含逗号。
 */
const SELECT_BASE = `
  SELECT p.*,
         cp.slug AS cover_slug,
         (SELECT group_concat(t.name, char(31))
            FROM post_tag pt JOIN tag t ON t.id = pt.tag_id
           WHERE pt.post_id = p.id) AS tag_names
    FROM post p
    LEFT JOIN photo cp ON cp.id = p.cover_photo_id
`;

export function listPosts({
  status = null,
  category = null,
  featured = undefined,
  search = '',
  limit = 100,
  offset = 0,
} = {}) {
  // 回收站条目对常规查询不可见；查回收站走 listTrashedPosts
  const where = ['p.deleted_at IS NULL'];
  const params = [];

  if (status) {
    where.push('p.status = ?');
    params.push(status);
  }
  if (category) {
    where.push('p.category = ?');
    params.push(category);
  }
  if (featured !== undefined) {
    where.push('p.is_featured = ?');
    params.push(featured ? 1 : 0);
  }
  if (search) {
    where.push('(p.title LIKE ? OR p.standfirst LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  const sql = `${SELECT_BASE}
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY COALESCE(p.published_at, p.created_at) DESC, p.id DESC
    LIMIT ? OFFSET ?`;

  params.push(Math.min(Math.max(Number(limit) || 100, 1), 300), Math.max(Number(offset) || 0, 0));
  return all(sql, params).map(toPublic);
}

/** 与 listPosts 同条件的总数，给后台分页用（不含 limit/offset） */
export function countPosts({ status = null, category = null, search = '' } = {}) {
  const where = ['p.deleted_at IS NULL'];
  const params = [];
  if (status) {
    where.push('p.status = ?');
    params.push(status);
  }
  if (category) {
    where.push('p.category = ?');
    params.push(category);
  }
  if (search) {
    where.push('(p.title LIKE ? OR p.standfirst LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }
  return scalar(`SELECT COUNT(*) FROM post p WHERE ${where.join(' AND ')}`, params) || 0;
}

/** 前台列表：已发布，头条在前 */
export function listPublishedPosts(limit = 30) {
  return listPosts({ status: 'published', limit });
}

export function listPublishedByCategory(category, limit = 50) {
  return listPosts({ status: 'published', category, limit });
}

/** 前台：上/下篇导航（回收站条目不参与） */
export function neighbours(post) {
  const anchor = post.publishedAt || post.createdAt;
  const prev = one(
    `${SELECT_BASE}
      WHERE p.status = 'published' AND p.deleted_at IS NULL AND p.id != ?
        AND COALESCE(p.published_at, p.created_at) > ?
      ORDER BY COALESCE(p.published_at, p.created_at) ASC LIMIT 1`,
    [post.id, anchor]
  );
  const next = one(
    `${SELECT_BASE}
      WHERE p.status = 'published' AND p.deleted_at IS NULL AND p.id != ?
        AND COALESCE(p.published_at, p.created_at) < ?
      ORDER BY COALESCE(p.published_at, p.created_at) DESC LIMIT 1`,
    [post.id, anchor]
  );
  return {
    prev: prev ? toPublic(prev) : null,
    next: next ? toPublic(next) : null,
  };
}

export function getPostById(id) {
  const row = one(`${SELECT_BASE} WHERE p.id = ?`, [id]);
  return row ? toPublic(row) : null;
}

/** 按 slug 取单篇。前台专用（后台一律走 id）：回收站条目对外等于不存在。 */
export function getPostBySlug(slug) {
  const row = one(`${SELECT_BASE} WHERE p.slug = ? AND p.deleted_at IS NULL`, [slug]);
  return row ? toPublic(row) : null;
}

export function postSlugExists(slug, exceptId = null) {
  const row = exceptId
    ? one('SELECT id FROM post WHERE slug = ? AND id != ?', [slug, exceptId])
    : one('SELECT id FROM post WHERE slug = ?', [slug]);
  return !!row;
}

export function postStats() {
  const byStatus = all('SELECT status, COUNT(*) AS n FROM post WHERE deleted_at IS NULL GROUP BY status');
  const stats = { draft: 0, published: 0, archived: 0 };
  for (const r of byStatus) stats[r.status] = r.n;
  stats.total = Object.values(stats).reduce((a, b) => a + b, 0);
  stats.trashed = one('SELECT COUNT(*) AS n FROM post WHERE deleted_at IS NOT NULL')?.n ?? 0;
  return stats;
}

/* ── 回收站 ───────────────────────────────────────────────────────────── */

/** 回收站列表：最近删除的在前 */
export function listTrashedPosts({ limit = 60, offset = 0 } = {}) {
  const sql = `${SELECT_BASE}
    WHERE p.deleted_at IS NOT NULL
    ORDER BY p.deleted_at DESC, p.id DESC LIMIT ? OFFSET ?`;
  return all(sql, [
    Math.min(Math.max(Number(limit) || 60, 1), 300),
    Math.max(Number(offset) || 0, 0),
  ]).map(toPublic);
}

export function countTrashedPosts() {
  return one('SELECT COUNT(*) AS n FROM post WHERE deleted_at IS NOT NULL')?.n ?? 0;
}

/** 置/清软删除标记。value 为 ISO 字符串（删除）或 null（恢复） */
export function setPostDeletedAt(id, value) {
  return run(
    `UPDATE post SET deleted_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [value, id]
  ).changes;
}

/** 定时清理用：删除时间早于 beforeIso 的回收站条目 */
export function listExpiredTrashedPosts(beforeIso) {
  return all(
    `SELECT id, slug, title FROM post
      WHERE deleted_at IS NOT NULL AND deleted_at < ? ORDER BY deleted_at`,
    [beforeIso]
  );
}

/* ── 写入 ─────────────────────────────────────────────────────────────── */

const COLUMNS = [
  ['slug', 'slug'],
  ['title', 'title'],
  ['standfirst', 'standfirst'],
  ['bodyMd', 'body_md'],
  ['coverPhotoId', 'cover_photo_id'],
  ['category', 'category'],
  ['readingTime', 'reading_time'],
  ['status', 'status'],
  ['publishedAt', 'published_at'],
];

export function createPost(data) {
  const fields = COLUMNS.filter(([k]) => data[k] !== undefined);
  const columns = fields.map(([, c]) => c);
  const values = fields.map(([k]) => data[k]);
  columns.push('is_featured');
  values.push(data.isFeatured ? 1 : 0);

  const id = lastId(
    run(
      `INSERT INTO post (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      values
    )
  );
  if (data.tags) setTags(id, data.tags);
  return id;
}

export function updatePost(id, data) {
  const fields = [];
  const params = [];

  for (const [key, column] of COLUMNS) {
    if (data[key] === undefined) continue;
    fields.push(`${column} = ?`);
    params.push(data[key]);
  }
  if (data.isFeatured !== undefined) {
    fields.push('is_featured = ?');
    params.push(data.isFeatured ? 1 : 0);
  }
  if (fields.length) {
    fields.push(`updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
    params.push(id);
    run(`UPDATE post SET ${fields.join(', ')} WHERE id = ?`, params);
  }
  if (data.tags !== undefined) setTags(id, data.tags);
  return fields.length || data.tags !== undefined ? 1 : 0;
}

export function deletePost(id) {
  return run('DELETE FROM post WHERE id = ?', [id]).changes;
}

/** 全量替换标签。用「先删后插」而不是 diff —— 标签最多几个，简单可靠。 */
export function setTags(postId, names) {
  return tx(() => {
    run('DELETE FROM post_tag WHERE post_id = ?', [postId]);
    for (const name of names) {
      run('INSERT OR IGNORE INTO tag (name) VALUES (?)', [name]);
      const tag = one('SELECT id FROM tag WHERE name = ?', [name]);
      if (tag) run('INSERT OR IGNORE INTO post_tag (post_id, tag_id) VALUES (?, ?)', [postId, tag.id]);
    }
    return names.length;
  });
}

/** 清理没有任何文章引用的标签，避免标签表里堆一堆孤儿 */
export function pruneTags() {
  return run(
    'DELETE FROM tag WHERE id NOT IN (SELECT DISTINCT tag_id FROM post_tag)'
  ).changes;
}

/** 按发布状态自动决定 published_at */
export function resolvePublishedAt(status, provided) {
  if (status !== 'published') return provided ?? null;
  return provided || new Date().toISOString();
}
