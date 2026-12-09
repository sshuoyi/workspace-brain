# Workspace Brain

这是团队项目的长期知识目录，面向成员和开发 Agent。它保存经团队确认的项目知识，并为 Agent 指向当前任务所需的资料。本仓库包含一个可运行的本机控制台 MVP，启动方式见 [README 快速启动](README.md#快速启动)。

## 已确认的架构基线

- 一套控制台产品支持注册多个项目。
- 每个项目可关联一个知识目录和多个现有代码仓库。
- 控制台保存目录关联，不搬迁、复制或重排项目文件。
- Agent 在选中的代码仓库内工作；模型 Gateway 与 Agent Runtime 保持可替换。

详见[架构基线](specs/ARCHITECTURE.md)。

## 待评审的工作流设计

- [跨仓库任务闭环](specs/TASK-WORKFLOW.md)：区分待办与执行记录，记录多端验收。
- [Context Resolver](specs/CONTEXT-RESOLVER.md)：按项目、代码仓库、平台和任务选择上下文。
- [首个 Agent Runtime](specs/AGENT-RUNTIME.md)：通过隔离适配器接入本机 Codex App Server。

任务闭环与 Context Resolver 仍是待评审提案；本机 Codex App Server 适配器已有 MVP 实现，协议仍处于实验阶段，需要团队完成一次真实任务演练后再作为强制流程。

## Agent 读取约定

1. 先读本索引，识别已确认规则与待评审方案。
2. 再读与当前项目、平台和任务相关的规范；不要把所有知识文件一次性加载。
3. 不要把待评审内容当成已批准的实现约束。
4. 需要修改团队级架构或规范时，先提出理由与影响，等待维护者确认。

业务说明、平台差异和经验文档按真实需要逐步加入，不预建空分类。

