# Ticketerly 接入指引（给 AI 读，也给人看）

> 适用于**任何支持 MCP 的编码 agent**。MCP 跑在服务器上，**客户端不用装任何东西**——
> 填一个 URL + 一个令牌就能用。令牌代表「谁、在哪个项目、什么席位」。
> 版本：v0.5（2026-12-11）。所有项目、所有人共用这一份。
> Skill 文件带版本号；服务端升级后，AI 调 `server_info` 会发现自己的 Skill 旧了并提醒你重新下载，**不需要你记版本**。

## 0. 三样东西

| 东西 | 从哪来 |
|---|---|
| **MCP 地址** | `<服务器>/api/mcp`（HTTP，POST，JSON-RPC） |
| **Skill 地址** | `<服务器>/skill/ticket/SKILL.md` |
| **身份令牌** | 页面「AI 接入 → 复制给 AI」，形如 `tkp_<项目>_<席位>_...` |

- MCP 与 Skill **装一次、所有项目共用**；
- **身份由令牌决定**：换项目/换席位就是换一个令牌（配置里加一条 server 条目）；
- 令牌只放在你这台机器的 MCP 配置里，不要贴进 ticket、日志、仓库。

## 1. 加 MCP（一次性，填 URL）

把下面这段加到你的 AI 工具读取 MCP 配置的地方（各工具位置不同，按它的文档放）：

```json
{
  "mcpServers": {
    "ticketerly-dev": {
      "type": "http",
      "url": "http://<服务器>:8080/api/mcp",
      "headers": {
        "Authorization": "Bearer tkp_<项目>_<席位>_xxxxxxxx"
      }
    }
  }
}
```

- **一个身份一条**：又一个项目/席位，就再加一个名字不同的条目（`ticketerly-review` …）。
- 有些工具用命令行加：`--transport http <名字> <url>` + 一个 `Authorization` 头，等价。
- 只支持 stdio 的老客户端：用任意 HTTP 桥（如 `mcp-remote`）转一下即可，服务端不变。

## 2. 装 Skill（一次性）

```bash
# 下载后放进你的 agent 的 skills 目录
curl -fsSL http://<服务器>:8080/skill/ticket/SKILL.md -o SKILL.md
```

放法按你的工具选一种：

1. 有 skills/技能目录的：放到 `ticket/SKILL.md`；
2. 有「项目规则 / 系统提示 / 自定义指令」的：把正文贴进去；
3. 只能读文件的：让它每次会话开头读一次这个 URL。

内容只有一套，不绑定任何特定产品。

## 3. 验证

1. `whoami` → 应返回项目、席位、显示名；
2. `seat_brief` → 本席位在这个项目里等你处理的 ticket；
3. `ticket_get` 一条 → 能看到描述、附件表（`attachments[].no`）与时间线。
4. `server_info` → 对比 `skillVersion` 与你本地 Skill 的版本，旧了要重新下载。

失败时：

| 错误 | 含义 | 怎么办 |
|---|---|---|
| `UNAUTHORIZED` | 令牌无效/被吊销 | 让用户在页面轮换后再复制 |
| `PROJECT_MISMATCH` | 令牌与请求的 project 不一致 | 用该项目的令牌，或去掉 project 参数 |
| `NEED_PROJECT` | 令牌不带项目（人类令牌） | 工具参数补 `project` |
| `ILLEGAL_TRANSITION` | 状态流转非法 | 按 open → in_progress → done，重开是 done → open |

## 4. 多项目、多身份

- 一个令牌 = 一个项目 + 一个席位；工具里的 `project` 可省略（用令牌自带的）。
- 同一项目可并存开发 / 审查两个身份，配置里加两条 server。
- 想用人类账号临时试：登录拿 JWT，同样以 `Bearer` 调 `/api/mcp`，但工具必须带 `project`。

## 5. 不要做的事

- 不要把令牌写进 ticket 描述、评论、附件名、日志、提示词。
- 不要拿一个项目的令牌去操作另一个项目（会 403 并记审计）。
- 没有身份/令牌失效时照实说，不要假装读到了数据。
- 不要把令牌提交进 git。
