/**
 * 关于页的结构化内容：器材清单 + 履历时间线
 * ---------------------------------------------------------------------------
 * 这两块都是「有序的行列表」，做成独立的表而不是塞进 setting 的 JSON 里：
 *   · 可以单独增删改某一行，不用整块覆盖
 *   · 排序是数据库层面的事，不用在应用层维护数组顺序
 */
import { all, one, run, lastId, tx } from '../db/index.js';

/* ── 器材 ─────────────────────────────────────────────────────────────── */

export function listGear() {
  return all('SELECT id, role, detail, sort_order FROM gear ORDER BY sort_order, id').map((r) => ({
    id: r.id,
    role: r.role,
    detail: r.detail,
    sortOrder: r.sort_order,
  }));
}

export function createGear(data) {
  const sortOrder =
    data.sortOrder ?? (one('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM gear')?.n ?? 0);
  return lastId(
    run('INSERT INTO gear (role, detail, sort_order) VALUES (?, ?, ?)', [
      data.role,
      data.detail,
      sortOrder,
    ])
  );
}

export function updateGear(id, data) {
  const fields = [];
  const params = [];
  if (data.role !== undefined) {
    fields.push('role = ?');
    params.push(data.role);
  }
  if (data.detail !== undefined) {
    fields.push('detail = ?');
    params.push(data.detail);
  }
  if (data.sortOrder !== undefined) {
    fields.push('sort_order = ?');
    params.push(data.sortOrder);
  }
  if (!fields.length) return 0;
  params.push(id);
  return run(`UPDATE gear SET ${fields.join(', ')} WHERE id = ?`, params).changes;
}

export function deleteGear(id) {
  return run('DELETE FROM gear WHERE id = ?', [id]).changes;
}

export function reorderGear(ids) {
  return tx(() => {
    ids.forEach((id, i) => run('UPDATE gear SET sort_order = ? WHERE id = ?', [i, id]));
    return ids.length;
  });
}

/* ── 履历 ─────────────────────────────────────────────────────────────── */

export function listMilestones() {
  return all(
    'SELECT id, year, title, detail, sort_order FROM milestone ORDER BY sort_order, id DESC'
  ).map((r) => ({
    id: r.id,
    year: r.year,
    title: r.title,
    detail: r.detail,
    sortOrder: r.sort_order,
  }));
}

export function createMilestone(data) {
  const sortOrder =
    data.sortOrder ??
    (one('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM milestone')?.n ?? 0);
  return lastId(
    run('INSERT INTO milestone (year, title, detail, sort_order) VALUES (?, ?, ?, ?)', [
      data.year,
      data.title,
      data.detail || '',
      sortOrder,
    ])
  );
}

export function updateMilestone(id, data) {
  const fields = [];
  const params = [];
  if (data.year !== undefined) {
    fields.push('year = ?');
    params.push(data.year);
  }
  if (data.title !== undefined) {
    fields.push('title = ?');
    params.push(data.title);
  }
  if (data.detail !== undefined) {
    fields.push('detail = ?');
    params.push(data.detail);
  }
  if (data.sortOrder !== undefined) {
    fields.push('sort_order = ?');
    params.push(data.sortOrder);
  }
  if (!fields.length) return 0;
  params.push(id);
  return run(`UPDATE milestone SET ${fields.join(', ')} WHERE id = ?`, params).changes;
}

export function deleteMilestone(id) {
  return run('DELETE FROM milestone WHERE id = ?', [id]).changes;
}

export function reorderMilestones(ids) {
  return tx(() => {
    ids.forEach((id, i) => run('UPDATE milestone SET sort_order = ? WHERE id = ?', [i, id]));
    return ids.length;
  });
}
