# cc-nexs

[English](./README.en-US.md) · [繁體中文（台灣）](./README.zh-TW.md)

> 多角色 + 狀態機驅動的 Claude Code / Codex / Pi 開發流程框架。原始碼用 monorepo 維護，釋出產物按各執行時的原生擴充套件機制分發。

![cc-nexs Lean 工作流程](./docs/assets/cc-nexs-workflow.svg)

## 這是什麼

把開發流程 SOP 拆成兩層：

- **`packages/core/`** —— 通用框架。狀態機引擎、角色註冊、reviewer 工具適配、跨平臺 hooks、i18n、共享 commands。
- **`packages/preset-*/`** —— 專案預設。宣告啟用哪些角色、用什麼工具、做什麼棧檢查、載入什麼模板。

原始碼維護方便（monorepo），分發產物扁平（每個 preset 物化進 `dist/`，自包含可裝），透過 `pnpm build` 把 core 內容物化進每個 preset 的 dist 目錄。Claude Code 與 Codex 使用 dist plugin；Pi 使用根 package manifest、擴充套件、skills 和 package agents，但三邊共用同一份 command SOP。

## 當前預設

| Preset | 適用場景 | 角色 | 工具 | 語言 |
|--------|---------|------|------|------|
| `preset-standard` | 通用多倉專案；具體技術棧由私有 overlay 注入 | **lean** 需求與 **hotfix** 修復 | 每個 Lean/Hotfix 角色可配置模型與 effort/thinking；公開 preset 不固定模型 ID | 中文 |

新增預設按 [docs/extending-presets.md](./docs/extending-presets.md) 操作。模式和角色選擇見 `preset-standard` 的 [docs/role-map.md](./packages/preset-standard/docs/role-map.md)。

新需求使用 Lean。Planner 可以自行規劃，或透過 `/cc-nexs:plan <編號> --from <檔案>` 整理既有計畫。每條驗收標準都要對應任務，並以本機檢查（LV）、測試環境驗收（TV）或兩者提供證據。整份計畫要包含本機檢查與實際測試環境操作。例如設定回復可在本機驗證，SDK 則在測試環境跑到輪詢結束並取得最終結果。

Gateway A 綁定需求與計畫。低、中風險可記錄略過計畫審查。高、極高風險由獨立 Plan Reviewer 查核，遇到阻塞可修訂一次。只有明確指定 `--auto-plan` 且符合 fast-track、低或中風險、未涉及敏感路徑等條件，才可自動通過 Gateway A。

規劃時先用 `cc-nexs environment <編號>` 查工作目錄、測試分支落後程度、既有工具與指南。確認目標環境、帳號權限、額度、資料準備及清理。Git 快取可能過期，切換目標仍需授權。以 `/cc-nexs:verify-skill` 維護專案驗證指南。

實作後做本機檢查及必要的 Review，再部署到測試環境。用 `release-test <編號> --resume --wait` 等待同一次 CI。核對實際提供服務的版本和各副本，用 `verify-guides <編號>` 取得候選版本的驗證指南，透過真實用戶端驗證最終結果。用 `--evidence-json` 逐項記錄，本機通過、環境實測、沿用和使用者豁免分開統計。因基礎設施延後的項目必須在測試環境用相同 ID 實測通過。編譯、型別與 lint 檢查不能延後。

預設使用一位獨立 Verifier。設定驗收小組時，`verify.strategy: full` 讓每位成員獨立完成全部必要檢查，`complementary` 可依風險分配不同情境，合計仍須涵蓋全部檢查。僅一人發現的失敗須由另一人獨立重跑。修復後重跑失敗、受阻、受影響及基本檢查。範圍和目標相同時，未受影響的結果可附上前次紀錄 ID 和理由後沿用。

