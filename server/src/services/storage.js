/**
 * 存储层
 * ---------------------------------------------------------------------------
 * 现在落本地磁盘（assets/images/），这是给一台 ECS 部署最省事也最快的方案：
 * 静态文件由 Nginx 直接发，不经过 Node，也不产生流量费。
 *
 * 什么时候该换成 OSS：
 *   · 图片总量超过磁盘（一台 40G 云盘放几千张 1600px JPEG 完全够）
 *   · 想上 CDN 加速，或换机器时不想搬文件
 * 换的时候只需要改这个文件和 imaging.js 的输出路径，
 * 路由层与模型层不感知存储位置。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';

/** 上传暂存目录，处理完即删。留在磁盘上的只有处理后的产物。 */
export function tmpPathFor(originalName = '') {
  const ext = path.extname(originalName).toLowerCase();
  const safeExt = config.upload.allowedExt.has(ext) ? ext : '.bin';
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}${safeExt}`;
  fs.mkdirSync(config.uploadTmpDir, { recursive: true });
  return path.join(config.uploadTmpDir, name);
}

export function removeFile(p) {
  try {
    if (p && fs.existsSync(p)) fs.unlinkSync(p);
  } catch (err) {
    console.warn('[storage] 删除临时文件失败：', err.message);
  }
}

/** 清理超过 1 小时仍留在暂存目录的文件（上传中途失败、进程被杀等） */
export function sweepTmp(maxAgeMs = 60 * 60 * 1000) {
  const dir = config.uploadTmpDir;
  if (!fs.existsSync(dir)) return 0;
  const now = Date.now();
  let n = 0;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    try {
      const st = fs.statSync(p);
      if (st.isFile() && now - st.mtimeMs > maxAgeMs) {
        fs.unlinkSync(p);
        n += 1;
      }
    } catch {
      /* 忽略：可能是并发删除 */
    }
  }
  return n;
}

/** 磁盘占用概览（后台首页用） */
export function diskUsage() {
  const dir = config.imagesDir;
  if (!fs.existsSync(dir)) return { files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.jpg')) continue;
    try {
      bytes += fs.statSync(path.join(dir, name)).size;
      files += 1;
    } catch {
      /* 忽略 */
    }
  }
  return { files, bytes };
}
