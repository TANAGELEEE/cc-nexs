# 用 preset-standard 规划一个健康检查接口

这个例子展示一个 Lean 需求怎样选择验收证据。示例目录只有配置和文档，真实执行需要项目的 Git 仓库、测试环境和发布驱动。

- [需求](./doc/01.demo-feature/requirements.md) 定义健康检查、依赖异常和启动中的表现。
- [计划](./doc/01.demo-feature/plan.md) 用本地测试模拟依赖异常，在测试环境从监控客户端验证正常响应。
- [项目配置](./cc-nexs.config.yml) 展示可选的角色委派、检查驱动和验证分工。

在配置好 `.cc-nexs/workspace.yml` 的项目中，从工作区根目录初始化。将 `api` 换成实际仓库 ID。占号会发布到已配置的文档仓库。

```text
/cc-nexs:init "添加 /api/health 健康检查" --slug=demo-feature --repos=api
cc-nexs environment <id>
/cc-nexs:plan <id>
```

使用返回的任务编号。计划经 Gateway A 批准后执行 `/cc-nexs:run <id>`。需要审查的候选版本在部署到测试环境前完成独立 Review。核对验收证据后，在 Gateway B 批准合并。控制器维护进度和占号文件。

只想在临时仓库体验整个流程时，在 cc-nexs 仓库根目录执行 `pnpm build` 和 `pnpm smoke:runtime-contract`。
