# 架构决策记录

每个重要且难以回退的决策使用一个文件记录。格式沿用 ADR-001：
状态 / 背景 / 决策 / 备选方案 / 取舍 / 影响 / 备注。新增记录命名为
`NNN.slug.md`。

英文版本保留在 [en/](./en/README.md)。

| ADR | 决策 | 关键取舍 |
| --- | --- | --- |
| [001](./001.use-streaming.md) | 使用 SSE + 客户端 buffer/flush 实现流式输出 | 更顺滑的流式体验 vs 单向传输 + 手动缓冲控制 |
| [002](./002.pgvector-in-postgres.md) | 将向量存储在 Postgres 中（pgvector + HNSW） | 一个事务型存储 vs 全局 ANN 索引后按租户过滤 |
| [003](./003.two-stage-retrieval.md) | 向量召回 top-20 → Cohere rerank → top-5 | cross-encoder 精度 vs 每条消息额外一次 API 跳转（可用特性开关控制） |
| [004](./004.handwritten-sql-migrations.md) | 手写幂等 SQL；Drizzle 仅用于类型 | 完整 DDL 控制 vs 同时维护 schema.ts 和 .sql |
| [005](./005.openrouter-single-gateway.md) | 使用 OpenRouter 作为 chat/embed/rerank 的统一网关 | 一个密钥 + 基于目录切换模型 vs 额外跳转 + 包装后的错误 |
| [006](./006.opaque-db-sessions.md) | 使用不透明数据库 session，而不是 JWT | 即时撤销 vs 每个请求一次数据库读取 |
| [007](./007.workspace-tenancy-app-guards.md) | 共享 schema 多租户、应用层 guard、404 防枚举 | 显式且可审计的 guard vs 每个路由都必须记得调用（无 RLS） |
| [008](./008.invite-code-collaboration.md) | 可多次使用且会过期的邀请码 | 无邮件基础设施 + 通过操作表达同意 vs 带外 token 处理 |
| [009](./009.hand-rolled-i18n.md) | 手写带类型的 en/zh 字典 | 编译期检查 key、零依赖 vs 无 ICU/复数能力 |
| [010](./010.hybrid-search-rrf-gated.md) | 混合检索（RRF 融合向量 + 关键词），默认关闭 | 落地可开关的能力 vs eval 在现有数据集上显示零收益，故不默认打开 |
| [011](./011.refuse-on-empty-retrieval.md) | 检索为空时由代码拒答；rerank 分数下限不采用（默认 0） | 空召回不再可能编造 vs 分数无法区分"可回答性"，下限只会误拒真问题 |
| [012](./012.global-goldsets-hash-concurrency.md) | 评测集全局归属 + revision 乐观并发（hash 作内容标识） | 并发与可比性各归一字段、零新 guard vs 任何登录用户可改任何集、无版本回溯 |
| [013](./013.fastapi-service-foundation.md) | 用 FastAPI（`services/api/`）逐模块重写核心后端，按接口行为对照 TS 版；附只有 Python 版才有的 Agent 接口 | 响应格式、状态码、鉴权与 TS 版逐项一致，可直接对拍 vs 开发时多一个进程和一次性安装，暂无连接池 |
| [014](./014.ai-sdk-ui-message-stream.md) | 对话传输层改用 AI SDK UI Message Stream（数据 part + `useChat`），LLM 调用保持手写；部分取代 001 | 删掉自定义协议和 720 行客户端状态机、行为不变无需重跑 eval vs 暂不用 `streamText`，工具与可恢复流延后 |
| [015](./015.in-process-resumable-stream.md) | 断线重连：生成与请求解绑，进程内注册表 + 重放缓冲，不用 Redis；修订 014 的可恢复流部分（未实施） | 零配置、断网/刷新后继续流式、停止与断线可区分 vs 绑定单进程部署，重启丢失进行中的生成 |
| [016](./016.public-kb-clone-to-chat.md) | 公共知识库：目录匿名可浏览，只有站点管理员（`SITE_ADMIN_EMAILS`）能发布，克隆到自己的工作区后才能提问 | 不新增跨租户读取路径、不改会话表、目录内容可控 vs 提问前必须注册并克隆，副本不随源库更新 |
| [017](./017.display-tools-generative-ui.md) | 展示工具渲染回答组件（Generative UI）：`streamText` + OpenRouter provider，单步、只做展示，新增 `messages.ui_parts`；取代 014 的手写 LLM 调用（部分实施：调用层 #87） | 带 schema 校验的组件、刷新后顺序不变、`content` 仍是完整文本 vs 新依赖 + 改表 + 默认模型改为付费 Haiku，eval runner 需改走工具路径 |
