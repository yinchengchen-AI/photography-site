# AGENTS.md —— 给 AI 编码代理的项目说明

> 本站是「显影 · 摄影个人站」：一个暗房气质的摄影作品集网站，自带内容管理后台。
> 本文件写给第一次接触本项目的 AI 代理，假设你对项目一无所知。

---

## 一、项目概览

- **性质**：摄影个人作品集网站（前台）+ 内容管理后台（照片 / 相册 / 手记 / 站点设置）。
- **设计语言**：暗房 × 杂志编辑（Darkroom Editorial）。底色 `#0b0a09` 暖调近黑，唯一强调色 `#e8401f` 暗房安全灯红；核心动效是「显影」（照片从过曝 + 模糊 + 低饱和收敛到正常）与「取景器光标」。
- **内容**：`assets/images/` 里的 12 张图是 **AI 生成的设计占位图，不是真实摄影作品**，上线前必须替换（见 README「替换素材」一节）。AI 生成图自带的「AI生成」显式标识曾被脚本裁掉，**不要把这批占位图当作可发布的原创内容**。

### 技术栈

| 部分 | 技术 | 说明 |
|---|---|---|
| 前台 | Express 5 + EJS 服务端渲染 | 首屏 HTML 完整，保住 SEO 与无 JS 可用性 |
| 后台前端 | 原生 JS 单页应用（`server/public/admin/`） | 零框架、零构建 |
| 前台脚本 | `scripts/main.js` 一份脚本服务全部页面 | 每个模块先检查 DOM 是否存在，不存在就返回 |
| 样式 | 手写 CSS，设计令牌驱动（`styles/tokens.css`） | 无框架、无构建步骤 |
| 数据库 | **Node 内置 `node:sqlite`（DatabaseSync）** | 零第三方数据库驱动，同步 API |
| 图片处理 | sharp + exif-reader | 上传自动生成三档尺寸 + LQIP + EXIF 提取 |
| 运行时要求 | **Node.js ≥ 22.5** | 用到内置 `node:sqlite` |
| 离线脚本 | Python + Pillow | 素材预处理与 LQIP CSS 生成 |

**唯一的关键配置文件**是 `server/package.json`（依赖与 npm 脚本）和 `server/src/config.js`（全部运行时配置，来自环境变量 + 安全默认值）。仓库根目录没有 package.json / pyproject.toml，根目录的 HTML 文件（`index.html` 等）是静态站时期遗留的参考版本，**运行时页面由 `server/views/` 的 EJS 模板渲染**，改前台页面要改 EJS 模板而不是根目录 HTML。

---

## 二、目录结构

```
photography-site/
├── server/                      # 后端 + 前台模板（唯一的 Node 工程）
│   ├── src/
│   │   ├── index.js             # 入口：中间件装配顺序很重要（见文件头注释）
│   │   ├── config.js            # 全部配置（环境变量 + 安全默认值）
│   │   ├── db/                  # 连接、迁移、种子、管理脚本
│   │   │   ├── migrations/      # NNN_name.sql，按文件名升序，每个只跑一次
│   │   │   ├── migrate.js       # 迁移执行器（带 checksum 校验）
│   │   │   ├── seed.js          # 灌入初始内容（幂等）
│   │   │   ├── create-admin.js  # 创建/重置管理员
│   │   │   └── regenerate.js    # 重建 LQIP 样式表
│   │   ├── models/              # 数据访问层 —— 唯一写 SQL 的地方
│   │   ├── services/            # imaging.js（图片处理）、storage.js（存储抽象）、rebuild.js、trash.js（回收站）
│   │   ├── lib/                 # password.js（scrypt）、session.js、ratelimit.js、audit.js、validate.js
│   │   ├── middleware/          # auth.js（鉴权三道关）、errors.js
│   │   ├── routes/              # pages.js（前台 SSR）、auth.js、admin/（后台 API）
│   │   └── views-helpers.js     # Markdown 渲染、路径拼接、格式化
│   ├── views/                   # EJS 模板（index / gallery / about / journal / post / 404 / error）
│   │   └── partials/            # head / foot / shot-grid 等；shot-grid.ejs 是画廊 SSR 与 ?partial=1 片段共用的唯一作品卡模板
│   ├── public/admin/            # 后台前端（admin.js 单页应用 + admin.css + index.html）
│   └── data/                    # SQLite 数据库 + 上传暂存（不进版本库，绝不 rsync 覆盖线上）
│
├── styles/                      # 前台样式
│   ├── tokens.css               # 设计令牌：颜色/字阶/间距/圆角/动效
│   ├── base.css                 # 重置 · 排版基线 · 显影与入场动效
│   ├── components.css           # 组件与页面构成
│   └── lqip.css                 # ⚠️ 自动生成（npm run regen），勿手改
│
├── scripts/
│   ├── main.js                  # 前台交互层（显影、灯箱、画廊筛选与无缝加载、胶片条、取景器光标等 9 个模块）
│   ├── prepare-assets.py        # 原始素材 → 多尺寸 JPEG + LQIP（离线批处理）
│   ├── crop-ai-label.py         # 裁掉生成图底部的 AI 标识（⚠️ 非幂等，每次运行再裁 9%）
│   ├── build-lqip-css.py        # assets/lqip.json → styles/lqip.css
│   └── fetch-fonts.py           # 抓取并本地化拉丁字体
│
├── assets/
│   ├── fonts/                   # 自托管 woff2 + fonts.css（Bodoni Moda / IBM Plex Sans / IBM Plex Mono）
│   ├── images/                  # 作品图：每张 3 档（{slug}.jpg / -md.jpg / -sm.jpg）
│   └── lqip.json                # LQIP 占位图数据源
│
├── docs/                        # 三份权威设计文档（改动涉及架构/设计时先读）
│   ├── 网站结构规划与设计方案.md
│   ├── 后端技术方案与数据存储设计.md
│   └── 阿里云部署指南.md
│
└── *.html                       # 静态站时期的遗留页面，仅供视觉参考，不参与运行
```

