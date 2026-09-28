# 显影摄影站全面升级设计（后台效率 / 前台体验 / SEO 传播 / 健壮性与数据安全）

- 日期：2026-09-27
- 状态：批次 1–3 已交付，批次 4–5 未开始（进度见下表，2026-09-28 更新）
- 适用范围：`photography-site` 仓库（Express 5 + EJS SSR + node:sqlite + 原生 JS 后台 SPA）

## 实施进度（2026-09-28 更新）

| 批次 | 状态 | 说明 |
|---|---|---|
| 1 · 软删除回收站 | ✅ 已提交（`09de9f9`） | 迁移 002、模型层默认过滤、`services/trash.js`、回收站视图（导航计数徽章）、30 分钟定时到期清理、trash/restore/purge 审计，按第 3 节口径全部落地 |
| 2 · 后台效率 | ✅ 已提交（`c04fda7`） | 批量多选 + `POST /photos/batch`（单事务、逐项审计、整批一次 rebuildLqip）、照片/手记/审计三列表分页 UI、封面内联缩略图选择器、上传并发 2 + 单张/整批取消、设置页 about_body Markdown 预览。**4.6 未做**：审计 chips 未加 gear/milestone、manifesto 与肖像 slug 仍为 `pages.js` 硬编码 |
| 3 · 前台体验 | ✅ 已提交（`a63098a`） | 5.1 灯箱全部落地（pinch/双击缩放、下滑关闭、全屏）；深链实现优于设计：改用 **pushState**（开灯箱压一条历史、后退键即关），而非 replaceState。5.2 画廊每页 60 + `?partial=1` 片段（新增共享模板 `partials/shot-grid.ejs`）+ 滚动无缝加载；5.3 popstate 还原筛选已做；5.5 抽屉焦点陷阱已做。**遗留问题**：5.4 胶片条在窗口收窄出现横向溢出后拖拽失效、单击不开灯箱（pointer 监听疑似未注册），已在提交信息中如实记录，后续跟进修复 |
| 4 · SEO 与传播 | ⬜ 未开始 | |
| 5 · 健壮性与导出 | ⬜ 未开始 | 注：DELETE 侧 404 统一已提前随 `8a0c177` 落地；7.2 剩余的 PATCH 404、7.1 导出、7.3 审计清理未做 |

## 0. 背景与现状结论

项目完成度已高：前台五页 SSR、完整无障碍/降级体系、后台全链路内容管理、安全链路严谨。经代码级现状调查，确认以下有证据的缺口（行号以调查时为准）：

- 前台：灯箱仅左右滑动，无缩放/下滑关闭/全屏/URL 深链；画廊 `limit:500` 全量输出无分页；筛选不监听 popstate；胶片条桌面端无拖拽但有「横向拖动」文案；移动抽屉无焦点陷阱。
- SEO：无 RSS/sitemap/robots；`og:image` 仅手记详情页有；无 Twitter Card、无 JSON-LD；标签纯文本不可点、无标签归档页。
- 后台：零批量操作（后端 `reorderPhotos` 已支持跨相册移动但前端未用）；照片/手记/审计三列表无分页 UI（后端已支持分页）；封面选择器为纯文本下拉且依赖 `limit=500` 全量；关于页 Markdown 无预览；上传串行无取消。
- 健壮性：gear/milestone 的 PATCH 不校验存在性（DELETE 已 404，行为不一致）；无导出备份；审计筛选漏 gear/milestone；`pages.js` 中 manifesto 与 about 肖像 slug 两处硬编码。

## 1. 总体原则与约束

- **零新增第三方依赖**：能用 Node 内置就不用第三方（tar 打包纯 JS 实现 + `node:zlib`）。
- **渐进增强**：无 JS 时前台必须完整可读；隐藏态只挂 `.js` class。
- **迁移只增不改**：新增 `002_soft_delete.sql`，不改 `001_init.sql`。
- **中文注释与文案**，文件头写「为什么」。
- **无自动化测试框架**：验证按 README「已实测」同口径手工/半自动执行，不自建测试脚手架。
- **明确排除**（YAGNI）：亮色主题、PWA、多用户管理界面、拖拽跨相册（批量移相册覆盖该需求）。

