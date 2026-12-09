# 首个 Agent Runtime：本机 Codex App Server

状态：设计基线待团队评审；本机 Codex App Server 首个适配器已有 MVP 实现。本文定义控制台与 Agent Runtime 的边界，不锁定团队长期使用的 Agent。

## 决策摘要

首个适配目标选择本机 Codex App Server。控制台通过本地 Runtime Adapter 启动和管理会话；Resolver 输出保持与供应商无关。App Server 提供适合交互式产品会话的持久线程和事件协议。Codex CLI 当前将该接口标记为实验性，因此它是首个可验证实现目标，不是稳定的产品协议承诺。

官方将 `codex exec` 定位为脚本和自动化入口，将 App Server 定位为嵌入式产品会话、事件流和审批交互的接口，见[Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform)。CLI 当前也将 `app-server` 标为实验性；协议参考可见[Codex App Server](https://github.com/openai/codex/tree/main/codex-rs/app-server)。

## 会话启动与交互

~~~mermaid
sequenceDiagram
  actor Member as 团队成员
  participant Console as 控制台
  participant Resolver as Context Resolver
  participant Adapter as Codex Runtime Adapter
  participant Server as 本机 Codex App Server
  participant Repo as 已登记代码仓库

  Member->>Console: 选择项目、仓库、平台和任务
  Console->>Resolver: 解析已登记路径与适用知识
  Resolver-->>Console: 工作目录 + 有界上下文 + 来源清单
  Console->>Adapter: startSession(工作目录, 上下文, 配置引用)
  Adapter->>Server: 启动进程并协商协议能力
  Adapter->>Server: 新建隔离会话
  Server-->>Console: 会话事件、输出、审批请求、结束状态
  Server->>Repo: 在选定仓库范围内执行工作
  Console->>Adapter: 用户输入、取消或中断
~~~

控制台不直接构造 Codex JSON-RPC 消息，而是使用内部适配器契约：

| 操作 | 输入与输出 |
| --- | --- |
| `probe` | 返回可用性、协议版本和最小能力集；不兼容时阻止启动并给出升级提示 |
| `startSession` | 接收仓库工作目录、Resolver 上下文快照、模型/Gateway 配置引用；返回本机私有会话句柄 |
| `resumeSession` | 使用本机私有会话句柄恢复会话；先核对当前项目、仓库、工作目录与原上下文快照 |
| `sendTurn` | 将用户当前回合发送到会话 |
| `interrupt` | 请求中断正在运行的回合 |
| `events` | 统一转发文本、工具活动、审批、错误和回合状态事件 |
| `closeSession` | 结束会话并清理本机进程资源，不删除仓库或知识目录 |

第一版只实现 Codex Adapter，不要求实现通用插件系统。未来接入其他 Runtime 时新增适配器；项目登记、知识包、任务记录和控制台任务模型不应引用 Codex 专有类型。

## 工作目录、上下文与权限

- `cwd` 必须是 Resolver 已确认的已登记代码仓库根目录；没有唯一匹配项时不得启动。
- 新会话在启动时接收有界上下文和来源清单。对于 Codex App Server，适配器将其映射到会话启动参数中的工作目录和开发指令；核心层只认识 Resolver 的通用输出。
- 代码仓库中的 `AGENTS.md` 等 Runtime 原生指令按 Codex 的既定优先级加载；Resolver 不把同一文件再拼进开发指令，避免重复和优先级漂移。
- 会话按“项目 + 仓库登记 ID + 平台”隔离。不同仓库不复用同一会话；上下文版本变化时创建新会话，或显式记录 Runtime 支持的上下文更新。
- 控制台关闭后，可在同一本机用户配置下用私有句柄恢复 Runtime 会话；恢复时校验仓库身份及路径。共享任务记录不依赖会话恢复，仍是成员交接的事实来源。
- 项目注册是路径索引，不是授权机制。不得通过适配器自动扩大文件系统权限、关闭审批或批准破坏性操作。用户审批由 Runtime 原生权限机制处理并在控制台可见。
- 代码仓库由 Agent 在本地工作树中读写；知识目录在首版作为只读上下文来源。知识库写入通过常规 Git 审阅流程完成。
- Gateway 和凭据沿用本机已配置的 Runtime 机制或安全存储引用。控制台只保存非敏感配置引用，不读取、记录或注入 API Key。

## 本地状态与团队共享状态

| 存储位置 | 可保存 | 不保存 |
| --- | --- | --- |
| 控制台本机状态 | 各成员的绝对路径映射、Runtime 版本/能力、私有会话句柄、最近项目选择 | 共享团队密码、明文 API Key、源码副本 |
| 项目知识 Git 仓库 | 团队确认的规范、任务目标、稳定仓库登记 ID、仓库内相对文件路径、验收证据 | 本机绝对路径、Codex thread/session ID、本地凭据 |
| 代码 Git 仓库 | 平台源码和常规代码评审记录 | 由控制台维护的第二份源码镜像 |

控制台不要求云端账户或路径同步服务。成员在本机分别登记相同知识仓库和各代码仓库的检出路径。详见[架构基线](ARCHITECTURE.md)与[任务闭环](TASK-WORKFLOW.md)。

## 实验协议的兼容策略

1. Codex 特有的启动命令、JSON-RPC 方法和事件解析只放在独立 Adapter 模块。
2. 启动时执行协议握手和能力检查；未知或不兼容版本明确报错，不尝试猜测字段或静默降级为不安全权限。
3. 为兼容性保留最小协议样例和手动 smoke 流程：启动、创建线程、发送回合、收到事件、取消回合、关闭进程。只有这些流程可复现后，才宣称 Runtime 可用。
4. 跟进 Codex CLI/App Server 版本变化；每次升级适配器前核对官方协议与已支持能力。不得把临时生成的本机 schema 文件提交为稳定协议定义。
5. 若 App Server 持续变化或无法通过团队工作站的认证/审批流程，保持通用 Adapter 契约不变，评估 `codex exec` 或另一种 Runtime 实现；不让实验接口扩散到任务和注册格式。

## 首版范围与明确不做

当前可运行切片支持：手动选择一个已注册项目和仓库、在仓库根目录新建会话、装配并展示上下文来源、查看输出与审批事件、发送后续消息、请求中断、结束连接以及从本机索引恢复会话。未实现 Codex CLI 版本协商；启动握手或所需方法不兼容时，控制台显示 Runtime 错误，不会启动备用的 shell 命令执行路径。

适配器使用 App Server 的 stdio JSON-RPC 通道，并在初始化能力中声明 `experimentalApi` 与 `requiredHumanApproval`，以接收支持的一次性命令审批请求。该能力声明不更改 Codex sandbox 或审批策略；所有访问仍由 Codex 当前配置决定。

首版不做：多 Agent 调度、无人值守自主执行、自动批准审批、云端会话同步、跨团队凭据同步、将 Agent 对话全文上传到知识仓库、自动把会话结论写成团队规范。

## 验收标准

- [ ] 在一台已配置 Codex CLI 的开发机上，控制台能检查 Adapter/App Server 可用性并报告兼容能力。
- [ ] 从显式选定的项目/仓库启动会话后，工作目录为该仓库根目录，上下文来源可由成员复查。
- [ ] 一个任务的会话与其他仓库隔离；本机路径和会话句柄不会写进共享 Markdown。
- [ ] 用户能看到 Runtime 输出与审批请求，并能继续对话或请求中断。
- [ ] Gateway/凭据不进入项目知识、任务文件、日志或 Git 变更。
- [ ] Runtime 不兼容、启动失败或路径不明确时给出可操作错误，并且不回退到扩大权限的执行方式。
- [ ] 完成一次真实的小型任务演练：从任务记录启动，完成一个仓库内修改，成员复查变更及验证证据，再将结果写回任务记录。

本设计的实现依据、替代方案和风险见[Runtime 决策记录](../.agents/notes/implemented/architecture/2026-12-09-codex-app-server-runtime.md)。
