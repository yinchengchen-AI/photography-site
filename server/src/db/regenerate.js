/**
 * 重建 LQIP 样式表
 * ---------------------------------------------------------------------------
 *   npm run regen
 *
 * 什么情况下需要手动跑：
 *   · 直接改了数据库（没走后台）
 *   · 从备份恢复了 assets/images 但没恢复 styles/lqip.css
 *   · 用脚本批量处理了历史图片
 * 正常在后台增删改照片时，服务端会自动调用同一套逻辑，不需要手动执行。
 */
import { getDb } from './index.js';
import { migrate } from './migrate.js';
import { rebuildLqip } from '../services/rebuild.js';
import { diskUsage } from '../services/storage.js';

migrate({ silent: true });
getDb();

const result = rebuildLqip();
const disk = diskUsage();

console.log(`✓ styles/lqip.css 已重建：${result.count} 条占位规则，${(result.bytes / 1024).toFixed(1)} KB`);
console.log(`  磁盘上的图片：${disk.files} 个文件，${(disk.bytes / 1024 / 1024).toFixed(1)} MB`);
