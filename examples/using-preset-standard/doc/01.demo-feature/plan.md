# 计划 — 01.demo-feature

示例假设仓库 ID 为 `api`，使用 Maven 和 Spring。执行前根据实际仓库核对路径、命令、测试入口和权限。

<!-- APPROVAL-SCOPE START -->

复用现有连接池的就绪信号。基础探针只返回状态，详情接口按依赖报告可用性，禁止返回连接串、账号和异常堆栈。仅开放已批准的两个只读探针。回滚时撤回探针配置和对应路由。

- risk_tier: high
- delivery_lane: standard
- test_delivery.api: deploy

增加免登录路由改变了访问边界。独立审查需确认 `src/main/java/auth/HealthAccess.java` 只允许目标路径，不扩大其他资源的权限。

| Task | AC | 仓库 | 允许修改路径 | 目标 |
|---|---|---|---|---|
| T-001 | AC-001, AC-002, AC-003 | api | src/main/java/health/, src/main/java/auth/HealthAccess.java, src/test/java/health/ | 实现探针及异常、就绪状态回归测试 |

## 本地验证

| Check | AC | 类型 | 命令/Driver | 通过条件 |
|---|---|---|---|---|
| LV-001 | AC-001 | compile | ./mvnw -q compile | 退出码为 0 |
| LV-002 | AC-002, AC-003 | unit | ./mvnw -q -Dtest=HealthEndpointTest test | 模拟依赖失败时不泄露敏感信息，启动中返回 503，就绪后恢复 200 |

## 测试环境验收

在已授权的 test 主机核对每个副本的服务版本。只读探测，无需账号、额外数据或清理。不在共享环境中断开依赖。

| Check | AC | 用户操作 | 通过条件 |
|---|---|---|---|
| TV-001 | AC-001 | 使用监控客户端通过测试网关调用 GET /api/health | 200 毫秒内返回 200，客户端成功解析 {"status":"ok"} |

<!-- APPROVAL-SCOPE END -->

## 计划审核

## 集中 Review

## Test 环境验收

## 最终 AC 覆盖

## 计划变更

## Gateway B 变更请求
