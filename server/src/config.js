/**
 * 配置层 —— 全部来自环境变量，带安全默认值。
 * 生产环境请在 systemd 的 EnvironmentFile 里覆盖，不要把密钥写进代码。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** server/ 目录 */
export const SERVER_ROOT = path.resolve(__dirname, '..');
/** 站点根目录（server 的上一级）—— assets / styles / scripts 都在这里 */
export const SITE_ROOT = path.resolve(SERVER_ROOT, '..');

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}

function readSiteUrl() {
  const raw = (process.env.SITE_URL || '').trim();
  if (!raw) {
    if ((process.env.NODE_ENV || 'development') === 'production') {
      throw new Error('生产环境必须设置 SITE_URL，例如 https://photos.example.com');
    }
    return '';
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('SITE_URL 必须是合法的 HTTP(S) 站点地址');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username || url.password || url.pathname !== '/' || url.search || url.hash
  ) {
    throw new Error('SITE_URL 只能包含 HTTP(S) origin，不能带用户信息、路径、查询或哈希');
  }
  return url.origin;
}

export const config = {
  env: process.env.NODE_ENV || 'development',
  port: int('PORT', 3000),
  host: process.env.HOST || '127.0.0.1',

  /**
   * 站点对外规范地址（不含末尾斜杠），用于 canonical 与 og:image。
   * 生产环境务必设置：canonical 不能用请求里的 Host 头拼，Host 可被伪造，
   * 会导致搜索引擎把别人域名当成规范地址，或被用来投毒分享卡片。
   * 未设置时（本地开发）才退回 req.protocol + req.get('host')。
   */
  siteUrl: readSiteUrl(),

  /** 站点根目录 —— 静态资源与模板都相对它解析 */
  siteRoot: SITE_ROOT,
  serverRoot: SERVER_ROOT,

  /** SQLite 数据库文件与上传暂存目录 */
  dataDir: process.env.DATA_DIR || path.join(SERVER_ROOT, 'data'),
  get dbFile() {
    return path.join(this.dataDir, 'cms.sqlite');
  },
  get uploadTmpDir() {
    return path.join(this.dataDir, 'uploads');
  },

  /** 图片产出目录，即前台的 assets/images */
  get imagesDir() {
    return path.join(this.siteRoot, 'assets', 'images');
  },
  /** LQIP 样式表，上传后自动重建 */
  get lqipCss() {
    return path.join(this.siteRoot, 'styles', 'lqip.css');
  },

  session: {
    /** 会话有效小时数 */
    ttlHours: int('SESSION_TTL_HOURS', 12),
    /** 登录失败几次后锁定 */
    maxFailures: int('LOGIN_MAX_FAILURES', 5),
    /** 锁定时长（分钟） */
    lockMinutes: int('LOGIN_LOCK_MINUTES', 15),
    cookieName: 'pcsid',
  },

  upload: {
    /** 单张原图上限。全画幅 RAW 转出的 TIFF 可能很大，这里给到 40MB */
    maxBytes: int('UPLOAD_MAX_BYTES', 40 * 1024 * 1024),
    /** 允许的输入格式（sharp 能解的常见位图） */
    allowedMime: new Set([
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/tiff',
      'image/avif',
    ]),
    /** 允许的扩展名，双保险（MIME 可以被伪造） */
    allowedExt: new Set(['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff', '.avif']),
  },

  /**
   * 图片产出规格。和 scripts/prepare-assets.py 保持一致：
   * 长边像素、JPEG 质量、是否渐进式。
   */
  imageVariants: {
    '': { longEdge: 1600, quality: 82, progressive: true },
    '-md': { longEdge: 1000, quality: 80, progressive: true },
    '-sm': { longEdge: 560, quality: 78, progressive: false },
  },
  lqipWidth: 20,

  /** 回收站保留天数：软删除超过此时长的条目由定时维护任务彻底删除（含磁盘文件） */
  trashRetentionDays: int('TRASH_RETENTION_DAYS', 30),

  /** 是否信任反向代理传来的 X-Forwarded-For（Nginx 在前面时为 true） */
  trustProxy: process.env.TRUST_PROXY === '1',
};
