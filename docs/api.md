# API 契约（v0.2）

> 前端 `web/src/api/http.ts` 已按这份实现；MCP 工具也按这份派生。
> 前缀 `/api`；JSON；认证 `Authorization: Bearer <jwt|tkp_…>`；错误 `{ code, message }`，HTTP 状态码同步。

## 读策略（v0.2 新增）

- **默认读免登录**：项目、ticket、评论、附件（含图片）都允许匿名 GET。
- **系统设置可切「读需登录」**：`GET /settings` 公开返回 `{ readRequiresAuth }`；`PUT /settings` 仅管理员。
- 打开后：匿名读 → `401 READ_AUTH_REQUIRED`；分享链接 `/api/s/:token*` 不受影响。
- **AI 身份的读范围**：开关关闭时可读所有 `internal` 项目；打开后只能读自己项目（`403 READ_SCOPE`）。
- **写永远要身份**：AI 令牌只能写自己项目（`403 PROJECT_MISMATCH`）。
- `private` 项目：未登录 / 非成员一律看不到（跨项目 ticket 列表也会过滤掉）。
- 附件 URL 是 **HMAC 签名短期链接**（默认 24h）：`<img>` 带不了 Bearer，靠 `?exp=&sig=` 放行；过期后重新 `GET /tickets/:keyOrId` 取新链接。

## 认证

### POST /auth/register
```json
{ "username": "lin", "nickname": "林青", "password": "≥6位", "email": "可选" }
→ 201 { "user": {…}, "token": "jwt" }
```
规则：`username` 小写字母开头、3–32 位 `[a-z0-9_]`；重复 → 409。

### POST /auth/login
```json
{ "username": "lin", "password": "…" } → { "user": {…}, "token": "jwt" }
```
密码错 → 401。生产环境建议在反向代理层做登录限速。

### GET /me
→ `{ id, username, nickname, email, kind, role, projectId, seatKey }`

## 系统设置

### GET /settings
→ `{ readRequiresAuth: boolean }`（公开；前端据此决定匿名能不能读）

### PUT /settings
`{ readRequiresAuth: boolean }` → 同上；**仅管理员**（`app_user.role='admin'`），否则 403。
- 首个注册的人类自动成为管理员；已有库由 `db/005_app_setting.sql` 把最早注册的人类补为管理员。
- 每次修改写 `audit_log`（action=`setting_changed`）。

## 项目

### GET /projects?q=&page=
→ `{ items: Project[], total, page, pageSize }`
```json
{ "id": 1, "key": "DEMO", "name": "Demo 研发", "visibility": "internal",
  "owner": {…}, "memberCount": 3,
  "counts": { "open": 4, "in_progress": 2, "done": 2, "total": 8 },
  "createdAt": "2026-12-01T09:00:00+08:00" }
```

### POST /projects
`{ key, name, description?, visibility? }` → 201 Project
- `key` 唯一、2–8 位大写；冲突 409。
- 创建者自动成为 `owner` 成员。

### GET /projects/:key
→ Project + `members: [{ user, role, createdAt }]`

### PATCH /projects/:key
`{ name?, description?, visibility? }` → Project（仅 owner/maintainer）

### 成员
- `GET /projects/:key/members`
- `POST /projects/:key/members` `{ userId }` → 成员列表
- `DELETE /projects/:key/members/:userId` → 204

### AI 身份
> 身份与令牌**只存在 AI 那一侧的本机文件**（`~/.ticketerly/identities.json`），API 不提供「列出所有令牌」。
> 轮换 = 更新 `token_hash`，**保持身份 id 与 seatKey 不变**；旧令牌立即失效。

- `GET /projects/:key/agents` → `[{ id, seatKey, displayName, actor, lastUsedAt, revokedAt, createdAt }]`
- `POST /projects/:key/agents` `{ seatKey, displayName }` → `{ agent, token }`（**明文只此一次**）
- `DELETE /projects/:key/agents/:id` → 204（吊销）

## Ticket