程式碼 Review 在上 test 之前執行，且只用在黑箱驗收照不到的地方：`review.policy: risk`（預設）在 high/critical 計劃，或 candidate 改動 migration、基礎設施與 CI 檔案、以 auth、permission、secrets、payment、deploy 命名的目錄或 `review.required_paths` 時才需要；`review.policy: always` 恢復每個需求都 Review。Review 由設定的 review panel 執行：每位 reviewer 拿到同一份 brief（把這次改動弄壞，每個發現都要用實際執行證明），各自用自己的模型並行審查，可以是原生子代理或其他 agent CLI（`codex-cli`、`claude-cli`、`agy-cli`、`dsh-cli`、`pi-cli`）。有 reviewer 回報 P0/P1 時，Judge 逐條復跑其命令，只有確認跑得出來的失敗才阻塞。修復後，每個阻塞 finding 都有同 id 的本地檢查通過、且沒有改動敏感路徑，就沿用原 Review；否則針對差異做增量評審。評審未通過或測試失敗時，控制器會再次派 Developer 修復。驗收後 base 前進但仍能乾淨合併時，已驗收的 candidate 與證據保持有效；真正衝突時把 base 合進需求分支、本地構建後直接走 MR，不再重新 Review 或重新上 test。Hotfix 同樣適用：P0/P1 上 test 前 Review，P2/P3 以 test 驗收把關。瀏覽器、登入/MFA 與驗收頁面 URL 都只屬於部署後 verification；計劃沒有預授權的能力缺失進入可恢復的 `manual_required`，不回滾 test merge/CI。無法作為一個計劃整體審核與驗收的需求，拆成多個分別批准的 Lean 需求。

review 與驗收 panel 寫在 `cc-nexs.config.yml` 或 `.cc-nexs/overlay.yml`；沒有設定時，由一位原生 reviewer 和一位 Verifier 沿用各自角色的路由：

```yaml
review:
  panel:
    - id: r1
      profile: review          # 原生子代理，使用模型 profile
    - id: gpt
      executor: codex-cli      # codex-cli | claude-cli | agy-cli | dsh-cli | pi-cli
      model: gpt-6-astra
  skills:
    - .cc-nexs/review-skills/api-contracts
```

要讓各 runtime 用不同的 reviewer，把 panel 按 runtime 分開寫（`panel: { claude: [...], codex: [...], pi: [...] }`）；沒有列出的 runtime 使用預設的一位原生 reviewer。同一處設定也決定何時 Review、由誰驗收：

```yaml
review:
  policy: risk                 # risk（預設）| always
  required_paths:              # 額外需要 Review 的倉內路徑 glob
    - src/lib/public-apis/**
verify:
  strategy: full               # complementary 可將不同情境分給不同成員
  panel:                       # 不設定時只使用一位 Verifier
    - id: v1                   # 角色路由
    - id: v2
      profile: acceptance-alt  # 或 model: <id>
workflow:
  delegation: adaptive         # isolated 強制使用獨立工作階段
  local_verify:
    heavy:                     # cc-nexs heavy -- <命令>：workspace 共用的構建／測試／dev server 名額
      slots: 2
      node_max_old_space_mb: 4096
      java_max_heap: 2g
```

在 `.cc-nexs/workspace.yml` 中，倉庫的 `test_keep_target: [<glob>]` 指定 test 合併衝突時取 test 側的生成檔案。

Lean/Hotfix 模型採用風險驅動路由。有效優先順序是：公開 preset < 私有 overlay < 專案 `cc-nexs.config.yml.models` < feature profiles/routing < 命中的 routing rules < feature `models.roles` 顯式覆蓋。新 feature 模板不再生成 `models.roles`，因此日常專案配置會真正生效。

`risk_tier:auto` 時，Lean 從 Gateway A 繫結的計劃風險取值，Hotfix 從繫結的 P0/P1/P2/P3 severity 推斷。歷史 Gateway A 缺少風險欄位時，只從 hash 完全匹配的已批准 scope 派生；無法證明則按 `high` 保守升檔，絕不靜默回落 `medium`。公開規則自動把 Lean `high|critical` 的 Planner/Reviewer、Hotfix P0/P1 的 Reviewer 切到 `escalated`。公開 `escalated` 仍是 provider-neutral 的 `inherit + xhigh`；專案要切換實際高能力模型，應在私有配置覆蓋同名 profile：

```yaml
models:
  profiles:
    daily-development:
      claude:
        model: inherit
        effort: medium
      codex:
        model: inherit
        effort: medium
      pi:
        model: inherit
        effort: medium
    daily-review:
      claude:
        model: inherit
        effort: high
      codex:
        model: inherit
        effort: high
      pi:
        model: inherit
        effort: high
        fallback_models: []
    escalated:
      claude:
        model: your-strong-claude-model
        effort: xhigh
      codex:
        model: your-strong-codex-model
        effort: xhigh
      pi:
        model: your-provider/strong-model
        thinking: xhigh
  roles:
    lean-developer: daily-development
    lean-reviewer: daily-review
```

