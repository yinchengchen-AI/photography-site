/**
 * 数据库连接
 * ---------------------------------------------------------------------------
 * 用 Node 22 内置的 node:sqlite（DatabaseSync），不引第三方驱动：
 *   · 零原生编译，部署时不会因为缺 build tools 而失败
 *   · 同步 API —— 单进程 Node 服务里反而更好写：事务边界清晰、不会出现
 *     "await 之后才发现连接被别的请求改过"这类问题
 *   · 摄影个人站的写入量（一天几张图）远够用
 *
 * 什么时候该换掉它：并发写超过个位数/秒，或需要多进程共享数据库 ——
 * 那时换 MySQL / PostgreSQL，本文件是唯一需要改的地方。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';

let db = null;

export function getDb() {
  if (db) return db;

  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.uploadTmpDir, { recursive: true });

  db = new DatabaseSync(config.dbFile);

  // WAL：读写不互斥，前台渲染不会被后台的一次写入整个卡住
  db.exec('PRAGMA journal_mode = WAL');
  // 外键约束默认是关的，必须显式打开，否则 ON DELETE 全是摆设
  db.exec('PRAGMA foreign_keys = ON');
  // 崩溃/断电时不丢已提交事务，代价是每次提交多一次 fsync —— 个人站完全可接受
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');

  return db;
}

/* ── 查询辅助 ─────────────────────────────────────────────────────────────
   薄封装，只为少写重复的 .prepare().all() 和统一命名风格。              */

/** 查多行 */
export function all(sql, params = []) {
  return getDb().prepare(sql).all(...params);
}

/** 查一行，没有则返回 undefined */
export function one(sql, params = []) {
  return getDb().prepare(sql).get(...params);
}

/** 执行写操作，返回 { changes, lastInsertRowid } */
export function run(sql, params = []) {
  return getDb().prepare(sql).run(...params);
}

/** 取单个标量值 */
export function scalar(sql, params = []) {
  const row = one(sql, params);
  if (!row) return undefined;
  return Object.values(row)[0];
}

/**
 * 事务包装。node:sqlite 的同步 API 让事务语义非常直白：
 * 回调里任何抛错都会回滚，不会有"half-applied"的状态。
 */
export function tx(fn) {
  const database = getDb();
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    database.exec('COMMIT');
    return result;
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }
}

/** 由 SQLite 返回的 { changes, lastInsertRowid } 统一转成普通数字 */
export function lastId(result) {
  return Number(result.lastInsertRowid);
}

/** 确保数据目录与路径存在 */
export function ensureDirs() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.uploadTmpDir, { recursive: true });
  fs.mkdirSync(config.imagesDir, { recursive: true });
  fs.mkdirSync(path.dirname(config.lqipCss), { recursive: true });
}

export function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}