## 2. 分批交付计划

| 批次 | 内容 | 风险与验证重点 |
|---|---|---|
| 1 · 数据层与软删除 | 迁移 002、模型过滤、回收站端点与 UI、定时清理 | 中：删除链路语义变化，需验证恢复/彻底删除/到期清理 |
| 2 · 后台效率 | 批量操作、分页 UI、封面选择器、关于页预览、上传并发取消、审计 chips、设置新字段 | 低：纯后台 |
| 3 · 前台体验 | 灯箱增强+深链、画廊分页、popstate、胶片条拖拽、抽屉焦点陷阱 | 中：动效与手势，三档宽度实测 |
| 4 · SEO 与传播 | feed/sitemap/robots、OG/Twitter/JSON-LD、标签归档页、标题锚点 | 低：纯增量 |
| 5 · 健壮性与导出 | 导出备份、PATCH 404 统一、审计清理 | 低 |

批次 1 最先做（它是回收站与批量删除的地基）；2–5 之间无强依赖，按上表顺序推进。每批独立提交、独立验证。

## 3. 第 1 节 · 数据层与软删除（批次 1）

### 3.1 迁移

新增 `server/src/db/migrations/002_soft_delete.sql`：

- `photo` 表、`post` 表各加列 `deleted_at TEXT NULL`（ISO-8601 UTC 或 NULL）。
- 各加索引：`idx_photo_deleted(deleted_at)`、`idx_post_deleted(deleted_at)`。
- 相册 `album` **不**加软删除：无磁盘资源，删除影响（照片 SET NULL 退回未分类）本身可逆。

### 3.2 模型层过滤

- `models/photos.js`、`models/posts.js` 的全部 list/get/count/neighbours 查询默认追加 `WHERE deleted_at IS NULL`。
- 回收站专用查询（`listTrashed`）使用 `WHERE deleted_at IS NOT NULL`，按 `deleted_at` 倒序。
- 前台路由 `pages.js` 零改动——过滤在模型层统一生效（在现有 published 过滤之外再叠一层）。
- slug 唯一性：软删除条目仍占用 slug（防止恢复后冲突），界面在创建/改 slug 冲突时提示「该 slug 被回收站中的条目占用」。

### 3.3 删除语义与端点

- `DELETE /api/admin/photos/:id`（无参数）→ **软删除**：置 `deleted_at`，同步置空引用它的相册封面、手记封面、首页推荐位（清理动作与现有物理删除一致），**磁盘文件保留**。
- `DELETE /api/admin/photos/:id?hard=1` → 彻底删除（现有物理删除逻辑，连带清磁盘派生文件）。仅允许对回收站中的条目调用（未软删的条目返回 409）。
- `POST /api/admin/photos/:id/restore` → 恢复：清 `deleted_at`；封面/推荐位**不**自动还原，响应与界面提示中说明。
- `GET /api/admin/photos/trash` → 回收站列表（含分页）。
- 手记同构：`GET /api/admin/posts/trash`、`POST /api/admin/posts/:id/restore`、`DELETE /api/admin/posts/:id?hard=1`。
- 全部写操作过 `requireAuth + requireCsrf`；软删除/恢复/彻底删除分别落审计（新增动作 `trash`/`restore`/`purge`，`delete` 动作保留给历史记录兼容）。

### 3.4 定时清理

- 挂进现有 30 分钟维护任务（`index.js` 中清理上传暂存的同一 interval）：`deleted_at` 早于 `now - TRASH_RETENTION_DAYS` 的条目自动执行彻底删除 + 清磁盘，结果落审计（actor 记为 `system`）。
- 配置项：`TRASH_RETENTION_DAYS`，默认 30，走 `config.js` 环境变量。