專案可以繼續分別給 Planner、Developer、Reviewer、Verifier 配置低預算日常 profile；只有命中風險規則的角色升檔。feature 顯式 profile 仍是最終人工決定，`models.routing.enabled: false` 可顯式關閉自動路由。三端始終使用獨立 Reviewer session。

配置具體模型前必須以宿主的原生子代理 override 能力為準；模型出現在頂層目錄中，不等於當前 native-agent dispatch 一定允許它。

注意：`models.routing.rules` 是有順序的陣列，後匹配規則覆蓋先匹配規則；overlay/project/feature 一旦宣告該陣列，會整體替換低層陣列，而不是按 `id` 追加。僅覆蓋 profiles/roles 時不要重複宣告 rules。

舊 Lean/Hotfix feature 已生成的預設 `models.roles` 會遮蔽專案配置，先安全預覽再遷移：

```text
/cc-nexs:migrate-feature-config <id> --dry-run
/cc-nexs:migrate-feature-config <id>
/cc-nexs:migrate-feature-config <id> --dry-run --bind-plan-risk
/cc-nexs:migrate-feature-config <id> --bind-plan-risk
```

遷移只移除結構化精確匹配舊模板的完整預設對映；任何自定義 role/profile/routing 都會保留。`--bind-plan-risk` 是獨立 opt-in：僅將 hash 驗證透過的 concrete risk 回填舊 Gateway A，並記錄 migration event；stale/缺失/歧義 scope 會拒絕寫入。

`cc-nexs dispatch` 會自動找到隨附的 preset。例行工作回傳 `execution=adaptive` 時，若能遵守相同的角色權限、模型和推理設定，目前工作階段可擔任 Planner 或經授權的 Developer。獨立判斷、平行作業、明確的模型覆寫、高風險及修復工作仍須隔離。Claude Code 和 Codex 委派給原生代理，Pi 透過 `cc_nexs_dispatch` 啟動獨立程序。

## 目錄結構

```
cc-nexs/
├── packages/                       原始碼（monorepo）
│   ├── core/                       通用框架
│   │   ├── commands/               共享 orchestrator commands（run/approve-plan/status/release）
│   │   ├── lib/                    Node.js 框架程式碼
│   │   ├── hooks/                  跨平臺 .mjs hooks
│   │   ├── schemas/                preset / workspace / overlay / progress.json v2 Schema
│   │   └── i18n/{zh-CN,en-US}.json
│   │
│   ├── preset-standard/            Lean + Hotfix 預設
│   │   ├── .claude-plugin/plugin.json
│   │   ├── .codex-plugin/plugin.json
│   │   ├── preset.yml
│   │   ├── agents/                 Lean、Hotfix 與 Compound 角色身份
│   │   ├── commands/               preset 自有階段命令（init/plan/execute/lean-review/lean-verify/hotfix）
│   │   ├── skills/ × 4
│   │   ├── docs/                   預設架構 / workflow / role-map
│   │   ├── templates/              11 份中文模板
│   │   └── hooks/hooks.json        hook 註冊（實現指令碼來自 core）
│
├── scripts/
│   └── build.mjs                   build 指令碼：core 物化進每個 preset
│
├── .claude-plugin/                 Claude Code marketplace
│   └── marketplace.json
│
├── .agents/plugins/                Codex marketplace
│   └── marketplace.json
│
├── dist/                           build 產物（**commit 進 git** 讓 GitHub / Codex marketplace 能直接裝 plugin）
│   ├── preset-standard/            扁平自包含 plugin
│   │   ├── .claude-plugin/plugin.json
│   │   ├── .codex-plugin/plugin.json
│   │   ├── commands/               preset 與 core 命令物化合併
│   │   ├── agents/
│   │   ├── skills/                 Claude Code 原 skills（不放 Codex mirror，避免汙染 Claude 側）
│   │   ├── codex-skills/           Codex command mirror skills
│   │   ├── docs/
│   │   ├── templates/
│   │   ├── hooks/                  *.mjs（來自 core）+ hooks.json（來自 preset）
│   │   ├── lib/                    core/lib 物化
│   │   ├── schemas/                core/schemas 物化
│   │   └── i18n/                   core + preset 合併
│
├── examples/
│   └── using-preset-standard/      演示專案
│
├── docs/
│   ├── architecture.md             core × preset 關係
│   ├── codex-plugin.md             Codex plugin 安裝與復刻說明
│   ├── pi-plugin.md                Pi P2 安裝、模型隔離與支援邊界
│   └── extending-presets.md        寫新預設指南
├── pi/
│   ├── extensions/cc-nexs.ts       Pi slash command + child role guard
│   ├── skills/                      lean + hotfix P2 command mirrors
│   └── agents/                      cc_nexs_dispatch 使用的 Pi 角色提示與工具
│
├── pnpm-workspace.yaml
└── package.json
```

