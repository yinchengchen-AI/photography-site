/**
 * 命令行创建 / 重置管理员
 * ---------------------------------------------------------------------------
 *   npm run create-admin                 交互式创建
 *   npm run create-admin -- admin 密码    直接指定
 *
 * 有网页初始化（首次打开 /admin）就够了，这个脚本是给两种场景兜底的：
 *   · 忘记口令、且邮箱不可用时重置
 *   · 部署脚本里自动化创建，避免人工点一次
 */
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { getDb, one, run } from './index.js';
import { migrate } from './migrate.js';
import { hashPassword } from '../lib/password.js';

async function main() {
  migrate({ silent: true });
  getDb();

  const [argUser, argPass] = process.argv.slice(2);

  let username = argUser;
  let password = argPass;
  let displayName = '';

  if (!username) {
    const rl = readline.createInterface({ input: stdin, output: stdout });
    username = (await rl.question('管理员用户名：')).trim();
    password = (await rl.question('口令（至少 8 位，输入时不回显请直接回车后手动设置）：')).trim();
    displayName = (await rl.question('显示名（可留空）：')).trim();
    rl.close();
  }

  if (!username) {
    console.error('用户名不能为空');
    process.exit(1);
  }
  if (!password || password.length < 8) {
    console.error('口令至少 8 位');
    process.exit(1);
  }

  const existing = one('SELECT id FROM admin_user WHERE username = ?', [username]);
  const hash = await hashPassword(password);

  if (existing) {
    run(
      `UPDATE admin_user SET password_hash = ?, is_active = 1, failed_count = 0,
              locked_until = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE id = ?`,
      [hash, existing.id]
    );
    // 重置口令同时踢掉所有已登录设备
    run('DELETE FROM session WHERE admin_id = ?', [existing.id]);
    console.log(`✓ 已重置「${username}」的口令，并注销其全部登录设备`);
  } else {
    run('INSERT INTO admin_user (username, password_hash, display_name) VALUES (?, ?, ?)', [
      username,
      hash,
      displayName,
    ]);
    console.log(`✓ 已创建管理员「${username}」`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