### 3.5 回收站 UI（后台新视图）

- 后台新增「回收站」视图（hash 路由 `#/trash`）：照片 / 手记两个 tab。
- 列表项显示：标题/缩略图、删除时间、剩余可恢复天数（`TRASH_RETENTION_DAYS - 已删除天数`）。
- 操作：恢复（二次确认轻提示）、彻底删除（强确认，明示「连带删除磁盘文件，不可撤销」）、清空回收站（强确认，逐个走 purge 端点）。
- 入口：侧边导航底部 + 概览页统计卡（回收站条目数 > 0 时显示）。

## 4. 第 2 节 · 后台效率（批次 2）

### 4.1 照片批量操作

- **多选交互**：工具栏加「选择」开关进入选择态；选择态下点击卡片切换勾选（卡片左上角 checkbox），支持 Shift 连选（记录上次点击索引）；Esc 或「取消」退出。
- **批量栏**：底部浮出，显示已选数量与操作按钮：改状态（发布/草稿/归档三选一）、移相册（含未分类）、删除（进回收站）、取消。
- **新端点** `POST /api/admin/photos/batch`：body `{action: 'set-status'|'move'|'trash', ids: number[], value?: string}`；服务端校验 ids 全部存在、value 合法；单事务执行；逐项落审计；响应 `{ok, affected}`。
- 批量删除走软删除（与 3.3 一致），确认弹窗显示影响面（「其中 2 张被用作相册封面，删除后封面将置空」）。

### 4.2 分页 UI

- 抽通用分页组件（`admin.js` 内）：上一页/下一页 + 页码（当前页 ±2，首末页省略号），显示「第 x / y 页 · 共 n 条」。
- 应用三处：照片（每页 60）、手记（每页 30）、审计（每页 50）。参数走后端已有 `page/limit`；筛选/搜索变化时重置到第 1 页。
- 封面选择器数据源改为弹窗内分页 + 搜索，废弃 `limit=500` 全量拉取。

### 4.3 封面选择器

- 相册编辑、手记编辑中的封面下拉替换为「选择封面」按钮 + 弹窗：照片网格（-sm 缩略图）、搜索框（防抖复用）、分页；选中即回填，显示当前封面小图 + 「清除」。

### 4.4 关于页 Markdown 预览

- 设置页 about_body 的 textarea 加「编辑 / 预览」切换；预览渲染复用手记编辑器的同一 Markdown 函数（与服务端 `views-helpers` 同语法子集），保证三处渲染一致。

### 4.5 上传队列

- 并发 2（`Promise` 池），单张取消按钮（`AbortController`，已上传完成的部分不回滚）；队列面板显示：等待中/上传中/完成/失败/已取消。
- 单张 ≤40MB、单批 ≤20 张的现有限制不变。

### 4.6 顺手补齐

- 审计筛选 chips 增加 `gear`、`milestone` 两类。
- 设置页「署名与站点」分组新增两个字段：首页宣言（`manifesto`，textarea）、关于页肖像 slug（`portrait_slug`，默认 `self-portrait`）；`pages.js` 改为从 settings 读取，消灭两处硬编码。

## 5. 第 3 节 · 前台体验（批次 3）

### 5.1 灯箱增强（`main.js` 07 模块扩展，零依赖）