## 構建

```bash
pnpm build             # 構建全部 preset
pnpm build:codex       # 同 build；顯式用於 Codex plugin 產物重新整理
pnpm build:standard    # 僅構建 preset-standard
pnpm validate:claude   # 校驗 Claude Code marketplace / install 指令碼入口 / skills 隔離
pnpm validate:codex    # 校驗 Codex manifest / marketplace / command mirror skills
pnpm validate:pi       # 校驗 Pi package / P2 skills / package agents / 無固定模型
pnpm validate:sop      # 校驗 lean / plan review / hotfix 的關鍵文件落點和 mirror 契約
pnpm smoke:claude-install # 用臨時 HOME 煙測 Claude Code 本地安裝形態，不碰真實 ~/.claude
pnpm smoke:pi-install  # 用臨時 PI_CODING_AGENT_DIR 驗證本地 Pi package 註冊
pnpm validate:plugins  # 同時校驗 Claude Code + Codex 兩邊 plugin 產物與安裝形態
pnpm clean             # 刪 dist
```

build 做什麼：

1. preset 自有 `commands / agents / skills / docs / templates / preset.yml / i18n` 拷進 `dist/<preset>/`
2. `core/commands` `core/hooks` 物化進 `dist/<preset>/`，**preset 同名檔案優先**（不被覆蓋）
3. `core/lib` `core/schemas` `core/i18n` 拷進 `dist/<preset>/`
4. 文字類檔案做路徑 rewrite：`core/lib/X` → `lib/X`、`_core/X` → `X`、`../core/X` → `X`
5. `.claude-plugin/marketplace.json` 自動生成，列出所有 preset 作為 Claude Code plugin
6. `.agents/plugins/marketplace.json` 自動生成，列出所有 preset 作為 Codex plugin
7. 為 Codex 生成 `codex-skills/`：每個 `commands/*.md` 都會生成一個 `$cc-nexs-*` mirror skill，仍回指原 command 文件；原 `skills/` 不寫入 Codex mirror，避免影響 Claude Code plugin
8. 為 Pi 生成 lean + hotfix command skills 和 package-qualified role agents

dist 是真正的 plugin 載體。Claude Code 讀取 `.claude-plugin/marketplace.json`；Codex 讀取 `.agents/plugins/marketplace.json`。兩者都指向同一批 `dist/preset-*`。三端入口均為僅顯式觸發：普通自然語言開發請求不會自動啟用 cc-nexs。

## 安裝

### Codex 本地安裝

```bash
cd /path/to/cc-nexs
pnpm install:local:codex
```

這會執行：

1. `pnpm build`
2. `pnpm validate:plugins`
3. 把 `dist/preset-*` 同步到 `~/.codex/plugins/cache/cc-nexs/`
4. `codex plugin marketplace add /path/to/cc-nexs`
5. 在 `~/.codex/config.toml` 中啟用 `cc-nexs@cc-nexs`

然後重啟 Codex 或開新 thread。可以在 `/plugins` 中檢查 `cc-nexs@cc-nexs` 是否已啟用；hooks 第一次執行前需要在 `/hooks` 中 review + trust。

Codex 使用顯式 skill 入口；每個 mirror skill 的 `agents/openai.yaml` 都設定 `policy.allow_implicit_invocation: false`，因此不會進入預設模型上下文。`/cc-nexs:*` 僅作為相容文字提示，不是可執行 shell/slash command：