---

## 三、构建与运行命令

所有命令在 `server/` 目录下执行（Node ≥ 22.5）：

| 命令 | 作用 |
|---|---|
| `npm install` | 安装依赖（只有 5 个：ejs / express / exif-reader / multer / sharp） |
| `npm run seed` | 建表 + 灌入初始内容（幂等，可重复执行） |
| `npm run migrate` | 只执行数据库迁移 |
| `npm run create-admin` | 创建/重置管理员（交互式；`-- 用户名 口令` 可非交互） |
| `npm run regen` | 由数据库重建 `styles/lqip.css` |
| `npm start` | 启动服务，默认 http://127.0.0.1:3000 |
| `npm run dev` | 开发模式（`--watch`，改动自动重启） |

- 前台：http://127.0.0.1:3000/ ；后台：http://127.0.0.1:3000/admin
- 首次打开 `/admin` 时若数据库无管理员，会显示「创建管理员」表单，完成后该入口永久关闭。
- 健康检查：`GET /api/health`（不查库不读盘，给 Nginx/监控用）。

Python 离线脚本需要 `pip install Pillow`，仅用于一次性素材批处理，与服务运行时无关。

---

## 四、架构要点

### 请求管线（`server/src/index.js`，装配顺序不能乱）

基础中间件（JSON/表单 body，2MB 上限）→ 每请求 CSP nonce → 重复斜杠折叠（301）→ 安全响应头（CSP/HSTS/nosniff 等）→ 静态资源（/styles /scripts /assets /admin）→ `attachAdmin` 会话解析 → 站点上下文（res.locals 注入 settings/albums/helpers）→ 后台 API（`/api/admin/*`）→ 后台页面入口 → 前台 SSR 路由 → 404 → 错误处理。

### 路由划分

- `routes/pages.js`：前台五页 SSR（`/`、`/gallery`、`/about`、`/journal`、`/journal/:slug`），外加旧静态地址（`/gallery.html` 等）的 301 兼容跳转。**画廊服务端分页**：每页 60 张（`?page=N&cat=X`）；`?partial=1` 时只渲染 `partials/shot-grid.ejs` 回 JSON（网格 HTML + 分页元信息），供前端无缝加载与筛选切换。**改作品卡结构只改 `shot-grid.ejs`**——SSR 与片段共用这一份，改别处必然走岔。
- `routes/auth.js`：登录 / 登出 / 改密 / 初始化管理员。
- `routes/admin/`：photos.js、albums.js、posts.js、site.js —— 每个文件开头注释里有完整的 REST 端点清单（含回收站 `/trash`、`/:id/restore`、`?hard=1` 与批量 `POST /photos/batch`）。
- 后台 API 挂在 `/api/admin/*`，一律挂 `requireAuth`；写操作再过 `requireCsrf`。
- 未登录访问 API 返回 **401 JSON**（不是跳转到 HTML）。

