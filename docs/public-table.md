# B · 公开单表调度器

让 AI 按标题、别名或帖子链接查询一张固定的飞书表，返回对应标题和可点击的溯源链接。可选开放记录新增、修改。连接器运行在 Cloudflare Worker，飞书授权由部署者在云端配置一次。

[返回双版本入口](../README.md) · [调度器设计说明](design.md)

## 谁需要配置

| 角色 | 操作 |
| --- | --- |
| 部署者 | 创建飞书应用并授权一张表，配置并发布 Worker |
| 用户 | 打开查询地址，或在支持远程 MCP 的客户端使用连接器。启用公开写入后也可以直接新增、修改，不需要飞书登录或编辑凭据 |

公开写入一旦打开，任何能访问该地址的人都可以直接调用写接口，包括绕过 AI 客户端直接调用 HTTP 的人。请使用专门允许公众编辑的资料表。配置模板默认关闭公开写入，部署者确认数据用途后可在配置文件一次性打开。

## 1. 创建飞书公开资料表

建议新建一个单独的多维表格，只放这一张业务表，可导入 [`sample.csv`](../sample.csv)。示例使用四个文本列，链接按纯文本填写 HTTP(S) URL。可以改成自己的列名。为避免对外暴露其他内容，把内部数据留在单独的表；查询接口输出匹配记录的标题、目标链接及 Base 记录 ID。

记录 Base 的 app token 与具体数据表的 table ID。在「飞书开放平台」创建企业自建应用，取得 App ID、App Secret。按实际身份为它申请并发布以下 API 的最低权限：

| 模式 | 飞书接口 |
| --- | --- |
| Base 查表 | POST /open-apis/bitable/v1/apps/{app_token}/tables/{table_id}/records/search |
| Base 新增 | POST /open-apis/bitable/v1/apps/{app_token}/tables/{table_id}/records |
| Base 修改 | PUT /open-apis/bitable/v1/apps/{app_token}/tables/{table_id}/records/{record_id} |
| Sheets 只读 | GET /open-apis/sheets/v2/spreadsheets/{spreadsheet_token}/values/{range} |