```text
$cc-nexs-init "需求描述"             # 預設 lean
$cc-nexs-plan 01
$cc-nexs-approve-plan 01
$cc-nexs-run 01
$cc-nexs-approve-release 01
$cc-nexs-release-base 01
$cc-nexs-release-test 01
$cc-nexs-hotfix "現象描述" --repos=api  # 自動建立 hotfix 分支與 BUG 文件，不佔需求號
```

Codex 側實現方式是 command mirror skills。`$cc-nexs-run` 讀取 `commands/run.md` 作為唯一事實來源，所以 lean / hotfix 的文件寫入位置和狀態機邏輯不會分叉。審批 skill 會呼叫確定性的 `cc-nexs` 控制程式，不會手工修改 progress。詳見 [docs/codex-plugin.md](./docs/codex-plugin.md)。

### Claude Code 本地開發（一條命令）

```bash
cd /path/to/cc-nexs
pnpm install:local              # 等價於：build + 拷到 ~/.claude/plugins/cache/

```

`install:local` 做的事：

1. 跑 `build` 產出 `dist/preset-<name>/`
2. **真實複製**到 `~/.claude/plugins/cache/cc-nexs/cc-nexs/<version>/`（不軟鏈——Claude Code 啟動期會清理非標準 cache）
3. 同步 `~/.claude/plugins/installed_plugins.json` 後設資料
4. 校驗 `~/.claude/settings.json` 已啟用 plugin

完成後重啟 Claude Code 即可生效。後續改原始碼再跑一次 `pnpm install:local` 即可。Claude Code 的 commands 與原生 skills 都設定 `disable-model-invocation: true`；只會在使用者輸入 `/cc-nexs:*` 或顯式 skill 命令時執行。角色 agent 的路由描述也限定為只接受已顯式啟動的 cc-nexs 父流程排程。

### Pi P2 安裝

Pi 當前為實驗性 P2 支援，承諾 `preset-standard` lean 和 hotfix 流程。公開 GitHub 安裝：

```bash
# macOS 首選 provider（安裝後開啟 ego lite 完成一次首次引導）
npx skills add citrolabs/ego-lite
# Windows 或 ego lite 不可用時的 fallback
pi install git:github.com/injaneity/pi-computer-use@v0.4.3
pi install git:github.com/<github-owner>/cc-nexs
```

computer-use fallback 必須在專案 `.pi/computer-use.json`（或全域性配置）啟用 `{"browser_use":true,"headless":true}`。這裡的 headless 表示禁止搶佔前臺焦點、物理鍵鼠和游標；Windows 仍需要可互動桌面會話與已開啟的瀏覽器視窗。

從本倉庫開發或除錯時使用本地安裝：

```bash
pnpm install
pnpm install:local:pi
```

