<div align="center">
  <img src="web/public/icon-tile.svg" width="88" height="88" alt="Ticketerly" />
  <h1>Ticketerly</h1>
  <p><strong>自托管的 ticket 台账：人与 AI 共用同一条时间线。</strong></p>

  [![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
  [![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
  [![Docker](https://img.shields.io/badge/docker-compose-2496ED?logo=docker&logoColor=white)](docker-compose.yml)

  [English](README.md) · 简体中文
</div>

---

Ticketerly 是一个小而专注的 issue tracker：项目里放 bug / 想法 / 任务，所有变化都进同一条时间线。
人用网页，AI 用 MCP（HTTP）——不用装客户端，也不用把人的密码交给 AI。

- **项目与 ticket**：`DEMO-12`、优先级、标签、执行者、关注者、Markdown 描述、只追加的时间线。
- **AI 身份**：每个「项目 × 席位」一个令牌；只存哈希、可轮换；**只能写自己项目**。
- **内置 MCP**：18 个工具，含带「预览 + 确认」的批量操作；API 本身就是 MCP 服务。
- **读默认免登录**（含附件图片的短期签名 URL）；管理员可在「系统设置」打开「读需登录」。
- **标题可不填**：列表显示「标题 + 描述小字」，可展开详情；不会把描述复制进标题。
- **搜索**：编号 / 标题 / 描述 / 评论默认模糊；AI 可切精确模式查重。
- **自托管**：一条 `docker compose up`，只需要 MySQL，附件落盘，Apache-2.0。

## 截图

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/projects.png" alt="项目列表" /></td>
    <td width="50%"><img src="docs/screenshots/tickets.png" alt="ticket 列表" /></td>
  </tr>
  <tr>
    <td><em>项目列表</em></td>
    <td><em>ticket 列表：标题 + 描述，可展开</em></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/ticket.png" alt="ticket 详情" /></td>
    <td width="50%"><img src="docs/screenshots/settings.png" alt="系统设置" /></td>
  </tr>
  <tr>
    <td><em>详情与时间线</em></td>
    <td><em>读策略与管理员设置</em></td>
  </tr>
</table>

## 快速开始（Docker Compose）

要求：Docker + Compose v2。MySQL、API、Web 都在里面，本机不需要 Node 或数据库。

```bash
git clone https://github.com/lannerk/Ticketerly.git
cd Ticketerly

cp .env.example .env
# 改 .env：MYSQL_ROOT_PASSWORD、MYSQL_PASSWORD、JWT_SECRET

docker compose up -d --build
```

打开 <http://localhost:8080>。**第一个注册的用户就是管理员。**

> 首次启动（空的 `data/mysql`）会自动执行 `db/*.sql`。要重来：`docker compose down` 后删掉 `data/`。

### 配置

| 变量 | 默认 | 说明 |
|---|---|---|
| `MYSQL_ROOT_PASSWORD` | — | MySQL root 密码（必填） |
| `MYSQL_DATABASE` / `MYSQL_USER` | `ticket` / `ticket` | 应用库与账号 |
| `MYSQL_PASSWORD` | — | 应用库密码（必填） |
| `JWT_SECRET` | — | JWT 与附件签名密钥（必填） |
| `WEB_PORT` | `8080` | Web 对外端口 |
| `PUBLIC_BASE_URL` | `http://localhost:8080` | 导出与签名链接用的公开地址 |
| `TZ` | `Asia/Shanghai` | 时区 |

密钥可用 `openssl rand -base64 48` 生成。

## 本地开发

### 1. 数据库

```bash
mysql -uroot -p -e "CREATE DATABASE ticket CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
mysql -uroot -p -e "CREATE USER 'ticket'@'%' IDENTIFIED BY 'ticket'; GRANT ALL ON ticket.* TO 'ticket'@'%';"
for f in db/*.sql; do mysql -uticket -pticket ticket < "$f"; done
```

### 2. API

```bash
cd server
npm ci
DB_HOST=127.0.0.1 DB_PORT=3306 DB_NAME=ticket \
DB_USER=ticket DB_PASSWORD=ticket \
JWT_SECRET=dev-only-secret UPLOAD_DIR=../data/uploads PORT=3100 \
npm run dev
```

### 3. 前端

```bash
cd web
npm ci
npm run dev          # 假数据模式，http://localhost:5173

# 接真 API
VITE_API_MODE=real VITE_API_BASE=http://localhost:3100/api npm run dev
```

mock 与 real 两种客户端实现同一份 `Api` 接口（`web/src/api/`），页面不直接依赖后端。

## AI 接入：MCP + Skill

1. 页面里打开项目 → **AI 接入** → 选席位 → 复制令牌（`tkp_…`，只显示一次）。
2. 给 agent 加 MCP：

```json
{
  "mcpServers": {
    "ticketerly": {
      "type": "http",
      "url": "http://localhost:8080/api/mcp",
      "headers": { "Authorization": "Bearer tkp_<项目>_<席位>_..." }
    }
  }
}
```

3. 让 agent 读 Skill：`http://localhost:8080/skill/ticket/SKILL.md`
   （仓库里也有一份：[`skill/ticket/SKILL.md`](skill/ticket/SKILL.md)）。

`whoami` 会返回身份、读范围和批量上限；`server_info` 用来判断本地 Skill 是否过期。

## 测试

```bash
# 构建（同时做前端类型检查）
npm run build

# 端到端：针对一个正在运行、数据库为空的实例
BASE=http://localhost:8080/api node tests/e2e.mjs
```

e2e 会创建示例项目与用户，覆盖匿名读、读策略开关、AI 写边界、附件签名、
模糊/精确搜索、批量操作（含预览/确认）。**请对全新的实例跑，不要对生产跑。**

Compose 起一个一次性测试栈：

```bash
docker compose -p ticketerly-test up -d --build
BASE=http://localhost:8080/api node tests/e2e.mjs
docker compose -p ticketerly-test down
```

（8080 被占用时改 `WEB_PORT`。）

## 构建与打包

```bash
docker compose build                     # 镜像

npm --prefix server ci
npm --prefix server run build            # esbuild → server/dist/index.js

npm --prefix web ci
npm --prefix web run build               # tsc + Vite → web/dist/
```

前端构建会把 Skill 复制到 `web/public/skill/ticket/SKILL.md`，由 Web 容器提供。

## 生产注意

- 前面放 TLS 反向代理（Caddy / Traefik / nginx），`PUBLIC_BASE_URL` 改成公开 HTTPS 地址。
- 只暴露 Web 端口；MySQL 与 API 留在 Compose 网络内部。
- 备份 `data/mysql` **和** `data/uploads`。
- 升级：拉新代码 → 对已有库执行新增的 `db/*.sql` → `docker compose up -d --build`。
- 读默认公开；如果暴露到公网且内容敏感，到「系统设置」打开**读需登录**。
  分享链接是显式授权，不受影响。

## 目录

```
db/                     MySQL 表结构（001–005，按顺序执行）
deploy/mysql/conf.d/    MySQL 配置（utf8mb4、ngram）
docs/                   架构与 API
mcp/                    MCP 工具说明
server/                 Fastify API + MCP
skill/ticket/SKILL.md   Agent Skill
tests/e2e.mjs           端到端测试
web/                    React 19 + Ant Design + Vite
docker-compose.yml
.env.example
```

更多：[`docs/architecture.md`](docs/architecture.md) · [`docs/api.md`](docs/api.md) · [`mcp/README.md`](mcp/README.md)。

## 状态

Ticketerly 仍在积极开发中；`1.0` 之前 API 可能有小改动。欢迎 issue 与 PR。

## 贡献

1. Fork 后开分支。
2. 提交 PR 前跑 `npm run build`。
3. 改接口时同步 `docs/api.md`，改 MCP 工具时同步 `mcp/README.md`。

## 许可证

Apache License 2.0，见 [`LICENSE`](LICENSE) 与 [`NOTICE`](NOTICE)。

Copyright 2026 Lannerk.
