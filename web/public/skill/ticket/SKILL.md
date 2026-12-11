---
name: ticket
version: 0.5.0
description: 用 Ticketerly 的 MCP 工具查/建/改/流转/批量处理 ticket。用户说「用 ticket 的 skill」「看这个项目的 ticket」「有什么没处理」「把这一批关掉」或粘贴了一段含令牌的接入串时使用。不绑定项目与身份。
---

# Ticketerly Skill

版本：**0.5.0**（服务端会告诉你要不要更新，见第 0.5 节）

MCP 跑在服务器上，**客户端不用装**；MCP 与 Skill 只配一次，所有项目共用。
项目与席位由 **MCP 配置里的令牌** 决定，不是安装时的参数。
安装说明只有一个地址：`<服务器>/ai-setup.md`。

## 0. 先弄清楚「我是谁、在哪个项目」

| 工具 | 什么时候用 |
|---|---|
| `whoami` | 每次开场；返回当前身份（`project` / `seat` / `displayName`）与可用身份列表 |
| `project_list` | 换个项目看的时候用；身份由令牌决定，不能临时切 |

- **令牌决定身份**：`whoami` 返回的 project/seat 就是当前身份。
- **读范围**：默认可读其他项目的 ticket；如果 `whoami.readRequiresAuth=true`，`readScope` 就是你能读的**唯一项目**（其他项目一律 `READ_SCOPE`）。
- **写范围**：永远只能写 `whoami.project` 的 ticket（跨项目写报 `PROJECT_MISMATCH`）。
- **报 `UNAUTHORIZED`**：停下来告诉用户去页面轮换令牌，**不要假装读到数据**。
- 用户说「项目 DEMO」→ 之后所有工具调用都带 `project="DEMO"`。

## 0.5 版本自检（每次开场，先做）

1. 调用 `server_info` → 拿到 `version`、`skillVersion`、`skillUrl`。
2. 和本文件顶部的 `版本` 比：
   - **相同**：继续。
   - **本地旧了**：**先停下来**告诉用户：「我的 Skill 是 x.y.z，服务端是 a.b.c，请重新下载 <skillUrl> 覆盖旧文件」。
     不要用旧规则硬跑新服务端。
3. 用户更新完，再重新读一遍 SKILL.md，从第 1 节继续。

## 1. 开场（每次都做）

1. `whoami` → 确认项目 / 席位 / 权限。
2. `seat_brief(project)` → 本席位该看的列表：
   - **developer**：分给我且未结束的 bug/task（`in_progress` 优先，`open` 次之）
   - **reviewer**：待复测的 bug（`status=done`）+ 我提的
   - **supervisor**：`idea` 且未处理的 + 全项目概览
   - **maintainer**：项目里所有未结束的（只读为主）
3. 用一句话汇报：「DEMO 里等你的是 3 条：DEMO-3（P1，未分配）、…」，然后问先做哪条。
   没有偏好时按「P0/P1 → 最近更新」排，不要一次全做。

## 2. 干活

| 你要做的 | 工具 | 注意 |
|---|---|---|
| 看一条 | `ticket_get` | 先读 timeline，别重复别人说过的 |
| 找一批 / 查重 | `ticket_search` / `ticket_list` | `q` 默认模糊（编号/标题/描述/评论）；查重用 `match:"exact"` |
| 补充信息 | `ticket_comment`（`kind=supplement`） | 写清「改了哪个文件/哪次提交/怎么验的」 |
| 开始做 | `ticket_transition` → `in_progress` | assignee 是别人时先问 |
| 做完了 | `ticket_transition` → `done` + 一条说明 | 说明里要有**验收方式** |
| 发现新问题 | `ticket_create` | 带 `clientRequestId`，避免重试建两条；`title` 可空（列表会显示 `excerpt`） |
| 传截图/日志 | `attachment_add` | 每个附件写 `description` |
| 指派 | `ticket_assign` | 只能指给人或 AI 身份 |
| 删除 | `ticket_delete` | **软删除**：状态变 `deleted`，数据保留；列表默认不显示 |
| 恢复 | `ticket_restore` | 把 `deleted` 拉回 `open` |
| **批量** | `ticket_batch` | 一次≤50 条；见 2.7，先给用户看再动手 |
| 要给别人读 | `ticket_export` | 返回完整 Markdown/HTML；`mode=link` 顺带给免登录地址 |

**规则**

