/**
 * 回收站（软删除）业务动作
 * ---------------------------------------------------------------------------
 * 为什么单独一个 service 而不是散在路由里：
 *   「软删除 / 恢复 / 彻底删除 / 到期清理」四个动作要被两处调用 ——
 *   后台路由（人点按钮）和 index.js 的定时维护任务（到期自动清理）。
 *   动作里的顺序与事务边界（先解引用再标记、先删行再删文件）必须只有一份，
 *   否则两条调用路径迟早走岔。
 *
 * 顺序约定（与 routes/admin/photos.js 原物理删除一致）：
 *   彻底删除 = 先删数据库行，再删磁盘文件。反过来会留下「库里指向空文件」
 *   的中间态，比「文件还在、记录没了」更难修（后者至少能被体检发现）。
 */
import { tx } from '../db/index.js';
import { config } from '../config.js';
import * as Photos from '../models/photos.js';
import * as Posts from '../models/posts.js';
import { removePhotoFiles } from './imaging.js';
import { rebuildLqip } from './rebuild.js';
import { writeAudit } from '../lib/audit.js';

/* ── 照片 ─────────────────────────────────────────────────────────────── */

/**
 * 软删除：标记 deleted_at + 解开全部引用（封面/推荐位），磁盘文件保留。
 * 批量场景传 { rebuild: false }，由调用方在整批结束后统一 rebuildLqip，
 * 避免 20 张图重建 20 次样式表。
 */
export function trashPhoto(photo, { rebuild = true } = {}) {
  tx(() => {
    Photos.setPhotoDeletedAt(photo.id, new Date().toISOString());
    Photos.clearPhotoRefs(photo.id);
  });
  if (rebuild) rebuildLqip();
}

/** 恢复：只清标记。封面/推荐位在删除时已解绑，不自动还原（界面需提示） */
export function restorePhoto(photo) {
  Photos.setPhotoDeletedAt(photo.id, null);
  rebuildLqip();
}

/** 彻底删除：仅限回收站中的条目。删行 + 清磁盘派生文件 */
export function purgePhoto(photo) {
  Photos.deletePhoto(photo.id);
  const removed = removePhotoFiles(photo.fileBase);
  rebuildLqip();
  return removed;
}

/* ── 手记 ─────────────────────────────────────────────────────────────── */

export function trashPost(post) {
  Posts.setPostDeletedAt(post.id, new Date().toISOString());
}

export function restorePost(post) {
  Posts.setPostDeletedAt(post.id, null);
}

/** 彻底删除手记：post_tag 关联靠外键 CASCADE 清掉，再顺手清理孤儿标签 */
export function purgePost(post) {
  Posts.deletePost(post.id);
  Posts.pruneTags();
}

/* ── 到期自动清理（定时维护任务调用） ───────────────────────────────────── */

/**
 * 把回收站里超过保留期的条目彻底删除。
 * 返回 { photos, posts } 各自清理的数量；全部为 0 时不写审计（静默）。
 */
export function purgeExpiredTrash() {
  const days = config.trashRetentionDays;
  if (!Number.isFinite(days) || days <= 0) return { photos: 0, posts: 0 };

  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const expiredPhotos = Photos.listExpiredTrashedPhotos(cutoff);
  const expiredPosts = Posts.listExpiredTrashedPosts(cutoff);

  for (const p of expiredPhotos) {
    const removed = purgePhoto({ id: p.id, fileBase: p.file_base });
    writeAudit({
      action: 'purge',
      targetType: 'photo',
      targetId: p.slug,
      detail: `回收站到期自动清理「${p.title}」及其 ${removed.length} 个派生文件（保留期 ${days} 天）`,
    });
  }
  for (const p of expiredPosts) {
    purgePost(p);
    writeAudit({
      action: 'purge',
      targetType: 'post',
      targetId: p.slug,
      detail: `回收站到期自动清理「${p.title}」（保留期 ${days} 天）`,
    });
  }

  return { photos: expiredPhotos.length, posts: expiredPosts.length };
}
