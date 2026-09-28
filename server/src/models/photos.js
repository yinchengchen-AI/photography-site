/**
 * 照片模型
 * ---------------------------------------------------------------------------
 * 磁盘文件由 slug（= file_base）推导，数据库只存元数据。这条约定的好处：
 *   · 备份时把 assets/images 和 cms.sqlite 一起拷走就是完整的一份
 *   · 前台渲染不需要查文件系统
 *   · 换图 = 换 slug，天然版本化
 */
import { all, one, run, lastId, tx } from '../db/index.js';

const STATUS = ['draft', 'published', 'archived'];

function toPublic(row) {
  return {
    id: row.id,
    slug: row.slug,
    albumId: row.album_id,
    albumSlug: row.album_slug || '',
    albumName: row.album_name || '',
    title: row.title,
    caption: row.caption,
    altText: row.alt_text,
    camera: row.camera,
    lens: row.lens,
    focal: row.focal,
    aperture: row.aperture,
    shutter: row.shutter,
    iso: row.iso,
    shotDate: row.shot_date,
    place: row.place,
    fileBase: row.file_base || row.slug,
    width: row.width,
    height: row.height,
    aspect: row.aspect,
    bytesFull: row.bytes_full,
    lqip: row.lqip,
    isFeatured: !!row.is_featured,
    seriesNo: row.series_no,
    sortOrder: row.sort_order,
    status: row.status,
    deletedAt: row.deleted_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT_BASE = `
  SELECT p.*, al.slug AS album_slug, al.name AS album_name
    FROM photo p
    LEFT JOIN album al ON al.id = p.album_id
`;

/* ── 查询 ─────────────────────────────────────────────────────────────── */

/**
 * 通用列表查询。后台与前台共用，靠 status 参数区分：
 *   前台永远传 status: 'published'；后台传 null 表示全部。
 * 软删除（deleted_at）在模型层统一过滤：回收站条目对任何常规查询都不可见，
 * 前台路由因此零改动；要查回收站只能走 listTrashedPhotos。
 */
export function listPhotos({
  status = null,
  albumId = undefined,
  albumSlug = undefined,
  featured = undefined,
  search = '',
  limit = 200,
  offset = 0,
  orderBy = 'sort',
} = {}) {
  const where = ['p.deleted_at IS NULL'];
  const params = [];

  if (status) {
    where.push('p.status = ?');
    params.push(status);
  }
  if (albumId !== undefined && albumId !== null) {
    where.push('p.album_id = ?');
    params.push(albumId);
  }
  if (albumSlug) {
    where.push('al.slug = ?');
    params.push(albumSlug);
  }
  if (featured !== undefined) {
    where.push('p.is_featured = ?');
    params.push(featured ? 1 : 0);
  }
  if (search) {
    where.push('(p.title LIKE ? OR p.slug LIKE ? OR p.place LIKE ? OR p.camera LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like, like);
  }

  const order =
    orderBy === 'newest'
      ? 'p.created_at DESC, p.id DESC'
      : 'p.sort_order, p.id';

  const sql = `${SELECT_BASE}
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY ${order} LIMIT ? OFFSET ?`;

  params.push(Math.min(Math.max(Number(limit) || 200, 1), 500), Math.max(Number(offset) || 0, 0));

  return all(sql, params).map(toPublic);
}

export function countPhotos({ status = null, albumId = undefined, search = '' } = {}) {
  const where = ['deleted_at IS NULL'];
  const params = [];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (albumId !== undefined && albumId !== null) {
    where.push('album_id = ?');
    params.push(albumId);
  }
  if (search) {
    where.push('(title LIKE ? OR slug LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }
  const sql = `SELECT COUNT(*) AS n FROM photo ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
  return one(sql, params)?.n ?? 0;
}

export function getPhotoById(id) {
  const row = one(`${SELECT_BASE} WHERE p.id = ?`, [id]);
  return row ? toPublic(row) : null;
}

/**
 * 按 slug 取单张。事实上是前台专用（后台一律走 id 查询，见回收站/编辑路由）：
 * 回收站条目对外等于不存在，所以这里直接过滤 deleted_at。
 */
export function getPhotoBySlug(slug) {
  const row = one(`${SELECT_BASE} WHERE p.slug = ? AND p.deleted_at IS NULL`, [slug]);
  return row ? toPublic(row) : null;
}

/** 前台：某相册的已发布照片（画廊页） */
export function listPublishedByAlbum(albumSlug, limit = 200) {
  return listPhotos({ status: 'published', albumSlug, limit });
}

/** 前台：首页横向胶片条 */
export function listFeatured(limit = 8) {
  return listPhotos({ status: 'published', featured: true, limit });
}

/** 前台：按顺序取若干张作为封面 / 首屏主视觉 */
export function listHeroPhotos(limit = 1) {
  return listPhotos({ status: 'published', featured: true, limit: 1, orderBy: 'sort' });
}

/** LQIP 重建用：全部已发布照片的 slug 与占位图（回收站里的不算 —— 它们前台不可见） */
export function listForLqip() {
  return all(
    `SELECT slug, width, height, lqip FROM photo
      WHERE status = 'published' AND deleted_at IS NULL AND lqip != '' ORDER BY sort_order, id`
  );
}

/** 已发布作品的拍摄年份区间（画廊页眉展示用），无数据返回 null */
export function publishedYearRange() {
  const row = one(
    `SELECT MIN(substr(shot_date, 1, 4)) AS y0, MAX(substr(shot_date, 1, 4)) AS y1
       FROM photo
      WHERE status = 'published' AND deleted_at IS NULL AND shot_date != ''`
  );
  if (!row?.y0) return null;
  return { min: row.y0, max: row.y1 };
}

/** 后台首页统计（不含回收站；回收站单独计数） */
export function photoStats() {
  const byStatus = all('SELECT status, COUNT(*) AS n FROM photo WHERE deleted_at IS NULL GROUP BY status');
  const stats = { draft: 0, published: 0, archived: 0 };
  for (const r of byStatus) stats[r.status] = r.n;
  stats.total = Object.values(stats).reduce((a, b) => a + b, 0);
  stats.featured = one('SELECT COUNT(*) AS n FROM photo WHERE is_featured = 1 AND deleted_at IS NULL')?.n ?? 0;
  stats.trashed = one('SELECT COUNT(*) AS n FROM photo WHERE deleted_at IS NOT NULL')?.n ?? 0;
  return stats;
}

/** 分类型计数，给画廊筛选栏的角标用 */
export function countsByAlbum() {
  const rows = all(
    `SELECT al.slug, COUNT(p.id) AS n
       FROM album al
       LEFT JOIN photo p ON p.album_id = al.id AND p.status = 'published' AND p.deleted_at IS NULL
      GROUP BY al.id`
  );
  const map = {};
  for (const r of rows) map[r.slug] = r.n;
  return map;
}

/* ── 回收站 ───────────────────────────────────────────────────────────── */

/** 回收站列表：最近删除的在前 */
export function listTrashedPhotos({ limit = 60, offset = 0 } = {}) {
  const sql = `${SELECT_BASE}
    WHERE p.deleted_at IS NOT NULL
    ORDER BY p.deleted_at DESC, p.id DESC LIMIT ? OFFSET ?`;
  return all(sql, [
    Math.min(Math.max(Number(limit) || 60, 1), 500),
    Math.max(Number(offset) || 0, 0),
  ]).map(toPublic);
}

export function countTrashedPhotos() {
  return one('SELECT COUNT(*) AS n FROM photo WHERE deleted_at IS NOT NULL')?.n ?? 0;
}

/** 置/清软删除标记。value 为 ISO 字符串（删除）或 null（恢复） */
export function setPhotoDeletedAt(id, value) {
  return run(
    `UPDATE photo SET deleted_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id = ?`,
    [value, id]
  ).changes;
}

/**
 * 软删除时同步解开全部引用：相册/手记封面置空、撤下首页推荐位。
 * 恢复时这些引用不自动还原 —— 解绑是删除那一刻就生效的事实，
 * 悄悄还原反而会让「封面又指回一张图」这种事在用户不知情时发生。
 * 注意：本函数不自带事务，事务边界由调用方决定（node:sqlite 不支持嵌套事务）。
 */
export function clearPhotoRefs(id) {
  run('UPDATE album SET cover_photo_id = NULL WHERE cover_photo_id = ?', [id]);
  run('UPDATE post SET cover_photo_id = NULL WHERE cover_photo_id = ?', [id]);
  run('UPDATE photo SET is_featured = 0 WHERE id = ?', [id]);
}

/** 定时清理用：删除时间早于 beforeIso 的回收站条目 */
export function listExpiredTrashedPhotos(beforeIso) {
  return all(
    `SELECT id, slug, title, file_base FROM photo
      WHERE deleted_at IS NOT NULL AND deleted_at < ? ORDER BY deleted_at`,
    [beforeIso]
  );
}

/* ── 写入 ─────────────────────────────────────────────────────────────── */

export function slugExists(slug, exceptId = null) {
  const row = exceptId
    ? one('SELECT id FROM photo WHERE slug = ? AND id != ?', [slug, exceptId])
    : one('SELECT id FROM photo WHERE slug = ?', [slug]);
  return !!row;
}

export function nextSortOrder(albumId) {
  const row = albumId
    ? one('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM photo WHERE album_id = ?', [albumId])
    : one('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM photo');
  return row?.n ?? 0;
}

const COLUMNS = [
  ['slug', 'slug'],
  ['albumId', 'album_id'],
  ['title', 'title'],
  ['caption', 'caption'],
  ['altText', 'alt_text'],
  ['camera', 'camera'],
  ['lens', 'lens'],
  ['focal', 'focal'],
  ['aperture', 'aperture'],
  ['shutter', 'shutter'],
  ['iso', 'iso'],
  ['shotDate', 'shot_date'],
  ['place', 'place'],
  ['fileBase', 'file_base'],
  ['width', 'width'],
  ['height', 'height'],
  ['aspect', 'aspect'],
  ['bytesFull', 'bytes_full'],
  ['lqip', 'lqip'],
  ['seriesNo', 'series_no'],
  ['sortOrder', 'sort_order'],
  ['status', 'status'],
];

export function createPhoto(data) {
  const fields = COLUMNS.filter(([k]) => data[k] !== undefined);
  const columns = fields.map(([, c]) => c);
  const values = fields.map(([k]) => data[k]);
  columns.push('is_featured');
  values.push(data.isFeatured ? 1 : 0);

  const placeholders = columns.map(() => '?').join(', ');
  const result = run(
    `INSERT INTO photo (${columns.join(', ')}) VALUES (${placeholders})`,
    values
  );
  return lastId(result);
}

export function updatePhoto(id, data) {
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
  if (fields.length === 0) return 0;

  fields.push(`updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
  params.push(id);
  return run(`UPDATE photo SET ${fields.join(', ')} WHERE id = ?`, params).changes;
}

export function deletePhoto(id) {
  return run('DELETE FROM photo WHERE id = ?', [id]).changes;
}

/** 排序时同步更新所属相册（拖拽到别的系列） */
export function reorderPhotos(ids, albumId = undefined) {
  return tx(() => {
    ids.forEach((id, index) => {
      if (albumId === undefined) {
        run('UPDATE photo SET sort_order = ? WHERE id = ?', [index, id]);
      } else {
        run('UPDATE photo SET sort_order = ?, album_id = ? WHERE id = ?', [index, albumId, id]);
      }
    });
    return ids.length;
  });
}

export function isValidStatus(value) {
  return STATUS.includes(value);
}

export { STATUS, toPublic };