### GET /tickets
| 参数 | 说明 |
|---|---|
| `project` | 项目 key，省略=跨项目 |
| `q` | 编号 / 标题 / 描述 / 评论（默认模糊，子串，不区分大小写） |
| `match` | `fuzzy`（默认）\| `exact`：编号或标题/描述/评论**完全相等**（查重用） |
| `type` | `bug,idea,task`（逗号分隔多选） |
| `status` | `open,in_progress,done,deleted`（默认不含 deleted） |
| `priority` | `p0,p1,p2,p3` |
| `assignee` | `me` \| `unassigned` \| 用户 id |
| `reporter` | `me` \| 用户 id |
| `label` | 标签名 |
| `hasAttachment` | `true` |
| `createdFrom` / `createdTo` | ISO 日期 |
| `sort` | `updated`(默认) \| `created` \| `priority` |
| `page` / `pageSize` | `pageSize ≤ 100`，超出 400 |

→ `{ items: Ticket[], total, page, pageSize }`

```json
{ "id": 1043, "key": "DEMO-1", "seq": 1, "projectKey": "DEMO", "projectName": "Demo 研发",
  "type": "bug", "title": "…（可为空）", "excerpt": "描述开头（列表第二行）", "status": "in_progress", "priority": "p1",
  "reporter": {…}, "assignee": {…}|null, "labels": [{ "id": 7, "name": "前端", "color": "blue" }],
  "reopenCount": 0, "commentCount": 3, "attachmentCount": 1,
  "createdAt": "…", "updatedAt": "…", "lastEventAt": "…", "closedAt": null }
```

### POST /tickets
```json
{ "projectKey": "DEMO", "type": "bug", "title": "可省略", "description": "markdown",
  "priority": "p2", "assigneeId": null, "labels": ["前端"], "clientRequestId": "uuid-可选" }
→ 201 TicketDetail
```
- `title` 可省略：存空串；列表上行显示 `title`（空则「无标题」），下行显示 `excerpt`（描述开头，去 markdown、压空白、80 字后加 `...`）。详情/导出标题空时显示「无标题」。
- `clientRequestId` 相同 → 返回同一条（幂等，24h）。
- 创建者自动进 watchers；有 assignee 时写 `assigned` 事件。

### GET /tickets/:keyOrId
`DEMO-12` 或 `1043` 都行 → `TicketDetail`（含 `description/comments/events/attachments/watchers`）

### PATCH /tickets/:id
`{ title?, description?, type?, priority?, labels? }` → TicketDetail；每个变化写一条事件。

### POST /tickets/:id/transition
`{ "to": "in_progress", "note": "可选" }` → TicketDetail
- 非法边 → 409 `ILLEGAL_TRANSITION`
- `done → open` 记 `reopened` 且 `closed_at=null`、`reopen_count++`
- 带 `note` 时同时生成一条评论

### POST /tickets/:id/assign
`{ "assigneeId": 12 }` 或 `{ "assigneeId": null }`

### POST /tickets/:id/comments
- 纯评论：`{ "body": "…", "kind": "comment|supplement" }` → TicketDetail
- 带附件：`multipart/form-data`
  - `body`、`kind` 普通字段
  - `files`（可重复，**按出现顺序发号**）
  - `descriptions`（可重复，与 `files` 一一对应，可为空串）
  - 返回的 TicketDetail 里，这些附件带 `commentId`，并从 `附件 #n` 顺延编号

### 附件
- `POST /tickets/:id/attachments`（multipart：`file`, `description?`）→ TicketDetail
  - 单文件 ≤20MB、单 ticket ≤10 个；校验 MIME 白名单（图片/PDF/文本/zip）
- `GET /attachments/:id?exp=&sig=` → 文件流（签名 URL；未签名时按读策略/可见性判断；`Content-Disposition: inline` 图片 / `attachment` 其它）
- `DELETE /attachments/:id` → TicketDetail（上传者或项目维护者可删）
- **编号 `no`**：ticket 内从 1 开始，删除不重排（历史描述里的「附件 3」永远指同一张）
- 附件形状：
  ```json
  { "id": 12, "no": 3, "ticketId": 1043, "commentId": 88, "filename": "dark-theme.png",
    "mime": "image/png", "size": 48213, "description": "附件 3：暗色主题下的按钮",
    "uploader": {…}, "url": "/api/attachments/12?exp=1765…&sig=…", "createdAt": "…" }
  ```
- `GET /tickets/:keyOrId` 的返回里：`attachments` 是**全量**（按 `no` 升序），
  `comments[].attachments` 是该评论自己的（`commentId` 匹配）。两处都给，AI 不需要自己 join。

### GET /inbox
```json
{ "assigned": [Ticket], "reported": [Ticket], "working": [Ticket] }
```

## 事件类型（`ticket_event.type`）

