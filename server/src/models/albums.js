/**
 * 相册（分类）模型
 * ---------------------------------------------------------------------------
 * 前台导航的「人像 / 风景 / 街头 / 静物」就是这张表。
 * 删除相册不删照片 —— photo.album_id 会被置 NULL（ON DELETE SET NULL），
 * 照片退进「未分类」，管理员可以再指派。这条规则很重要：
 * 摄影站里误删一个分类不该连带毁掉几十张作品。
 */
import { all, one, run, lastId, tx } from '../db/index.js';

/** 前台用的形状：只暴露展示需要的字段 */
function toPublic(row) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    nameEn: row.name_en,
    description: row.description,
    seriesNo: row.series_no,
    period: row.period,
    note: row.note,
    sortOrder: row.sort_order,
    isVisible: !!row.is_visible,
    coverPhotoId: row.cover_photo_id,
    coverSlug: row.cover_slug || '',
    photoCount: row.photo_count ?? 0,
  };
}

const SELECT_BASE = `
  SELECT a.*,
         cp.slug AS cover_slug,
         (SELECT COUNT(*) FROM photo p
           WHERE p.album_id = a.id AND p.status = 'published' AND p.deleted_at IS NULL) AS photo_count
    FROM album a
    LEFT JOIN photo cp ON cp.id = a.cover_photo_id
`;

export function listAlbums({ includeHidden = true } = {}) {
  const sql = includeHidden
    ? `${SELECT_BASE} ORDER BY a.sort_order, a.id`
    : `${SELECT_BASE} WHERE a.is_visible = 1 ORDER BY a.sort_order, a.id`;
  return all(sql).map(toPublic);
}

/** 前台筛选栏用：只返回有已发布照片的可见相册 */
export function listAlbumsWithCounts() {
  return all(
    `${SELECT_BASE} WHERE a.is_visible = 1 ORDER BY a.sort_order, a.id`
  ).map(toPublic);
}

export function getAlbumBySlug(slug) {
  const row = one(`${SELECT_BASE} WHERE a.slug = ?`, [slug]);
  return row ? toPublic(row) : null;
}

export function getAlbumById(id) {
  const row = one(`${SELECT_BASE} WHERE a.id = ?`, [id]);
  return row ? toPublic(row) : null;
}

export function createAlbum(data) {
  const sortOrder =
    data.sortOrder ??
    (one('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM album')?.n ?? 0);

  const result = run(
    `INSERT INTO album (slug, name, name_en, description, series_no, period, note,
                        cover_photo_id, sort_order, is_visible)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      data.slug,
      data.name,
      data.nameEn || '',
      data.description || '',
      data.seriesNo || '',
      data.period || '',
      data.note || '',
      data.coverPhotoId ?? null,
      sortOrder,
      data.isVisible === false ? 0 : 1,
    ]
  );
  return lastId(result);
}

export function updateAlbum(id, data) {
  const fields = [];
  const params = [];
  const map = {
    slug: 'slug',
    name: 'name',
    nameEn: 'name_en',
    description: 'description',
    seriesNo: 'series_no',
    period: 'period',
    note: 'note',
    coverPhotoId: 'cover_photo_id',
    sortOrder: 'sort_order',
  };

  for (const [key, column] of Object.entries(map)) {
    if (data[key] === undefined) continue;
    fields.push(`${column} = ?`);
    params.push(data[key]);
  }
  if (data.isVisible !== undefined) {
    fields.push('is_visible = ?');
    params.push(data.isVisible ? 1 : 0);
  }
  if (fields.length === 0) return 0;

  fields.push(`updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`);
  params.push(id);
  return run(`UPDATE album SET ${fields.join(', ')} WHERE id = ?`, params).changes;
}

export function deleteAlbum(id) {
  return run('DELETE FROM album WHERE id = ?', [id]).changes;
}

/** 按给定顺序重排（后台拖拽排序） */
export function reorderAlbums(ids) {
  return tx(() => {
    ids.forEach((id, index) => {
      run('UPDATE album SET sort_order = ? WHERE id = ?', [index, id]);
    });
    return ids.length;
  });
}

export function countPhotosInAlbum(albumId) {
  return one(
    `SELECT COUNT(*) AS n FROM photo WHERE album_id = ? AND status = 'published' AND deleted_at IS NULL`,
    [albumId]
  )?.n ?? 0;
}
