# 晋北自驾 · 行程管理

一个带账号体系的行程规划 Web 应用：登录、创建行程、可视化编辑（时间轴 + 地图 + 真实路线）。

## 技术栈

- **运行时**：Cloudflare Workers（Static Assets + API）
- **数据库**：Cloudflare D1（SQLite）
- **认证**：自建邮箱 + 密码，PBKDF2-SHA256，HttpOnly Cookie 会话；注册已关闭，账号由归属人分配
- **前端**：原生 JS + Leaflet + 高德瓦片，无构建步骤

## 目录

```
src/worker.js      API：注册 / 登录 / 会话 / 行程 CRUD + 静态资源回退
src/template.js    「晋北 · 元旦自驾」模板数据（新建行程时使用）
public/            index.html 登录与行程列表、trip.html 行程视图
public/*.js        前端：app.js（渲染）、map.js（地图）、route.js（OSRM 路线）、table.js（表格编辑）
schema.sql         D1 表结构：users / sessions / trips
wrangler.jsonc     部署配置
```

## 本地开发

```bash
pnpm install
node node_modules/wrangler/bin/wrangler.js d1 execute trip-db --local --file=schema.sql
node node_modules/wrangler/bin/wrangler.js dev
```

打开 http://127.0.0.1:8787

## 部署

```bash
# 1. 建 D1，把返回的 database_id 填进 wrangler.jsonc
node node_modules/wrangler/bin/wrangler.js d1 create trip-db

# 2. 建表
node node_modules/wrangler/bin/wrangler.js d1 execute trip-db --remote --file=schema.sql

# 3. 发布
node node_modules/wrangler/bin/wrangler.js deploy
```

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | /api/auth/register | 已关闭（返回 403） |
| POST | /api/auth/login | 登录 |
| POST | /api/auth/logout | 退出 |
| GET | /api/auth/me | 当前用户 |
| GET | /api/trips | 行程列表 |
| POST | /api/trips | 新建（带模板） |
| GET | /api/trips/:id | 读取整份行程 |
| PUT | /api/trips/:id | 保存（带 version，冲突返回 409） |
| DELETE | /api/trips/:id | 删除 |

## 数据模型

`trips.data` 存整份 JSON（meta / days / items / budget / checklist / tips），
`version` 做乐观锁：两人同时改，后提交的会拿到 409 提示刷新。

## 成员共享规则

| 角色 | 能做什么 |
|---|---|
| owner 归属人 | 一切：编辑、分配成员、改角色、移除成员、删除行程 |
| editor 可编辑 | 查看 + 修改行程内容，不能管理成员 |
| viewer 只读 | 只能查看，不能保存 |

- 新建行程的人自动成为 owner
- owner 在行程页点「成员」按邮箱添加成员；如果对方没有账号，填一个初始密码即可同时建号
- 成员可自行退出；owner 不能退出
- 只有 owner 能删除行程
- 保存带 version 乐观锁，冲突返回 409 并提示刷新

## 内定账号

见 seed.sql（部署时用 wrangler d1 execute trip-db --remote --file=seed.sql 写入）

## 编辑体验

行程页右上角「编辑」进入编辑模式：

- 每个地点出现 ↑ ↓ 编辑 删 操作，每天底部「＋ 添加地点」
- 点「编辑」打开弹层，改时间、标题、类型、说明、票价等字段
- 地点不用手填经纬度：「地图选点」打开地图，搜索地点或直接在地图上点一下即可
- 地点搜索使用 OpenStreetMap Nominatim（公开接口，有频率限制，适合个人使用）

## Android App

ndroid/ 是 WebView 壳工程，可离线本地构建（不依赖 Gradle）：

- shanxi-trip-assistant.apk 是已签名安装包（minSdk 26 / target 35，包名 com.shanxitrip.app）
- 构建工具：Android SDK platform-35 + build-tools 34（aapt2 / d8 / zipalign / apksigner）
- 功能：启动页 → WebView 加载站点；geo: 导航链接交给系统地图 App 选择；外链走浏览器；返回键先回退网页历史；加载失败显示重试页
- 签名：elease.jks（密码 shanxi2027，仅演示用）

## 地点搜索（高德）

Worker 里 /api/place/search 与 /api/place/near 走高德 Web 服务 REST，
Key 存在 Worker secret AMAP_KEY（.dev.vars 仅本地开发用，已在 .gitignore）。