- **缩放**：Pointer Events 实现 pinch（双指距离比）与双击切换 1x/2.5x；缩放态下可单指拖动平移；边界约束 + 松手回弹；Esc 或关闭按钮复位缩放。`touch-action: none` 仅挂在灯箱图区域。
- **下滑关闭**：未缩放态下垂直拖动超过 120px（或快速甩动）触发关闭，拖动过程透明度跟手。
- **全屏**：工具栏加全屏按钮（`requestFullscreen` / `exitFullscreen`，监听 `fullscreenchange` 同步图标）。
- **URL 深链**：打开灯箱 `history.replaceState` 写入 `?photo=<slug>`（保留既有 `cat` 参数），关闭时移除；页面加载时若带 `photo` 参数且对应图在当前 DOM 中，自动打开灯箱（无 JS 时该参数无副作用）。分享单张作品的链接因此可直达。
- 手势与键盘并存不冲突；`prefers-reduced-motion` 时缩放/下滑动画瞬时化，功能保留。

### 5.2 画廊分页

- SSR 每页 60 张（替换 `limit:500` 全量输出）；页尾「加载更多」为普通链接 `?page=N&cat=X`（无 JS 可用、SEO 可爬）。
- 有 JS 时 IntersectionObserver 监听页尾锚点，fetch 下一页 HTML 片段（路由支持 `?partial=1` 只渲染卡片列表 partial），无缝追加并重新触发显影模块；全部加载完显示总数文案。
- 筛选切换时回到第 1 页；分页与 `cat`、`photo` 参数正交共存。

### 5.3 筛选 popstate 修复

- 06 模块监听 `popstate`，从 URL 读 `cat` 还原筛选态并重播入场动画；与现有 `replaceState` 写入对称。

### 5.4 胶片条桌面拖拽

- 首页「最新冲洗」胶片条：鼠标按下拖动滚动（pointer capture + 速度惯性），加左右箭头按钮（滚动一屏，到达端点置灰）；键盘左右方向键可滚动（`tabindex="0"` + `role="region"` + aria-label）。
- 拖动与点击打开灯箱区分：位移 >6px 视为拖动，抑制当次 click。

### 5.5 移动抽屉焦点陷阱

- 02 模块参照灯箱 07 的焦点锁实现：抽屉打开时 Tab/Shift+Tab 在抽屉内循环、锁定背景滚动（复用滚动条宽度补偿逻辑）、Esc 关闭并还原焦点（已有）。

## 6. 第 4 节 · SEO 与传播（批次 4）

### 6.1 三个端点（新增 `routes/seo.js`）

- `GET /feed.xml`：RSS 2.0；item 为 published 手记（全文或导语）+ published 新照片（标题+首图），按发布时间倒序取最近 30 条；`Content-Type: application/rss+xml`；Nginx 微缓存兼容（页面级 60s 缓存同样适用）。
- `GET /sitemap.xml`：五个静态页 + 全部 published 手记详情页 + 全部标签归档页；相册筛选页（`?cat=`）不进（重复内容，canonical 已指向主画廊）。
- `GET /robots.txt`：放行全部 + `Sitemap:` 行 + `Disallow: /admin` 与 `/api/`。
- 三者均为只读、无鉴权、无 DB 写；渲染逻辑放 `views-helpers.js` 或 seo 路由内，保持 SQL 只在模型层。

### 6.2 head.ejs 补全

- 新增：`og:url`（canonical 同源）、`og:site_name`、`og:locale=zh_CN`、Twitter Card `summary_large_image`。
- 全站 `og:image` 兜底：首页用 hero 图；画廊/关于用最新一张 published 推荐图；手记详情沿用封面（现有逻辑）。
- head 中加 `<link rel="alternate" type="application/rss+xml">` 指向 feed。
- favicon 补 PNG 兜底与 `apple-touch-icon`（用站点 Logo/首图离线生成一次，存入 assets）。

### 6.3 JSON-LD

- 首页：`WebSite`（名称、URL）+ `Person`（摄影师署名、邮箱）。
- 手记详情：`Article`（标题、发布时间、封面图、作者）。
- 画廊：`ImageGallery`。
- 以 `<script type="application/ld+json">` 内联输出（带 CSP nonce——注意现有 CSP `script-src` 只放行 nonce 脚本，JSON-LD 块必须挂同一 nonce）。

### 6.4 标签体系

