# Agent Note: 首个 Agent Runtime 采用 Codex App Server 适配器

Status: proposed

## Problem

控制台需要在已登记的代码仓库里启动有交互、可持续恢复、能显示审批和回合状态的 Agent 会话。若控制台直接绑定一种 CLI 消息格式，后续更换 Agent 会牵动项目注册、任务格式和团队工作流。首个实现还需适配本地开发者已有的模型/Gateway 配置，而不把凭据复制到共享项目资料。

## Proposal

首个 Runtime 候选为本机 Codex App Server，由独立 Runtime Adapter 负责进程管理、协议握手、会话启动和事件映射。Resolver 产出供应商无关的有界上下文；Adapter 将其映射到 Codex 会话启动参数，并将已登记代码仓库根目录作为工作目录。会话按项目、仓库和平台隔离，权限审批由 Runtime 原生机制处理，控制台不得自动批准或扩大权限。

Codex 官方将 App Server 作为嵌入式交互产品的会话协议，并将 `codex exec` 作为脚本入口；但当前 App Server 协议为实验性。因此该提案只选择首个可验证适配目标，协议专属逻辑必须隔离并在启动时检查兼容性。若协议变化过快，保持通用 Adapter 契约，另评估其他 Runtime，不迁移团队任务或知识格式。

详细运行生命周期、数据边界及首版验收标准见[Agent Runtime 设计](../../../../specs/AGENT-RUNTIME.md)。

## Alternatives considered

### 把 `codex exec` 作为唯一会话入口

它简单、适合脚本和一次性自动化，且可作为无界面诊断工具；但控制台核心需要持续的交互会话、审批事件和中断控制。它适合后台自动化或将来的辅助入口，不作为首个交互产品的主协议。

### 采用官方 Codex SDK

SDK 是受支持的程序化接口，适合应用启动、恢复和流式处理 Codex 任务。App Server 更直接暴露本机进程的会话生命周期与事件/审批边界，也不要求控制台主进程使用特定语言。若最终 UI 技术栈与 SDK 匹配且稳定性优先级高于进程级隔离，应在落地前重新比较两者；统一 Adapter 契约可屏蔽该选择。

### 自建模型调用和 Agent 工具编排

它能最大化控制 UI 和事件模型；但需要自建工具调用、安全审批、会话恢复和兼容层，重复已有 Agent Runtime 的职责，首期范围和安全审查成本都更大。

### 同时接入多个 Agent Runtime

它提前覆盖更多团队偏好；但会在尚未验证统一会话与审批模型之前同时引入多个协议。先通过一个端到端仓库任务验证边界，再根据真实需求扩展。

## Acceptance criteria

- Adapter 能启动本机 Runtime、报告协议兼容状态，并拒绝未知或不兼容能力。
- 会话工作目录与显式选择的已登记代码仓库一致，且上下文有可复查的来源清单。
- 控制台可展示输出、工具/审批事件并支持继续和中断。
- 任务、注册和团队文档中不包含本机绝对路径、会话句柄或密钥。
- 一次真实小任务可从启动、修改到人工验收形成闭环。

## Risks

App Server 目前是实验协议，升级可能破坏启动参数或事件。通过隔离 Adapter、启动握手、最小 smoke 流程和兼容性检查限制影响面。Codex CLI 的登录方式和 Gateway 配置因本机安装而异；首版依赖用户已有的本机配置，不自行提取凭据。若团队要求单点登录、跨设备会话或集中权限治理，需另行设计服务端控制面。

## References

- [Codex as a platform](https://developers.openai.com/blog/codex-as-a-platform)
- [Codex App Server protocol source](https://github.com/openai/codex/tree/main/codex-rs/app-server)
