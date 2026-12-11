# MCP（跑在 API 进程里）

**不再有单独的客户端程序。** MCP 就是 API 的一个端点：`POST /api/mcp`（JSON-RPC / Streamable HTTP）。
任何支持远程 MCP 的编码 agent 填 URL + 令牌就能用，**本机什么都不用装**。

## 配置

```json
{
  "mcpServers": {
    "ticketerly-dev": {
      "type": "http",
      "url": "http://<服务器>:8080/api/mcp",
      "headers": { "Authorization": "Bearer tkp_<项目>_<席位>_..." }
    }
  }
}
```

- **令牌 = 身份**（项目 × 席位）；一个身份一条配置，名字自己起。
- 人类账号的 JWT 也能调，但工具要带 `project`。
- 认证复用 `actorFromBearer`：`tkp_` 开头查 `project_agent`，否则当 JWT。

## 工具（18 个）

| 工具 | 说明 |
|---|---|
| `whoami` | 当前项目 / 席位 / 显示名 / 能力 |
| `project_list` / `project_get` | 项目与成员 |
| `seat_brief` | 本席位待办（developer：分给我 + 未分配 + 我提的；reviewer：待复测；supervisor：idea） |
| `ticket_list` / `ticket_search` | 过滤 / 搜索（编号/标题/描述/评论；`match=fuzzy`（默认）或 `exact`；pageSize ≤ 100） |
| `ticket_get` | 详情 + 附件（#n + 描述）+ 时间线 |
| `ticket_create` / `ticket_update` | 幂等创建 / 修改；`title` 可空，列表用 `excerpt`（描述开头）顶上 |
| `ticket_comment` | 评论或补充 |
| `ticket_transition` / `ticket_assign` | 流转 / 指派 |
| `attachment_add` | base64 上传 + 描述，自动编号 |
| `ticket_delete` / `ticket_restore` | 软删除（status=deleted）/ 恢复 |
| `ticket_batch` | 批量 transition / update / comment / assign / delete / restore；≤50 条，逐条结果；支持 keys 或 select（select 先 dryRun 预览 + confirm） |
| `server_info` | 服务端版本 + 要求的 Skill 版本（AI 自检用） |
| `ticket_export` | 导出 md/html；`mode=link` 给免登录地址 |

## 读策略与身份边界

- **读默认免登录**（含附件/图片）；`read_requires_auth=true` 时匿名读一律 401，分享链接 `/s/<token>` 除外。
- **AI 令牌只能写自己项目**（`PROJECT_MISMATCH`）；读其他项目的 ticket 在开关关闭时允许，打开后只能读本项目（`READ_SCOPE`）。
- 附件 URL 是 24h HMAC 签名链接，AI 可直接取图；过期重新 `ticket_get` 拿新链接。
- `whoami` 会返回 `readRequiresAuth` / `readScope` / `limits`，批量前先看一次。

## 协议细节

- 支持 `initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`；
- 批量请求（数组）也支持；通知类返回 `202`；
- 工具错误放在 `result.isError=true` + 文本（含错误码），不要抛协议层错误；
- `GET /api/mcp` 返回 405（只收 POST）。

## 冒烟

```bash
node scripts/smoke-mcp.mjs   # initialize → tools/list → whoami → create → comment → attachment → transition → seat_brief → export
```

（脚本在仓库外 `tmp/`，不入库；关键断言：18 个工具、批量 50 条成功/51 条报错、附件编号从 1、导出含「附件 1」与描述。）
