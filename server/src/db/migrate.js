/**
 * 迁移执行器
 * ---------------------------------------------------------------------------
 * 约定：src/db/migrations/NNN_name.sql，按文件名升序执行，每个文件只跑一次。
 *
 * 为什么要记录 checksum：迁移文件一旦执行过就不该再改。
 * 如果本地改动了一个已应用的迁移，checksum 会对不上 —— 这时直接报错，
 * 强制你新增 002_xxx.sql。否则"我这能跑、服务器上不对"这类问题会永远查不完。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { getDb } from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

function ensureRegistry(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migration (
      name       TEXT PRIMARY KEY,
      checksum   TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    )
  `);
}

export function migrate({ silent = false } = {}) {
  const db = getDb();
  ensureRegistry(db);

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied = new Map(
    db.prepare('SELECT name, checksum FROM schema_migration').all().map((r) => [r.name, r.checksum])
  );

  let count = 0;

  for (const file of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    const checksum = crypto.createHash('sha256').update(sql).digest('hex').slice(0, 16);

    if (applied.has(file)) {
      if (applied.get(file) !== checksum) {
        throw new Error(
          `迁移 ${file} 已在执行后被修改（checksum 不符）。\n` +
            `请不要改已应用的迁移，改为新增一个 00N_xxx.sql。`
        );
      }
      continue;
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migration (name, checksum) VALUES (?, ?)').run(file, checksum);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw new Error(`迁移 ${file} 执行失败：${err.message}`);
    }

    if (!silent) console.log(`  ✓ 已应用 ${file}`);
    count += 1;
  }

  if (!silent) {
    console.log(count === 0 ? '数据库已是最新，无需迁移。' : `共应用 ${count} 个迁移。`);
  }
  return count;
}

// 允许直接 `npm run migrate`
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  migrate();
}
