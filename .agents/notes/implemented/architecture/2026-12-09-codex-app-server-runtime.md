# Agent Note: 首个 Agent Runtime 采用 Codex App Server 适配器

Status: implemented

## Problem

控制台需要在已登记的代码仓库里启动有交互、可恢复、能显示审批和回合状态的 Agent 会话。若控制台直接绑定一种 CLI 消息格式，后续更换 Agent 会牵动项目注册、任务格式和团队工作流。首个实现还需适配本地开发者已有的模型/Gateway 配置，而不把凭据复制到共享项目资料。

## Decision

Workspace Brain Console 通过独立 Runtime Adapter 启动本机 Codex App Server。适配器使用 stdio JSON-RPC，执行初始化握手，以 `thread/start` 创建会话，以 `thread/resume` 恢复会话，以 `turn/start` 和 `turn/interrupt` 处理回合。Resolver 输出供应商无关的有界上下文；适配器将其映射到 Codex 会话开发指令，并将登记代码仓库根目录作为工作目录。

初始化能力声明 `experimentalApi` 与 `requiredHumanApproval`，以接收一次性命令审批请求。控制台把批准或拒绝交给用户决策，不自动批准、不改变 Codex 沙箱或审批策略。Codex CLI 的模型、Gateway 和登录设置由本机 Codex 管理。

本机注册表只保存目录映射、稳定项目/仓库 ID、私有会话 ID 和上下文文件引用；项目知识 Git 仓库不保存成员绝对路径、Codex thread ID 或凭据。实现入口见[`codex-app-server.mjs`](../../../../src/codex-app-server.mjs)、[`server.mjs`](../../../../src/server.mjs)和[Agent Runtime 规格](../../../../specs/AGENT-RUNTIME.md)。

## Alternatives considered

### 采用官方 Codex SDK

SDK 是受支持的程序化接口，适合应用启动、恢复和流式处理 Codex 任务。App Server 更直接暴露本机进程的会话生命周期与事件/审批边界，也不要求控制台主进程使用特定语言。若将来 UI 技术栈与 SDK 匹配且稳定性优先级更高，可替换内部 Adapter。

### 把 `codex exec` 作为唯一会话入口

它简单、适合脚本和一次性自动化；控制台首期需要持续交互、审批请求和中断控制，因此不作为产品会话主协议。

### 自建模型调用和 Agent 工具编排

它能最大化控制 UI 与事件模型；但需要自建工具调用、安全审批、会话恢复和兼容层，会重复 Agent Runtime 的职责并扩大首期安全审查范围。

## Consequences

团队可在一台开发机上通过本地控制台注册项目、预览资料、启动并恢复 Codex 会话。共享任务格式和知识仓库不依赖特定 Runtime。每位成员需要在本机安装 Node.js 与 Codex CLI，并分别登记自己的目录。

App Server 仍是实验协议，升级后需重新检查握手、事件和审批流。当前实现不执行 Codex CLI 版本协商；方法不兼容时会报告启动错误。首版尚无自动化集成测试；团队应在合并为正式工作流前按[Runtime 验收标准](../../../../specs/AGENT-RUNTIME.md)完成一次人工端到端演练。项目注册本身不是文件系统沙箱，访问权限沿用 Codex 与操作系统配置。

## References

- [Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform)
- [Codex App Server protocol source](https://github.com/openai/codex/tree/main/codex-rs/app-server)
