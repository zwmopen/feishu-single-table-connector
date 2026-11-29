# A · 本人授权版飞书 AI 调度器部署手册

你是使用者，也是部署所有者。目标是在自己的 ChatGPT 会话里，对本人有权限的飞书资源做读取和写入。适合私有知识库、多个工作簿、文档、云盘、群聊。实际操作范围等于网关已实现工具、飞书 API、已发布应用权限和本人资源权限的交集。

[返回双版本入口](../README.md) · [调度器设计说明](design.md)

## 开始前交给接手 AI 的材料

- 完整网关的已授权源码目录或交付归档。至少应包含 Worker 入口、依赖声明、MCP 服务器、飞书 API 客户端、OAuth 路由、D1 迁移和测试。让 AI 记录实际版本、源码出处、工具清单。
- 目标 Cloudflare 账户、实际 DNS Zone 和私人 Worker 域名。账号持有人完成登录。原云端继续用时，从原实例读回配置及工具清单，新电脑只需还原源码工作区及账户访问。
- 飞书租户以及可创建/管理企业自建应用的账号，ChatGPT 可创建自定义 MCP 应用的工作区。
- 原实例可用时，从飞书开发后台导出已发布的应用身份和用户身份权限。新实例按实际工具核对 scope。准备一份测试文档、一个测试表和一个测试群用于验收。

若收到的只有本公开仓库，B 可以直接部署；A 仍需取得完整网关源码。下列路径和变量使用完整网关配置约定，其他实现以等效模块映射。

## 建立私有网关

1. 在新 Windows 准备 Git、PowerShell、Node.js LTS，按完整网关的 package.json 版本要求安装。运行仓库自身的构建、类型、测试、OpenAPI 校验，记录原始结果。
2. 在 Cloudflare 创建独立 Worker、D1 与自定义域名。依据完整网关的 Wrangler 配置绑定数据库和其他运行依赖，对目标数据库应用完整迁移。先部署和验证 HTTPS，再发起 OAuth。使用新域名时，把配置、OpenAPI server 和 OAuth 元数据统一到新地址。
3. 从飞书开放平台创建或复用你的私人自建应用。需要 IM 通知时开机器人、加到指定群。申请并发布拟使用的 scopes，分别按应用身份与用户身份核对。测试文档、表、知识库和群还要有实际协作者、空间、表角色或群成员权限。
4. 将下列值从密钥库配置到目标 Worker。部署交接只记录名称及所在位置。

| 项 | 如何填 |
| --- | --- |
| FEISHU_APP_ID / FEISHU_APP_SECRET | 私人飞书自建应用凭据，放 Worker Secrets |
| FEISHU_BASE_URL | 飞书中国使用 https://open.feishu.cn |
| GATEWAY_CLIENTS_JSON | 给本人 ChatGPT 身份独立生成网关密钥。allow 以实际工具的操作 ID 为准，启用所需 feishu 操作，OAuth 管理操作按实现配置 |
| FEISHU_USER_CLIENT_ID | 绑定本人授权的网关身份 ID。应与 ChatGPT 连接采用的身份匹配 |
| FEISHU_USER_OPEN_ID | 飞书在该应用下标识你的 open_id |
| FEISHU_USER_OAUTH_MODE | 完整网关混合模式可填 hybrid。应用身份负责常规群通知，受支持的私有资源操作使用你的用户身份 |
| FEISHU_OAUTH_REDIRECT_URI | 完整 HTTPS URL，例如 https://owner.example.com/oauth/feishu/callback，与飞书后台配置完全一致 |
| FEISHU_OAUTH_SCOPE | 空格分隔已发布的用户 scopes，长期续期按实现要求包含 offline_access |
| FEISHU_TOKEN_ENCRYPTION_KEY | 独立生成的 32 字节随机密钥，以 64 位十六进制存储。已有授权迁移时先核对加密状态，轮换后按需重新授权 |
| AUDIT_DB | 按完整网关部署配置绑定该私有实例的 D1，保存 OAuth 和审计状态 |

## 创建连接器并完成两次授权

1. 从浏览器验证 `/health`、`/.well-known/oauth-authorization-server` 和 `/.well-known/oauth-protected-resource/mcp`。在支持自定义 MCP 的 ChatGPT 工作区新建应用，连接 `https://owner.example.com/mcp`，选择 OAuth。
2. 由网关的 OAuth 页面确认 ChatGPT 的连接，用私人网关身份授权。回到聊天后选中该应用，先跑一条只读请求。
3. 发起**飞书本人授权**。在完整网关中调用 `start_feishu_user_oauth` 或对应的 `POST /api/feishu/oauth/start`，本人在飞书页面登录并同意。返回后用 `feishu_user_oauth_status` 或相应状态接口确认，再实际读取已知私有文档。
4. 以本人的实际身份调用 MCP `tools/list` 和网关能力目录，整理文档、Wiki、云盘、Sheets、Base、IM 的工具及权限。添加新工具后刷新 ChatGPT 应用的工具定义，重新打开会话验证。网页与移动端分开核验。

## 常见卡点和验收

- ChatGPT 授权提交后回不去，检查 302 跳转与浏览器 CSP。已有修复是只让授权表单提交后的跳转访问验证过的回调域。ChatGPT 到网关这段保留其所需 PKCE。
- 飞书报 20029，核对后台和部署配置的完整回调 URL。飞书报 20049，检查实际飞书 OAuth 端点及保密应用换码流程的参数。历史故障源于飞书端 PKCE 参数不匹配。按已修复的飞书端代码部署，核对服务端密钥及一次性 state。
- 获取 token 成功但资源查不到，检查实际使用的是本人还是应用，再检查 scope 是否已发布、资源是否授给该身份。200 且空结果也应拿已知对象验证。
- 先在 ChatGPT 查询一条已知私有 Wiki 内容、测试文档、普通表格和 Base 记录，再按权限测群与云盘。写入用测试表一行或测试文档一段，先预览、确认、再从飞书独立读回。超时先核对实际结果再重试。
- 验收后记录部署域名、Git 提交、Worker 版本、OAuth 状态和实际启用工具。保留旧实例作为切换回退入口。需要停用访问时撤销已签发授权和应用资源权限。

参考 [飞书 API 权限申请](https://open.feishu.cn/document/server-docs/application-scope/introduction)、[ChatGPT 自定义 MCP](https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta.eot)和 [Cloudflare 自定义域名](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)。