### 数据层约定

- 数据库文件：`server/data/cms.sqlite`（WAL 模式，`foreign_keys=ON`）。
- 时间统一存 ISO-8601 UTC 字符串；状态用 CHECK 约束枚举（`draft/published/archived`）；外键显式写 ON DELETE 行为。
- **图片文件不进数据库**：数据库只存 `file_base` + 元数据，磁盘文件按 `{slug}.jpg / -md.jpg / -sm.jpg` 推导。改 slug 会同步重命名磁盘文件；换图保留 slug（URL 与缓存不失效）。
- SQL 只出现在 `models/`；`db/index.js` 提供 `all/one/run/scalar/tx` 薄封装与事务包装（回调抛错即回滚，**不支持嵌套事务**）。
- **迁移文件一旦应用过就不许再改**（checksum 校验会直接报错），要改结构就新增 `00N_xxx.sql`。
- **软删除（迁移 002）**：`photo` / `post` 有 `deleted_at`，模型层查询默认过滤回收站条目（回收站专用查询走 `listTrashedPhotos` / `listTrashedPosts`），所以前台路由对软删除零感知。软删除条目**仍占用 slug**（UNIQUE 不含 deleted_at），防止恢复后撞名。「软删除 / 恢复 / 彻底删除 / 到期清理」四个动作只实现在 `services/trash.js`——后台路由（人点按钮）与定时任务（到期清理）两条调用路径共用同一份顺序与事务边界，不要在路由里另写一套。

### 图片管线

`services/imaging.js`：管理员上传一张原图 → 自动产出三档尺寸（1600/1000/560px 长边，q82/80/78）+ 20px LQIP（高斯模糊 data-URI）+ EXIF 提取（机身/镜头/焦距/光圈/快门/ISO/日期，GPS 坐标刻意不落库）。产出规格与 `scripts/prepare-assets.py` 完全一致，两条路径产出的图在前台表现相同。上传暂存在 `data/uploads/`，处理完即删；残留由每 30 分钟一次的定时维护任务清理（只删超过 1 小时的文件），`POST /api/admin/site/rebuild` 也会顺手清理超过 5 分钟的暂存残留。同一个 30 分钟定时任务还负责**回收站到期清理**：`deleted_at` 早于 `now - TRASH_RETENTION_DAYS`（默认 30 天）的条目被彻底删除并清磁盘文件，审计 actor 记 `system`。

### 存储抽象

`services/storage.js` 现在落本地磁盘。换 OSS 时只需改这个文件和 `imaging.js` 的输出路径，路由层与模型层不感知存储位置。

---

## 五、代码风格与约定

- **语言**：全部注释、文档、界面文案均为中文。文件头普遍带一段「为什么这么做」的说明注释（设计决策记录），改代码时保持这个习惯：注释解释**为什么**，不复述代码做了什么。
- **模块**：后端是 ESM（`"type": "module"`），命名导出；数据库操作全部走 `db/index.js` 的封装函数。
- **零依赖偏好**：能用 Node 内置就不用第三方（`node:sqlite`、内置 `crypto.scrypt`、手写 Cookie 解析），理由是免原生编译、少供应链风险。新增依赖前先确认内置能力确实不够。
- **前台/后台前端**：原生 JS，无框架无构建。`main.js` 与 `admin.js` 都用编号分节注释（01/02/03…）组织模块。
- **CSS**：设计令牌集中在 `styles/tokens.css`；`styles/lqip.css` 是自动生成的，**不要手改**，改了数据就跑 `npm run regen` 重建。
- **浏览器支持**：Chrome/Edge 88+、Safari 15.4+、Firefox 90+。前台无 JS 时必须仍完整可读（渐进增强：隐藏态只挂在 `.js` class 下）。
- **模板**：EJS 页面需要的全局变量已在 `index.js` 的站点上下文中间件里注入默认值，页面路由只覆盖自己需要的字段。

---

## 六、测试策略

**本项目没有自动化测试框架**（无 jest/vitest/pytest，package.json 里没有 test 脚本）。不要自作主张新建测试脚手架。

验证靠 README「已实测」一节列的手工/半自动验收清单：前台五页 SSR 200、动效降级、横向溢出（1440/768/375px 为 0）、401/403 边界、上传产出完整性、删除后磁盘无残留、畸形路径 301 等。改动后按同样口径人工验证：