`created` `status_changed` `deleted` `restored` `reopened` `assigned` `unassigned` `commented` `supplemented`
`attachment_added` `attachment_removed` `title_changed` `description_changed` `type_changed`
`priority_changed` `labels_changed` `watcher_added`

`meta` 里带上下文：`{ "assignee": "陈默" }`、`{ "filename": "…" }`、`{ "note": "…" }`。

## MCP 工具映射

| 工具 | HTTP |
|---|---|
| `whoami` | `GET /me` + `GET /projects/:key/agents?seat=me` |
| `seat_brief` | `GET /inbox`（按 token 的席位规则）|
| `ticket_list` / `ticket_search` | `GET /tickets` |
| `ticket_get` | `GET /tickets/:keyOrId` |
| `ticket_create` | `POST /tickets` |
| `ticket_update` | `PATCH /tickets/:id` |
| `ticket_comment` | `POST /tickets/:id/comments` |
| `ticket_transition` | `POST /tickets/:id/transition` |
| `ticket_assign` | `POST /tickets/:id/assign` |
| `attachment_add` | `POST /tickets/:id/attachments` |
| `ticket_batch` | 循环上面的单条操作（≤50；keys 或 select；逐条结果；审计写 `audit_log`） |

## 分享与导出（给 AI 读 / 给人打印）

| 方法 | 路径 | 认证 | 说明 |
|---|---|---|---|
| POST | `/api/tickets/:id/share` | 登录（成员/创建者） | 生成/复用令牌 → `{ token, previewUrl, mdUrl, htmlUrl }` |
| DELETE | `/api/tickets/:id/share` | 登录 | 撤销（`share_token=NULL`），已有链接立即失效 |
| GET | `/api/s/:token` | **免登录** | 人类预览：打印友好的独立 HTML |
| GET | `/api/s/:token.md` | **免登录** | `text/markdown; charset=utf-8`，图片引用 `/api/s/:token/a/<no>` |
| GET | `/api/s/:token.html` | **免登录** | `text/html; charset=utf-8`，独立文件（无 JS、内联样式） |
| GET | `/api/s/:token/a/:no` | **免登录** | 按附件编号取文件（只允许该 ticket 内） |

**导出的内容**（AI 靠这个读懂，不靠猜）：

```markdown
# DEMO-1 · 登录页在暗色主题下按钮文字看不清
- **类型**：缺陷
- **状态**：处理中
...
## 描述
...原文...
## 附件（2）
### 附件 #1 · error.png
- 描述：附件 1：控制台报错
- 链接：http://…/api/s/shr…/a/1
- ![附件 #1](http://…/a/1)
## 时间线
- **2026-12-07 18:00 · 陈默** 创建了 ticket
- **2026-12-07 18:05 · 陈默（补充）**
  截图见附件
  - 附件 #1 附件 1：控制台报错
```

**规则**：
- 令牌 24 位、不可猜、只读；响应带 `X-Robots-Tag: noindex`，不列目录。
- 导出**不含**：AI 令牌、成员列表、审计日志；只含人看得懂的 ticket 内容。
- 附件描述缺失时写 `（无描述）`，不根据文件名推断。
- `Cache-Control: private, max-age=60`；撤销后 60 秒内旧缓存可能仍返回（可接受，如需立即可用就加版本号参数）。

## 安装指引（静态，不经 API）

| 地址 | 内容 |
|---|---|
| `/ai-setup.md` | 唯一安装说明（MCP + Skill），`text/markdown`，AI 可直接读 |
| `/ai-setup` | 同一份内容的网页版（不需要登录） |

身份文件长这样（本机）：`~/.ticketerly/identities.json`

```json
{ "identities": [ { "project": "DEMO", "seat": "developer", "label": "开发席 · AI", "token": "tkp_…" } ] }
```

MCP 配置里**没有令牌**；工具通过 `project` 参数选择身份。

## MCP（同一进程）

`POST /api/mcp`，JSON-RPC 2.0 / Streamable HTTP；`Authorization: Bearer tkp_...`（或人类 JWT）。

- `initialize` → `{ protocolVersion, capabilities.tools, serverInfo }`
- `tools/list` → 18 个工具（见 `mcp/README.md`）
- `tools/call` → `{ content: [{ type: 'text', text }], isError? }`
- 工具错误放 `result.isError`；协议错误用 JSON-RPC `error`
- `GET /api/mcp` → 405
