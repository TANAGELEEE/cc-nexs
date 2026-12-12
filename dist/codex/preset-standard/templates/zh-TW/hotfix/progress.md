# Hotfix {編號} · {需求短名}

> 此檔案是 `progress.json` 的只讀人類檢視；不得直接推進狀態。新任務機器狀態位於 workspace `.cc-nexs/hotfixes/<key>/`，BUG 文件由 `progress.hotfix_document` 指定；舊任務保留原 hotfix.md 和狀態位置。

## 當前狀態

```yaml
current_state: INIT
updated_at: null
```

用 `cc-nexs next <key>` 繼續。P0/P1 或 `review.policy: always` 需要獨立 Review。所有等級都要驗證部署後的使用者流程並通過 Gateway B。同一故障經授權修改範圍後用 `revise-hotfix` 重新綁定。

## 歷史軌跡

- (尚無)