```bash
cd server && npm run seed && npm start
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/        # 前台各页应 200
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/api/admin/photos   # 未登录应 401
```

---

## 七、安全注意事项（改动相关代码前必读）

这套系统的安全设计是层层设防的，改任何一环前先看对应文件头的「为什么」注释：

- **口令**：内置 `crypto.scrypt`（格式 `scrypt$N$r$p$saltB64$hashB64`），参数写进哈希串，调强度时旧口令仍可校验。绝不明文，绝不用 md5/sha1。
- **会话**：服务端会话 + httpOnly Cookie（`pcsid`，SameSite=Lax），数据库只存 token 的 SHA-256，拖库也无法冒用。不用 JWT（需要登出即失效 / 改密踢全端）。
- **CSRF**：双提交令牌，写操作必须在请求头回传。SameSite=Lax 是有意为之的纵深补充，不是冗余。
- **登录防护**：IP 级内存滑动窗口限流 + 数据库持久化的账号锁定（默认失败 5 次锁 15 分钟），两层独立生效。
- **CSP**：`script-src 'self' 'nonce-…'`，每请求一个 nonce，只放行页面里那一个内联脚本；样式允许 inline（版式大量使用内联 CSS 变量）。
- **上传**：文件名完全由服务端生成（防路径穿越），MIME + 扩展名双校验，单张上限 40MB。
- **代理信任**：只有 `TRUST_PROXY=1` 时才信 `X-Forwarded-For`，否则任何人都能伪造该头绕过 IP 限流。
- **操作审计**：登录、失败、锁定、增删改、上传、换图全部落 `audit` 日志。
- **密钥/配置**：全部走环境变量（见 `config.js`），生产环境写在 systemd EnvironmentFile 里，绝不写进代码。`server/data/` 绝不进版本库。

---

## 八、部署

详见 `docs/阿里云部署指南.md`。要点：

- 部署形态：Nginx 在前面（TLS、静态文件直发、页面微缓存 60 秒），Node 只监听 `127.0.0.1:3000` 处理动态请求，**绝不直接对外**；安全组只放行 80/443/22。
- 进程管理：systemd 服务 `photography-cms`。
- 同步命令（注意 `--exclude server/data`，否则 `--delete` 会删掉线上数据库）：

```bash
rsync -avz --exclude node_modules --exclude server/data ./ root@<IP>:/var/www/photography/
ssh root@<IP> "cd /var/www/photography/server && npm ci --omit=dev && npm run migrate"
sudo systemctl restart photography-cms && sudo systemctl reload nginx
```

- 发布内容后前台生效延迟来自 Nginx 微缓存（60 秒），也可调 `POST /api/admin/site/rebuild`。
- 备份 = 拷 `server/data/`（数据库）+ `assets/images/`（图片）两个目录。

---

## 九、常见陷阱

1. **改前台页面改错文件**：运行时页面在 `server/views/*.ejs`，根目录的 `*.html` 是静态时期遗留物。
2. **手改 `styles/lqip.css`**：它是生成物，改数据库或图片后用 `npm run regen` 重建。
3. **改已应用的迁移文件**：checksum 校验会报错，正确做法是新增 `00N_xxx.sql`。
4. **重跑 `crop-ai-label.py`**：它**不是幂等的**，每次运行会再裁掉底部 9%；处理自己拍的无水印照片时把 `BOTTOM_CUT` 改成 0。
5. **Node 版本**：必须 ≥ 22.5（`node:sqlite`），否则起不来。
6. **改 photo.slug 的代价**：slug 即磁盘文件基准名，改它会重命名全部派生文件；已上线的照片不应改 slug。
7. **删除是软删除**：`DELETE /api/admin/photos/:id` 默认进回收站、**磁盘文件保留**；物理删除必须 `?hard=1` 且仅限回收站条目（否则 409）。批量删除（`POST /photos/batch`）同样走软删除。
8. **恢复 ≠ 还原**：回收站恢复只清 `deleted_at`；封面引用与首页推荐位在软删除那一刻已置空且**不**自动还原——这是有意为之，避免恢复出过时引用。
9. **批量软删除后的 LQIP 重建**：`trashPhoto` 支持 `{ rebuild: false }`，整批结束由调用方统一 `rebuildLqip` 一次——逐张重建会把样式表刷 N 遍。