Pi 不呼叫 Codex CLI。生成的 Pi skills 設定 `disable-model-invocation: true`，從系統提示中隱藏，只能透過 `/cc-nexs:*` 或 `/skill:cc-nexs-*` 顯式呼叫。Lean 各角色從 cc-nexs profile 解析 `model`、`thinking` 和 `fallback_models`；`cc_nexs_dispatch` 將其傳給每個子進程，Reviewer 可用不同模型，也可用相同模型但更高 thinking。主模型不可用時只按 fallback 順序重試失敗任務。從 0.8.x 升級：cc-nexs 已不再使用 `pi-subagents`；`.pi/settings.json` 中 `fallbackModels` override 的清理方式見 [Pi P2 支援](./docs/pi-plugin.md#install)。`.pi/settings.json` 只保留 Pi 認證與 `enabledModels` 範圍。Pi 在 test merge/CI 完成後才選擇瀏覽器 provider：優先 ego lite，不可用時選擇獨立的 computer-use Verifier，並要求有效配置為 `browser_use: true`、`headless: true`。同一 child 不會同時獲得兩套 provider；兩者都不可用或登入態失效時，已部署 candidate 保持不變，verification 進入可恢復的 `manual_required`。詳見 [Pi P2 支援](./docs/pi-plugin.md)。

自動環境驗收使用各 runtime 自己的瀏覽器：Claude Code 與 Pi 在 ego lite 可用時用 ego lite（否則 Claude Code 用 `chrome-devtools-mcp`、Pi 用 headless computer-use Verifier），Codex 複用當前已登入的 in-app/Chrome 會話。Verifier 先複用瀏覽器已登入的會話；沒有時才用 `release.test.credential_ref`（`env:`、未追蹤檔案的 `dotenv:` 或 `keychain:`）透過 `cc-nexs test-account -- <命令>` 登入，不會印出帳密。三端都只在部署後訪問 `release.test.allowed_hosts`，瀏覽器、登入/MFA 或驗收 URL 缺失只會產生 `manual_required`，不會阻止 test merge/CI。不得從專案 memory、Markdown 或 Git 讀取明文賬號密碼，必要登入只允許透過 opaque `credential_ref` 對接外部 secret provider。

### Claude Code 從 GitHub 裝（其他機器 / 協作者）

```bash
/plugin marketplace add <github-owner>/cc-nexs
/plugin install cc-nexs@cc-nexs                 # preset-standard
```

`/plugin marketplace add <github-owner>/cc-nexs` 會拉倉庫根目錄的 `.claude-plugin/marketplace.json`；它的 `plugins[].source` 指向 `./dist/preset-*`——所以釋出倉庫必須包含經過可重複構建校驗的 `dist/`。

## 日常命令

Claude Code、Codex 和 Pi 共享同一命令語義，但使用各執行時的原生入口。三邊都以 `commands/*.md` 為流程事實來源，審批狀態統一由 `cc-nexs` 核心命令寫入；未出現下表入口時，三端都不得僅憑自然語言自動進入 cc-nexs。

“僅顯式觸發”只約束入口，不改變流程內部自動推進：顯式執行 `run` 後，Orchestrator 會繼續執行到既有人工門禁、明確阻塞或能力不足為止，不要求使用者逐步呼叫 `execute`、`lean-review`、`verify-local` 等內部階段命令。

| 執行時 | 推薦入口 |
| --- | --- |
| Claude Code | `/cc-nexs:plan 01`、`/cc-nexs:run 01`、`/cc-nexs:approve-release 01` |
| Codex Desktop / CLI | `$cc-nexs-plan 01`、`$cc-nexs-run 01`、`$cc-nexs-approve-release 01` |
| Pi | `/cc-nexs:plan 01`、`/cc-nexs:run 01`、`/cc-nexs:approve-release 01` |
| 普通終端 | `cc-nexs approve-plan 01`、`cc-nexs verify-local 01`、`cc-nexs approve-release 01` |

```bash
/cc-nexs:init "需求描述"          # 預設 lean；每倉獨立 worktree + feature/<id>-<slug>
/cc-nexs:init "小需求" --auto-plan  # 預先授權 Gateway A，符合條件的 fast-track 計劃不停頓
/cc-nexs:plan [編號] [--from 檔案] # 起草或整理 requirements/plan，high/critical 才做獨立計劃審核，產生臨時 HTML，停 Gateway A
/cc-nexs:approve-plan [編號]       # 批准 plan 雜湊
/cc-nexs:run [編號]                # 實現 → 本地檢查 → 需要時 Review → test/CI → 環境驗收 → Gateway B
/cc-nexs:approve-release [編號]    # Gateway B，批准精確 tested fingerprint
/cc-nexs:request-release-changes [編號] --type=... --feedback="..."  # Gateway B 提意見並安全迴流
/cc-nexs:release-base [編號]       # 批准後合併配置 base，docs 最後歸檔
/cc-nexs:run [編號] --no-auto-test-release # 本次顯式交給外部 test 釋出；人工釋出不等於 release attempt
/cc-nexs:release-test [編號]      # 完整 candidate 確定性合入 test + 調 release driver
/cc-nexs:status [編號]            # 只讀看狀態
/cc-nexs:build [--phase=...]      # 按 git diff 自動選 build/test 命令並跑
/cc-nexs:verify-skill <倉> [--docs|--workspace] [--refresh] # 產生或稽核驗證指南與功能地圖（依序：倉內、文檔倉、本地 workspace 的 .cc-nexs/verify/）
cc-nexs stats --all [--since <日期>] [--remote]   # 彙總輪數、驗收結果、停頓與反覆出現的共同原因（--remote：含其他機器分享的需求）
cc-nexs init-lean search-page --description "搜尋商品" --repos api  # 占號、建立工作目錄並初始化進度
cc-nexs environment <編號>       # 規劃前查看環境與指南
cc-nexs status <編號>            # 唯讀查詢
cc-nexs next <編號>              # 依已登記的證據推進到下一個動作
cc-nexs share-progress <編號>     # 把需求進度快照分享給其他機器（每次停下時執行）
cc-nexs heavy -- <命令>           # 在 workspace 共用名額內執行構建／測試／dev server，並限制記憶體
cc-nexs release-test <編號> --resume --wait   # 在本次執行內等待 test 部署完成
cc-nexs verify-panel <編號>       # 列出要派發的 Verifier 及其模型

/cc-nexs:hotfix "現象描述" --repos=api  # hotfix/<key> + BUG 文件，不佔需求號
/cc-nexs:hotfix [bug-key]         # 恢復：本地驗證、獨立 Review、test、Gateway B
/cc-nexs:revise-hotfix [bug-key] --reason "原因" --authorization-evidence "已有授權" # 原任務重綁
```

Gateway A/B 是狀態機暫停點，不是全域性工具鎖。等待人工確認時，父會話仍可執行使用者授權的 Git、SQL、SSH、部署、診斷和文件操作；只有 cc-nexs 的下一角色不會被派發。

### 多模組專案按目錄自動選 build 命令（v0.3 起）

混合棧倉庫（如 backend Java + 前端 Next.js）經常一個倉庫多套構建命令。`/cc-nexs:build` 會讀 `cc-nexs.config.yml` 的 `paths_override.modules`，用 `git diff` 決定本次需求改了哪些 module，**只跑命中的 module 的命令**：

```yaml
paths_override:
  diff_base: main
  build_cmd: ""      # 頂層 fallback（doc-only 改動時跑）
  test_cmd:  ""

  modules:
    - name: backend
      match: ["api-service/**"]
      build_cmd: "cd api-service && mvn -q compile"
      test_cmd:  "cd api-service && mvn -q test"
    - name: web
      match: ["web/**"]
      build_cmd: "cd web && pnpm build"
      test_cmd:  "cd web && pnpm test"
```

從任一需求 worktree 執行時會向上發現 workspace 根配置，也可顯式傳 `--config-root`。跨模組改動（同時改了 backend + web）預設最多並行 2 個獨立模組；用 `depends_on` 宣告順序約束，命中下游模組時會自動補齊依賴閉包。成功結果繫結完整 Git candidate fingerprint 並快取在倉庫外，HEAD/base/diff/untracked/命令任一變化都會重新執行。`workflow.local_verify.reuse_passed=true` 可沿用相同版本和檢查項目的本地證據。若未設定 driver，Lean 與 Hotfix 均可按已核准的驗證矩陣記錄實際命令、退出碼與證據。只有基礎設施限制才能延至測試環境補驗，且須有新的實測證據。Lint、型別檢查與編譯須在本地執行。Hotfix P0/P1 在測試前須獨立審查，P2/P3 依 `review.policy` 執行。

### 多倉 Worktree 與 Git Custodian（v0.4）

在 workspace 根目錄配置 `.cc-nexs/workspace.yml`。普通 Lean/Fast/Full 的 `/cc-nexs:init` 首先向 docs 倉遠端 base fast-forward push 一個只含 README 和 reservation marker 的最小佔號提交，讓未使用 cc-nexs 的開發者也能立即看到編號；併發衝突會重新 fetch、換號重試。佔號成功後再以各倉最新 `origin/<base_branch>` 建立 `.worktrees/<id>-<slug>/<repo-id>/`；不會使用主 checkout 當前所在的 `test`/`master`，也不會把 feature 的 upstream 錯綁到 base 分支。

```
/cc-nexs:init "需求 A"     → 建 .worktrees/01-feat-a/{docs,api,web}/
/cc-nexs:run 01            → 從 workspace 根或任一已分配 worktree 推進

# 同時另開一個需求
cd <workspace-root>
/cc-nexs:init "需求 B"     → 建另一組多倉 worktree
```

Hotfix 直接建立 `hotfix/<key>` 和 `.worktrees/<key>/<repo>/`。有關聯需求時將 BUG 寫入其 `doc/<id>.<slug>/bugs/BUG-<key>.md`；無關聯時寫入 docs 倉的 `hotfix/<key>/BUG-001.md`。機器狀態在 workspace `.cc-nexs/hotfixes/<key>/`，透過 `progress.hotfix_document` 定位 BUG，不釋出佔位提交。舊 `hotfix.md` 任務仍可恢復。同一故障的授權修訂用 `revise-hotfix` 在原分支重綁；契約擴充套件加 `--promote-lean`，在原 BUG 旁建立 Lean 文件並透過 Gateway A。

已真實部署到 test 但環境能力阻塞驗收時，使用者可以在現有 Gateway B 明確授權 `approve-release --test-exception`。控制器要求同一 candidate 的本地驗證和 Review 透過，以及授權、環境和回滾證據；保留 test 未透過的事實，僅授權配置 base 整合，不預設授權生產部署。

角色只寫職責內檔案，不執行 Git mutation。唯一的直接 docs-base 寫入是普通需求的 Custodian 第一階段佔號，且只能新建一個此前不存在的需求目錄。普通提交不執行 `git pull`。使用者明確授權合併到 master 後，由 Custodian fetch 並把最新 base 合入 feature，程式碼倉先合併、all-docs 第二階段歸檔最後合併；同一釋出任務隨後完整刪除遠端 feature、本地 feature、worktree 和 candidate ref。只有使用者明確要求保留遠端分支時才例外。

具體階段命令（角色單步呼叫）由各 preset 決定，詳見各 preset 的 README。

由控制器維護 `progress.json`。保留占號時建立的 README 和標記檔直到 `finalize-docs`。可在 `verify-local`、`record-review` 或 `record-test-verification` 加上 `--advance` 直接取得下一個動作。`next` 不會啟動 CI、批准或合併。Review 依完整候選版本相對基線的差異判定，包含先前提交與重新命名前後的路徑。

## 設計原則

1. **事件狀態機** —— `progress.json` v2 是帶 revision 的權威事件記錄，`progress.md` 僅作人類可讀檢視
2. **兩類門禁語義明確** —— Lean 固定 Gateway A（已審核、可追溯的計劃）與 Gateway B（tested candidate）；部署後驗收能力不足進入可恢復 `manual_required`，不阻塞 test 交付
3. **修復與恢復** —— 方案評審可退回修訂一次。程式碼評審或測試反覆失敗時繼續修復。測試階段卡住的候選可依實際證據退回修復或同步主幹，其他恢復須記錄使用者授權。部署進行中先用 `release-test --resume` 完成該次部署。
4. **角色邊界硬隔離** —— hooks 透過 `CC_NEXS_ROLE` 環境變數攔截越權操作
5. **預設可插拔** —— 新專案棧寫新 preset，不動 core
6. **多執行時同源** —— Claude Code、Codex、Pi 共享 command SOP；執行時只適配角色排程、模型解析和許可權攔截
7. **原始碼 / 分發分離** —— 原始碼用 monorepo 維護清晰，分發用扁平 plugin 相容 Claude Code 與 Codex 載入機制

## 狀態

當前版本只保留 Lean 需求與 Hotfix 修復，以驗收為主導：Lean 把本地不可驗證項留存為 `deferred_to_test`，在共享 test 分支完成確定性 merge/CI，只在 review policy 要求時於上 test 前做程式碼 Review，再驗收部署的版本。驗收能力不足可恢復，不回滾已經完成的交付。

除了專案在 `review.panel` 列出的 CLI reviewer，cc-nexs 的所有角色都在當前 runtime 內派發。這些 reviewer 各自獨立審同一份 brief，不互相辯論；需要跨廠商的規劃加審核流程時，請改用獨立的 `nexs-sop` skill。

## License

MIT

## 多語言與模板覆寫

執行時字串支援 `en-US`、`zh-CN` 與 `zh-TW`。將專案的 `language` 設為目標語系；preset 覆寫放在 `i18n/<locale>/strings.json`。模板可放在 `templates/<locale>/`，並以 `CC_NEXS_LOCALE` 選用；缺少的檔案會回退到預設模板，不改變既有流程契約。
