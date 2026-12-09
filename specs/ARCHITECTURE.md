# 团队开发工作台架构基线

本文件记录已确认的产品边界和当前首个 Runtime 提案。具体目录授权实现、Agent 启动适配和上下文检索细节由后续设计文档约束。

## 产品定位

工作台是团队共享的一套本地优先开发控制台产品。当前 MVP 由无第三方依赖的 Node.js 本机 HTTP 服务和静态浏览器界面组成，监听 `127.0.0.1`。控制台提供项目注册、知识入口、任务记录和 Agent 启动能力。它不要求团队把现有代码迁入控制台目录。

架构决策与取舍记录见[控制台与项目注册边界](../.agents/notes/implemented/architecture/2026-12-09-console-project-registration.md)。

## 组件边界

~~~mermaid
flowchart LR
  Person[团队成员] --> Console[工作台控制台]
  Console --> Registry[本机项目注册]
  Registry --> Resolver[Context Resolver]
  Resolver -->|按需读取| Brain[项目知识目录]
  Resolver -->|上下文与工作目录| Agent[Agent CLI]
  Agent -->|读写| Repo[平台代码仓库]
  Agent -->|模型 API| Gateway[Magpie 或其他 Gateway]
  Brain <-->|团队文件同步| Git[项目知识仓库]
  Repo <-->|团队代码协作| CodeHost[代码托管]
~~~

| 组件 | 责任 | 不负责 |
| --- | --- | --- |
| 控制台 | 项目注册、项目切换、任务与知识入口、启动 Agent | 持有或复制业务代码 |
| 项目知识目录 | Markdown 规范、业务背景、任务记录和团队经验 | Agent 进程与模型调用 |
| 平台代码仓库 | Android、iOS、HarmonyOS 等原生实现 | 强制复制其他平台的目录结构 |
| Agent Runtime | 在选定仓库工作、呈现会话和权限事件 | 管理项目知识的唯一副本 |
| Model Gateway | 统一模型 API 地址、协议和路由 | Agent 编排、任务状态和项目文件管理 |

## 项目注册模型

一个控制台实例可以注册多个项目。每个项目登记项关联：

- 一个团队稳定的项目 ID；
- 一个项目知识目录；
- 一个或多个团队稳定的仓库 ID 和平台标签；
- 可选的 Agent 与 Gateway 配置引用。

项目文件保留在其原位置。稳定 ID 用于任务记录和跨成员映射；每位成员的本机注册状态把这些 ID 映射到自己的知识目录与代码仓库绝对路径。注册只建立路径关系；移除登记不得删除、移动或修改这些目录。知识目录与代码仓库可分别使用团队已有的版本控制和协作方式。

MVP 将本机映射写入当前用户配置目录下的 `WorkspaceBrain/registry.json`，不进入项目 Git。Web UI 的写请求校验本机来源和进程内随机令牌；HTTP 服务只绑定 loopback。注册路径仍不是文件系统沙箱，Agent 权限由 Codex 和操作系统控制。

本机注册项保存各成员自己的本地路径。团队共享的是同一套控制台产品、项目知识和代码仓库；MVP 不要求集中式账号、路径同步服务或服务器持有团队成员的本地目录。

## 工作不变量

1. Agent 的工作目录是用户选择的平台代码仓库根目录。
2. 同一项目的不同平台共享产品知识，但各自遵循原生工程结构。
3. 注册路径不自动扩大 Agent CLI 的文件访问权限；控制台、操作系统和 Agent 自身的权限边界需分别遵守。
4. API Key 不写入知识库、任务记录或版本控制的项目配置。只保存 Gateway 配置引用，密钥由本机安全存储管理。
5. 项目知识以 Markdown 为主；只有需要稳定机器读写、生成或校验时才引入结构化格式。
6. Magpie 是可替换的模型网关选项，不是 Agent Runtime。

## 首个 Agent Runtime

第一版优先评估本机 Codex App Server。它为控制台提供持久会话、事件流和交互式审批所需的进程协议；Context Resolver 通过 Runtime 适配器把有界的项目上下文注入会话，并将代码仓库根目录作为工作目录。控制台不直接依赖 Codex JSON-RPC 消息结构。

App Server 当前为实验接口，可能随 Codex CLI 更新而变化。该实现只确定首个适配目标，不把 Codex 协议写入项目注册、任务记录或团队知识格式。详细生命周期、降级策略和验收边界见[Agent Runtime 设计](AGENT-RUNTIME.md)与[决策记录](../.agents/notes/implemented/architecture/2026-12-09-codex-app-server-runtime.md)。

## MVP 范围

- 一套控制台支持项目注册与切换。
- 一个项目能关联多个平台代码仓库和一个知识目录。
- 首个适配器接入本机 Codex App Server，协议变化局限在 Runtime 适配层。
- Context Resolver 先使用明确的索引、平台映射和关键词检索。
- 用任务记录管理跨仓库进展和验收证据。

设计页、复杂可视化编辑器、多 Agent 调度、向量数据库和云端项目注册同步都不属于当前基线。出现明确需求后再单独评审。