- 手记标签从纯文本 `<span>` 改为链接 → 新增 `GET /journal/tag/:tag` 归档页：复用手记列表版式，页头显示标签名与篇数；未使用/不存在的标签返回 404。
- 手记正文渲染器（`views-helpers.js`）给 h2/h3 加 `id`（slug 化），标题自带锚点链接；不做 TOC 侧栏（克制，暗房版式优先）。

## 7. 第 5 节 · 健壮性与导出（批次 5）

### 7.1 一键导出备份

- `POST /api/admin/site/export`（`requireAuth + requireCsrf`，管理员频率限制复用登录限流器或独立宽松阈值）：
  1. `VACUUM INTO` 产出数据库一致性快照到临时目录；
  2. 纯 JS 实现 tar 打包（512 字节头块 + 8KB 对齐，ustar 格式）+ `node:zlib` gzip 流式压缩；
  3. 内容：数据库快照、`assets/images/`、`styles/lqip.css`；
  4. `Content-Disposition: attachment; filename="photography-backup-YYYYMMDD-HHmm.tar.gz"` 流式响应，完成后删临时快照。
- 后台「设置 → 维护」分组加「导出备份」按钮 + 说明文案（与 README 备份口径一致）。
- 落审计（`export` 动作）。

### 7.2 PATCH 存在性统一

- `routes/admin/site.js` 中 gear/milestone 的 PATCH 检查 `changes === 0` → 404（与 DELETE 行为统一）；顺手检查全路由同类问题一并列出修复。

### 7.3 审计清理

- `DELETE /api/admin/site/audit?before=<ISO date>`（CSRF）：删除指定日期之前的审计记录，响应删除条数；本身落一条审计（`audit.cleanup`）。
- 审计视图加「清理 90 天前记录」按钮（强确认，日期可改）。

## 8. 验证口径（每批完成后执行）

延续 README「已实测」清单口径，新增条目随批次附带：

- 前台五页 SSR 200；`?page=2`、`?cat=`、`?photo=`、标签归档页、`/feed.xml`、`/sitemap.xml`、`/robots.txt` 均 200 且 Content-Type 正确。
- 未登录访问新增管理端点 → 401 JSON；无 CSRF 写入 → 403。
- 软删除链路：删除 → 回收站可见 → 恢复（前台复现、封面置空提示）→ 再删 → 彻底删除（磁盘 4 文件清理）→ 到期自动清理（可调小 `TRASH_RETENTION_DAYS` 验证）。
- 批量操作：多选/连选/批量改状态/移相册/删除，事务失败回滚（构造含非法 id 的请求验证）。
- 灯箱：三档宽度（1440/768/375）横向溢出 0；pinch/双击/下滑/全屏/深链在真机或模拟器验证；reduced-motion 降级；无 JS 时画廊翻页链接可用。
- 导出备份：下载包可解压、数据库可打开、图片齐全；大资产目录下内存不爆（流式）。
- 后台控制台无错误。

## 9. 文件影响面预估

- 新增：`002_soft_delete.sql`、`routes/seo.js`、（可选）`views/tag.ejs`。
- 大改：`main.js`（02/06/07 + 新增胶片条与无限加载两节）、`admin.js`（多选/批量栏/分页组件/封面弹窗/回收站视图/上传队列）、`models/photos.js`、`models/posts.js`、`routes/admin/photos.js`、`routes/admin/posts.js`。
- 中改：`pages.js`（分页/settings 化/深链参数透传）、`views-helpers.js`（标题锚点）、`head.ejs`、`gallery.ejs`、`journal.ejs`、`post.ejs`、`routes/admin/site.js`（export/审计/PATCH 404）、`config.js`（TRASH_RETENTION_DAYS）、`components.css` / `admin.css`。
- 文档：README「后台能做什么」与「已实测」清单同步更新；AGENTS.md 安全/结构相关段落如受波及同步修订。
