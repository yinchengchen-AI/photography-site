# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

「显影 · 摄影个人站」—— 暗房气质的摄影作品集网站（Express 5 + EJS 服务端渲染前台）+ 内容管理后台（原生 JS SPA）。
**详细项目说明见 `AGENTS.md`（权威、更全），架构/设计决策见 `docs/` 三份设计文档。** 本文件只记最常用的命令与必须先知道的大局。

## 常用命令

全部在 `server/` 目录下执行（要求 **Node.js ≥ 22.5**，用到内置 `node:sqlite`）：

```bash
npm install          # 仅 5 个依赖：ejs / express / exif-reader / multer / sharp
npm run seed         # 建表 + 灌入初始内容（幂等，可重复跑）
npm run migrate      # 只跑数据库迁移
npm run create-admin # 创建/重置管理员（交互式；-- 用户名 口令 可非交互）
npm run regen        # 由数据库重建 styles/lqip.css（改了图片数据后必须跑）
npm start            # http://127.0.0.1:3000（前台 /，后台 /admin）
npm run dev          # --watch 自动重启
```

**没有测试框架**（无 test 脚本，不要自建脚手架）。验证按手工冒烟口径：

```bash
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/                  # 前台各页应 200
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/api/admin/photos  # 未登录应 401
```

## 大局架构

- **唯一的 Node 工程在 `server/`**；仓库根目录的 `*.html` 是静态站时期遗留物，仅供视觉参考，**运行时页面由 `server/views/*.ejs` 渲染——改前台页面改 EJS，不是根目录 HTML**。
- **请求管线**（`server/src/index.js`，装配顺序不能乱）：body 解析（2MB 上限）→ 每请求 CSP nonce → 重复斜杠 301 折叠 → 安全响应头 → 静态资源 → `attachAdmin` 会话解析 → 站点上下文（res.locals 注入 settings/albums/helpers）→ 后台 API `/api/admin/*` → 后台页面入口 → 前台 SSR → 404 → 错误处理。
- **数据层**：`models/` 是唯一写 SQL 的地方；`db/index.js` 提供 `all/one/run/scalar/tx` 薄封装（tx 回调抛错即回滚，**不支持嵌套事务**）。迁移文件 `db/migrations/NNN_name.sql` 按文件名升序各跑一次，**已应用的迁移不许改**（checksum 校验），改结构就新增文件。
- **图片不进数据库**：库里只存 `file_base` + 元数据，磁盘文件按 `{slug}.jpg / -md.jpg / -sm.jpg` 推导（`assets/images/`）。slug 即磁盘文件基准名，改 slug 会重命名全部派生文件——已上线照片不要改 slug。
- **图片管线**（`services/imaging.js`）：上传一张原图 → sharp 产出三档尺寸 + 20px LQIP data-URI + EXIF 提取（GPS 刻意不落库）。`services/storage.js` 是存储抽象，换 OSS 只改它和成像输出路径。
- **前台交互**（`scripts/main.js` 单文件，编号分节 01/02/03… 组织）：每个模块先检查 DOM 存在性，不存在直接返回。灯箱条目的 `data-*` 结构由 SSR（`server/views/partials/shot-grid.ejs`）与画廊 `?partial=1` JSON 片段共用同一份模板保证一致。
- **后台前端**（`server/public/admin/admin.js` 原生 SPA，零框架零构建）：`on()` 绑定随渲染失效（renderSignal AbortController），`#modal` 是单例（需要第二层弹窗时做内联展开面板，不要叠弹窗）。后台 API 一律 `requireAuth`，写操作再过 `requireCsrf`（双提交令牌，请求头回传）。

## 关键约定（违反会踩坑）

1. **`styles/lqip.css` 是生成物，勿手改**——改数据库或图片后跑 `npm run regen`。
2. **零依赖偏好**：能用 Node 内置就不用第三方（`node:sqlite`、`crypto.scrypt`、手写 Cookie 解析）；新增依赖前先确认内置确实不够。
3. **全部注释、文档、界面文案用中文**；文件头普遍带「为什么这么做」的说明注释——注释解释**为什么**，不复述代码做了什么，改动时保持这个习惯。
4. **渐进增强**：前台无 JS 必须仍完整可读（隐藏态只挂在 `.js` class 下；画廊网格有 `<noscript>` 兜底）。
5. **安全红线**（详见 AGENTS.md 第七节）：口令只走 scrypt 格式串；会话库只存 token 的 SHA-256；`TRUST_PROXY=1` 才信 `X-Forwarded-For`；`server/data/` 绝不进版本库、绝不 rsync 覆盖线上（同步命令必须 `--exclude server/data`）。
6. **`scripts/crop-ai-label.py` 非幂等**（每跑一次再裁底部 9%），处理无水印照片时把 `BOTTOM_CUT` 改成 0。
7. `assets/images/` 里现有 12 张图是 **AI 生成占位图，不是真实摄影作品**，上线前必须替换。

## 部署速览

Nginx 在前（TLS + 静态直发 + 页面微缓存 60s），Node 只听 `127.0.0.1:3000`；systemd 服务 `photography-cms`。同步：`rsync -avz --exclude node_modules --exclude server/data ./ root@<IP>:/var/www/photography/`。备份 = 拷 `server/data/` + `assets/images/`。完整步骤见 `docs/阿里云部署指南.md`。
