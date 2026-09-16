-- ============================================================================
-- 001_init.sql —— 摄影站内容管理系统 · 初始结构
-- ----------------------------------------------------------------------------
-- 设计原则：
--   1. 时间统一存 ISO-8601 UTC 字符串（SQLite 没有原生日期类型，字符串可直接比较排序）
--   2. 状态用 CHECK 约束枚举，不靠应用层自觉
--   3. 外键一律显式写 ON DELETE 行为，不留悬空引用
--   4. 图片派生文件不进数据库 —— 数据库只存「基准名 + 元数据」，
--      真正的 jpg 落在磁盘 assets/images/，由 file_base 推导
-- ============================================================================

-- ── 管理员 ──────────────────────────────────────────────────────────────────
-- 单用户场景也做成表：未来要加"第二作者"或"审稿人"不用改结构。
CREATE TABLE admin_user (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE,
  -- scrypt：格式 scrypt$N$r$p$saltB64$hashB64。绝不明文、绝不用 md5/sha1
  password_hash TEXT    NOT NULL,
  display_name  TEXT    NOT NULL DEFAULT '',
  is_active     INTEGER NOT NULL DEFAULT 1,
  -- 撞库防护：连续失败达阈值后锁一段时间，避免离线暴力破解
  failed_count  INTEGER NOT NULL DEFAULT 0,
  locked_until  TEXT,
  last_login_at TEXT,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── 会话 ────────────────────────────────────────────────────────────────────
-- 存的是 token 的 SHA-256，不是 token 本身 —— 数据库被拖库也无法直接冒用会话。
-- session_id 在实现里叫 token_hash，含义是「cookie 里那个随机串的哈希」。
CREATE TABLE session (
  token_hash   TEXT    PRIMARY KEY,
  admin_id     INTEGER NOT NULL REFERENCES admin_user(id) ON DELETE CASCADE,
  -- CSRF 双提交令牌：随会话下发，写操作必须在请求头里回传
  csrf_token   TEXT    NOT NULL,
  ip           TEXT,
  user_agent   TEXT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at   TEXT    NOT NULL
);
CREATE INDEX idx_session_admin   ON session(admin_id);
CREATE INDEX idx_session_expires ON session(expires_at);

-- ── 相册 / 分类 ─────────────────────────────────────────────────────────────
-- 前台导航的「人像 / 风景 / 街头 / 静物」就是这张表的四行。
CREATE TABLE album (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  slug           TEXT    NOT NULL UNIQUE,          -- portrait，用于 ?cat=portrait
  name           TEXT    NOT NULL,                 -- 人像
  name_en        TEXT    NOT NULL DEFAULT '',      -- Portrait
  description    TEXT    NOT NULL DEFAULT '',      -- 系列卡上的一句话
  series_no      TEXT    NOT NULL DEFAULT '',      -- Series 01
  period         TEXT    NOT NULL DEFAULT '',      -- 2024 — 至今
  note           TEXT    NOT NULL DEFAULT '',      -- 胶片为主
  -- 封面指向 photo；photo.album_id 又指回 album，形成环。
  -- SQLite 允许这样声明，只要插入时不违反即可（先建 album，再传封面）。
  cover_photo_id INTEGER REFERENCES photo(id) ON DELETE SET NULL,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  is_visible     INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_album_order ON album(sort_order, id);

-- ── 照片 ────────────────────────────────────────────────────────────────────
CREATE TABLE photo (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  album_id       INTEGER REFERENCES album(id) ON DELETE SET NULL,
  -- slug 同时是磁盘文件基准名：assets/images/{slug}.jpg / -md.jpg / -sm.jpg
  -- 一旦有照片上线就不要改，改了等于换图，旧链接会 404
  slug           TEXT    NOT NULL UNIQUE,
  title          TEXT    NOT NULL,
  caption        TEXT    NOT NULL DEFAULT '',      -- 灯箱里的现场说明
  alt_text       TEXT    NOT NULL DEFAULT '',      -- 无障碍与 SEO，不建议留空

  -- EXIF：全部存字符串（"ƒ/1.8"、"ISO 1600"），因为要原样展示、不做数值运算
  camera         TEXT    NOT NULL DEFAULT '',
  lens           TEXT    NOT NULL DEFAULT '',
  focal          TEXT    NOT NULL DEFAULT '',
  aperture       TEXT    NOT NULL DEFAULT '',
  shutter        TEXT    NOT NULL DEFAULT '',
  iso            TEXT    NOT NULL DEFAULT '',
  shot_date      TEXT    NOT NULL DEFAULT '',
  place          TEXT    NOT NULL DEFAULT '',

  -- 文件与几何
  file_base      TEXT    NOT NULL,
  width          INTEGER NOT NULL DEFAULT 0,
  height         INTEGER NOT NULL DEFAULT 0,
  bytes_full     INTEGER NOT NULL DEFAULT 0,
  -- 宽/高，直接喂给前台的 --ar，省得前端再算
  aspect         REAL    NOT NULL DEFAULT 0,
  -- 20px 模糊占位图的 data-URI，用于「显影」动效的起始帧
  lqip           TEXT    NOT NULL DEFAULT '',

  -- 编排位
  is_featured    INTEGER NOT NULL DEFAULT 0,       -- 出现在首页横向胶片条
  series_no      TEXT    NOT NULL DEFAULT '',      -- 首页系列卡徽标
  sort_order     INTEGER NOT NULL DEFAULT 0,
  status         TEXT    NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','published','archived')),

  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_photo_album  ON photo(album_id, sort_order);
CREATE INDEX idx_photo_status ON photo(status);
CREATE INDEX idx_photo_feat   ON photo(is_featured, sort_order);

-- ── 手记 ────────────────────────────────────────────────────────────────────
CREATE TABLE post (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  slug           TEXT    NOT NULL UNIQUE,
  title          TEXT    NOT NULL,
  standfirst     TEXT    NOT NULL DEFAULT '',      -- 导语，列表与详情页都用
  body_md        TEXT    NOT NULL DEFAULT '',      -- Markdown 正文
  cover_photo_id INTEGER REFERENCES photo(id) ON DELETE SET NULL,
  category       TEXT    NOT NULL DEFAULT '',      -- 技巧 / 器材 / 故事
  reading_time   INTEGER NOT NULL DEFAULT 0,       -- 分钟
  status         TEXT    NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','published','archived')),
  is_featured    INTEGER NOT NULL DEFAULT 0,       -- 列表页头条
  published_at   TEXT,
  created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_post_status ON post(status, published_at DESC);

-- ── 标签（多对多）──────────────────────────────────────────────────────────
CREATE TABLE tag (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT    NOT NULL UNIQUE
);

CREATE TABLE post_tag (
  post_id INTEGER NOT NULL REFERENCES post(id) ON DELETE CASCADE,
  tag_id  INTEGER NOT NULL REFERENCES tag(id)  ON DELETE CASCADE,
  PRIMARY KEY (post_id, tag_id)
);

-- ── 站点设置（键值对）──────────────────────────────────────────────────────
-- 署名、邮箱、社交链接这类「改一处、全站生效」的东西放这里。
CREATE TABLE setting (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── 关于页：器材清单 ────────────────────────────────────────────────────────
CREATE TABLE gear (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  role       TEXT    NOT NULL,       -- 主力 · 胶片
  detail     TEXT    NOT NULL,       -- Leica M6 + Summilux 35mm f/1.4 ASPH
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- ── 关于页：履历时间线 ──────────────────────────────────────────────────────
CREATE TABLE milestone (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  year       TEXT    NOT NULL,       -- 2026
  title      TEXT    NOT NULL,       -- 《显影》个人展 · 杭州
  detail     TEXT    NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- ── 操作审计 ────────────────────────────────────────────────────────────────
-- 单人站也要留痕：误删、误改、被入侵时能追溯发生了什么。
CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id    INTEGER REFERENCES admin_user(id) ON DELETE SET NULL,
  action      TEXT    NOT NULL,     -- create / update / delete / upload / login / login_failed / logout
  target_type TEXT    NOT NULL,     -- photo / album / post / setting / gear / milestone / session
  target_id   TEXT    NOT NULL DEFAULT '',
  detail      TEXT    NOT NULL DEFAULT '',
  ip          TEXT,
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_audit_created ON audit_log(created_at DESC);
CREATE INDEX idx_audit_target  ON audit_log(target_type, target_id);
