# Hotfix {编号} · {需求短名}

> 此文件是 `progress.json` 的只读人类视图；不得直接推进状态。新任务机器状态位于 workspace `.cc-nexs/hotfixes/<key>/`，BUG 文档由 `progress.hotfix_document` 指定；旧任务保留原 hotfix.md 和状态位置。

## 当前状态

```yaml
current_state: INIT
updated_at: null
```

用 `cc-nexs next <key>` 继续。P0/P1 或 `review.policy: always` 需要独立 Review。所有级别都要验证部署后的用户流程并通过 Gateway B。同一故障经授权修改范围后用 `revise-hotfix` 重新绑定。

## 历史轨迹

- (尚无)
