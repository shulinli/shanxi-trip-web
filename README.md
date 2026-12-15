# 晋北自驾 · 行程管理

一个带账号体系的行程规划 Web 应用：登录、创建行程、可视化编辑（时间轴 + 地图 + 真实路线）。

## 技术栈

- **运行时**：Cloudflare Workers（Static Assets + API）
- **数据库**：Cloudflare D1（SQLite）
- **认证**：自建邮箱 + 密码，PBKDF2-SHA256，HttpOnly Cookie 会话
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
| POST | /api/auth/register | 注册并登录 |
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