- 状态与内容都改时，**先评论再流转**（timeline 顺序才自然）。
- 一次会话不要批量改别人的 ticket：先列出来，让用户点头。
- 写入前先 `ticket_get` 看最新状态（比对 `updatedAt`），避免覆盖人刚做的改动。
- 列表里 `title` 为空时看 `excerpt`（描述开头，去 markdown、过长加 `...`）；不要把它当成标题回写。
- 结束一条 bug 前必须有**复测结论**；没有就留在 `in_progress` 并说明缺什么。

## 2.5 读附件（多附件 bug 最容易乱）

`ticket_get` 一次给全：

- `attachments[]`：全量，**按 `no` 升序**，每张带 `filename / mime / size / description / uploader / createdAt / commentId`。
- `comments[].attachments`：某条评论自带的附件（`commentId` 对得上）。
- 正文说「附件 3」→ 就是 `no === 3`，**不要按文件名或顺序猜**。

复述格式：`附件 #1 error.png ——「控制台报错」；附件 #2 ui.png ——「按钮对比图」；附件 #3 无描述。`

- 没有描述：照实说「附件 #n 没有描述」，不许根据文件名编内容。
- 正文提到但没有对应编号：指出「描述里提到附件 4，但只有 3 张」。
- 新传附件时 `description` 必填（写成「附件 #n：一句话」更稳，编号由服务端发，不要自己编）。

## 2.6 用户只给了一个链接或文件（没有 MCP）

看到 `.../s/<token>.md`、`.../s/<token>.html` 或一个 `.md/.html` 附件时：

1. 完整读：元信息 → 描述 → **附件表（#n + 描述 + 链接）** → 时间线。
2. 引用带编号：「附件 #2（ui.png）说明…」。
3. 描述提到但附件表没有 → 明确指出。
4. 需要图片本身：Markdown 里 `![附件 #n](url)` 的 url 可直接取（免登录）。
5. 不要因为「没有 MCP」就说读不到——链接就是完整的只读视图。

## 2.7 批量操作（`ticket_batch`）

**一条调用只做一种 action**：`transition` / `update` / `comment` / `assign` / `delete` / `restore`。

| 场景 | 写法 |
|---|---|
| 已经知道编号 | `keys: ["DEMO-3","DEMO-4"]`（≤50） |
| 按条件选（推荐） | `select: { status:"open", priority:"p3", q:"登录" }` + `action` |
| 先看会选中谁 | 带 `dryRun: true`，只返回 `matched`，不写入 |
| 确认执行 | 同一个 `select` 再带 `confirm: true` |

**必须先给用户看**：`select` 的写操作不带 `confirm` 会被拒（`CONFIRM_REQUIRED`）；
`delete` / `restore` 超过 10 条也要 `confirm`。所以流程固定是：
1）`dryRun` 拿到 `matched`（key / 标题 / 状态）；2）把清单给用户；3）用户点头后再 `confirm`。

**结果怎么读**：

- 返回 `{ batchId, requested, ok, failed, results[] }`，`results` 逐条给 `ok` 或 `error`。
- 有失败**不要整批重跑**（会把成功的再做一遍）；只挑 `ok:false` 的 key 重试。
- 报给用户时带上 `batchId`，方便在审计里对账。

**边界**：

- 一次 >50 条直接报 `TOO_MANY`，不要拆成多次偷偷跑；要分批就告诉用户。
- AI 只能批量改自己项目；混进其他项目的 key 会逐条 `PROJECT_MISMATCH`，其余照常完成。
- `update` 不改 reporter / project；`labels` 是替换，`addLabels`/`removeLabels` 是增量（二者不能和 `labels` 同用）。

## 3. 收尾

报三行：
1. **做了什么**（ticket 编号 + 动作）；
2. **留了什么**（评论里的关键结论 / 附件）；
3. **下次谁接着看**（分配给谁、还缺什么）。

不要只说「已处理」——用户要的是能转给下一个人接着干的证据。

## 4. 禁止

- 不把令牌写进文件、日志、ticket 描述。
- 不猜不存在的 ticket 编号；404 就如实说。
- 不擅自修改用户没提到的 ticket。
- 不擅自批量改用户没点过头的 ticket；批量删除/恢复必须先 `dryRun` + 用户确认。
- 附件签名链接 24h 过期：读图 401/403 时重新 `ticket_get` 拿新链接，不要拿旧链接反复试。
- 不把「没验证」说成「已验证」；timeline 是给人追责的。