给应用目标表的阅读权限；需要写入时再授编辑权限。若 Base 配有高级权限，给应用所在角色授目标数据表所需范围。应用身份 API 权限与目标文档权限都要生效。飞书查表权限排查见 [官方常见问题](https://open.feishu.cn/document/docs/bitable-v1/faq?lang=zh-CN)。

## 2. 配置并部署

需要能在 Cloudflare 账号中部署 Worker。PowerShell 示例：

```powershell
git clone https://github.com/zwmopen/feishu-single-table-connector.git
cd feishu-single-table-connector
Copy-Item wrangler.example.jsonc wrangler.jsonc
npx.cmd wrangler login
```

编辑复制出来的 `wrangler.jsonc`。

| 项 | 配置 |
| --- | --- |
| TABLE_KIND | 多维表填 base，普通电子表格只读填 sheets |
| TABLE_TOKEN | 对应 Base 或普通工作簿 token |
| TABLE_ID | Base 数据表 ID |
| SHEET_RANGE | Sheets 模式填写，例如 sheetId!A1:D500，第一行必须是列名 |
| TABLE_COLUMNS | 一个 JSON 字符串，以 titles 数组列出标题列，以 sources 数组列出原帖子链接列，以 target 指定目标链接列 |
| PUBLIC_WRITE | Base 需要免登录写入时设为字符串 true |
| WRITE_COLUMNS | 一个 JSON 数组字符串，只填准许改动的文本列和 URL 列 |
| URL_COLUMNS | 一个 JSON 数组字符串，列出 WRITE_COLUMNS 中类型为 URL 的列；接口收字符串，并按飞书要求转为 `{text, link}` |
| WRITE_LIMITER | 模板已声明 Worker 写入限流。未绑定时写功能不会启用 |

通过 Cloudflare 控制台将 `FEISHU_APP_ID` 和 `FEISHU_APP_SECRET` 设成 Worker Secrets，或用 Wrangler 交互设置。首次连接 Worker 时依终端流程创建同名 Worker。私有配置文件已列入 .gitignore。

```powershell
npx.cmd wrangler secret put FEISHU_APP_ID
npx.cmd wrangler secret put FEISHU_APP_SECRET
npx.cmd wrangler deploy
```

记录部署返回的 HTTPS 地址。需要使用自己的域名时，在 Worker 的 Domains & Routes 添加 Custom Domain，等 TLS 生效。修改表内容后重新请求查询，Worker 每次读飞书。配置范围较大的 Base 时最多读取 20 页、每页 500 条，超过上限会返回读取错误，正式部署用实际数据量做延迟与配额测试。

## 3. 使用

- 查询：`GET /lookup?q=Example%20alias`。传完整帖子 URL 时使用 URL 编码。按标题先找精确匹配，再按片段匹配；帖子链接按完整规范化 URL 匹配。返回最多十条和匹配总数。
- MCP：在支持远程 MCP 的客户端填 `https://你的域名/mcp`，选择无鉴权。工具 `find_source_link` 用于查找；管理员启用公开写入时同时提供 `create_record`、`update_record`。用户可在聊天里说「查一下 Example alias 的溯源链接」「把刚查到那条记录的 Alias 改为 New title」。
- REST 写入：`POST /records` 新增，`PATCH /records/{record_id}` 修改。请求体均为 `{"fields":{"Alias":"New title"}}`，只接受为该实例开放的文本字段。成功返回 `record_id`。遇到 502 先在飞书确认有没有写入，再尝试重做。
- OpenAPI：`GET /openapi.json` 当前描述查询接口。需由支持自定义远程工具的客户端接入写能力。
- ChatGPT 可在支持远程 MCP 的工作区创建自定义应用并用真实会话验收。公开 GitHub 仓库只提供源码和说明，若希望 ChatGPT 用户从应用目录安装，需要另外提交应用并通过平台审核。其他 AI 可以调用 HTTP 或 MCP，具体入口由客户端决定。

## 4. 验收与停用

1. 查询示例标题和帖子链接，核对目标链接。改飞书原值后再查一次。
2. 在测试表启用写入，用不带 Authorization 的 MCP 或 REST 新增和修改，记录飞书返回的 ID 并独立读回。
3. 尝试提交未公开字段、替换目标表、无效记录 ID，核对拒绝或失败。关闭 PUBLIC_WRITE 后，写端点应返回 403，MCP 只显示查询工具。
4. 检查 GitHub 仓库、配置、示例和日志均只包含测试数据，凭据在 Worker Secrets。需要紧急关闭写入时，关闭开关并重新部署，或在飞书撤销该应用的表编辑权限。

本实现不提供删记录操作、编辑历史回滚、重复提交去重或逐用户审计。公众写入以同一飞书应用身份执行。示例限流为 Cloudflare Worker 位置级限流，流量较大时还可部署站点级限流。

## 本地验证

```powershell
node --check worker.mjs
node --test worker.test.mjs
```

测试使用模拟飞书响应。真实飞书读写需要部署者完成上面的权限、域名和配置。

## 修改源码再部署

1. Fork 或 clone 本仓库，从 `wrangler.example.jsonc` 创建自己的配置。先用 `sample.csv` 跑通，再替换为自己的飞书表、字段和域名。
2. 只换业务字段可改 `TABLE_COLUMNS` 与 `WRITE_COLUMNS`。要改变搜索排序、返回内容或写校验，改 `worker.mjs` 中的 `find`、`read` 和 `writeRecord`。同时更新 MCP 工具描述、字段配置示例和本地测试。
3. 保持飞书 app token 和 table ID 在服务端固定，工具参数只接收业务查询或待写字段。通过 `node --test worker.test.mjs` 后部署到自己的 Worker。先用自己的测试表验收。
4. 给用户发部署地址和一句用法。若打包进 ChatGPT 应用目录，按平台的发布流程提交自己的应用。给 AI 客户端的地址通常为 `https://你的域名/mcp`，给 HTTP 集成方提供 `/lookup` 和启用时的 `/records` 接口。

