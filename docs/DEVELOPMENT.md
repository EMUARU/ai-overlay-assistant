# 開發流程

這份文件說明這個專案從「想到一個需求」到「使用者裝上新版本」的每一步：
做什麼、在哪裡做、為什麼要這樣做。流程本身就是這個 repo 實際在用的流程，
每一步都附上這個專案裡真的發生過的例子。

```
 需求 ──▶ 規格 ──▶ 設計 ──▶ 拆工作 ──▶ 實作 + 測試 ──▶ PR + 審查 ──▶ CI ──▶ 合併 ──▶ 發佈（CD）──▶ 驗收 / 回饋
 Issue    SPEC.md   ADR      分支       程式 + tests     PR 範本        Actions  main    tag → Release   Bug Issue
   ▲                                                                                                     │
   └─────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

## 0. 開發前期：角色與文件

真實團隊在寫程式前，產品、設計、架構、測試各自會先產出文件並互相交接。這個專案由 AI agent 擔任這些角色，
使用者（草）是產品負責人與驗收者。角色、關卡（Definition of Ready / Done）、RACI 與交接方式見
[團隊流程（TEAM.md）](TEAM.md)。

| 角色 | 文件 | 回答的問題 |
|---|---|---|
| 產品經理 | [PRD v0.3.0](product/PRD-v0.3.0.md)、[產品定位（提案）](product/POSITIONING.md) | 解決誰的什麼問題、做哪些不做哪些、優先序理由、怎麼算成功 |
| UX 設計師 | [UX 設計](design/UX.md) | 畫面長怎樣、各狀態顯示什麼、怎麼操作、無障礙要求 |
| 架構師 | [系統架構](architecture/ARCHITECTURE.md)、[威脅模型與隱私審查](architecture/THREAT-MODEL.md)、[ADR](adr/README.md) | 各部分怎麼接、資料流向哪裡、新功能放哪個模組、有什麼安全風險 |
| QA 負責人 | [測試策略](qa/TEST-STRATEGY.md)、[測試計畫 v0.3.0](qa/TEST-PLAN-v0.3.0.md) | 哪些風險要測、怎麼測、使用者實機驗收清單與簽核 |

下面第 1–10 步是一個 Issue 從需求到上線的流程；每個 Issue 開工前要通過 TEAM.md 的 Definition of Ready。

## 節奏：Scrum Sprint + Kanban 看板

第 1–10 步說明「一個 Issue 怎麼走」；**什麼時候做哪些 Issue** 由一週一輪的 Sprint 決定（混合式敏捷，細節見
[敏捷流程（process/AGILE.md）](process/AGILE.md)）：

| 時間 | 做什麼 | 紀錄 |
|---|---|---|
| 週一 | Sprint 規劃：草確認 Sprint 目標與項目（依優先序與速度挑選） | `docs/sprints/sprint-NN-plan.md` |
| 每天 | 非同步站會：協調者在專案對話貼「昨天 / 今天 / 卡住」 | 專案對話 |
| Sprint 中 | 看板上一件一件流動：進行中 ≤ 1、審查中 ≤ 2、待驗收 ≤ 3；P0 Bug 可插隊 | [GitHub Projects 看板](process/BOARD.md) |
| 週日 | Sprint 檢視（草用 CI 安裝檔驗收）+ 回顧（數據、改進行動） | `docs/sprints/sprint-NN-retro.md` |

每個 Issue 用 `points: 1|2|3|5|8|13` 標籤估點（相對大小，不是工時），13 點要先拆。
所有 Sprint 紀錄在 [docs/sprints/](sprints/README.md)。

## 1. 需求：GitHub Issue

**做什麼**：每個新功能、問題都先開一個 Issue。功能用「功能需求」範本，問題用「錯誤回報」範本
（`.github/ISSUE_TEMPLATE/`）。

一個好的功能 Issue 有三樣東西：

- **使用者故事**：「身為 ___，我想要 ___，這樣 ___。」說清楚是誰、要什麼、為什麼。
- **驗收標準**：做到什麼程度才算完成，要寫成可以檢查的句子。
  例如「Whisper 在一般筆電上，對方說完一句話後 3 秒內出現文字」，而不是「Whisper 要快」。
- **範圍外**：明確寫出不做什麼，避免越做越多。

**為什麼**：寫下來的需求可以被討論、排優先順序、追蹤進度；口頭需求做完才發現理解不同是最貴的錯誤。

**標籤**：`type: feature` / `type: bug` / `type: docs` / `type: ci`，加上 `priority: high|medium|low`，
以及估點 `points: 1|2|3|5|8|13`（[估點方式](process/AGILE.md#4-估點)）。
**里程碑**：每個 Issue 掛在一個版本（例如 `v0.2.0`），版本內的 Issue 都關掉就可以發佈。

例子：使用者回報「語音有夠慢，幾分鐘都沒好」→ 錯誤回報 Issue，附上重現步驟與預期結果。

## 2. 規格：`docs/SPEC.md`

**做什麼**：把 Issue 的驗收標準整理進產品規格。每一條需求有編號（例如 `F4b.8`），
並標明怎麼驗證：**[自動]**（有測試）、**[人工]**（要在真的 Windows 上看）、**[程式審查]**。

**為什麼**：Issue 會被關掉，規格是「現在這個產品應該怎麼運作」的唯一來源。
改行為的 PR 一定要同時改規格（`CLAUDE.md` 也這樣要求）。

## 3. 設計：架構決策紀錄（ADR，`docs/adr/`）

**做什麼**：遇到「有好幾種做法、選了就很難改」的決定時，寫一份短 ADR：
背景、考慮過的選項、決定、後果。範本在 `docs/adr/0000-template.md`。

**為什麼**：半年後沒人記得「為什麼用 Tauri 不用 Electron」。ADR 讓決定可以被理解、被挑戰，
新加入的人也不會重新爭論已經決定的事。ADR 不修改，要推翻就寫一份新的並標示「取代 000X」。

什麼時候要寫：選框架、選資料存放方式、安全相關的取捨、會影響很多檔案的模式。
什麼時候不用：命名、單一函式的寫法。

## 4. 拆工作與分支

**做什麼**：一個 PR 只做一件事（一個 Issue 或一組緊密相關的 Issue）。從最新的 `main` 開分支：

```
git fetch origin main
git checkout -b feat/whisper-speed origin/main
```

分支命名：`feat/…`、`fix/…`、`docs/…`、`ci/…`。`main` 永遠可以發佈，不直接推到 `main`。

**為什麼**：小 PR 容易審查、容易回滾；`main` 保持乾淨，任何時候都能出版本。

**合併後的分支**：PR 合併後分支就刪掉，`main` 是唯一長期存在的分支，分支清單只看得到進行中的工作。
repo 設定開啟「Automatically delete head branches」（Settings → General → Pull Requests），合併時 GitHub 自動刪除；
刪掉的分支可以在已合併的 PR 頁面按「Restore branch」救回，commit 也都已經在 `main` 裡。
本機清理：`git fetch --prune` 移除已刪的遠端分支，`git branch -d <分支>` 刪本機分支。

> 本專案的 AI 開發環境限定只能推一個固定分支（`claude/project-thread-…`），所以每個 PR 都從最新的 `main`
> 重新建立這個分支再開新 PR，等同「用完即刪、下次重開」。

## 5. 實作 + 測試

**放哪裡**（見 `CLAUDE.md`）：

- 邏輯放在 `src-tauri/crates/overlay-core`（Rust，不依賴 Tauri）或純 TS 模組，在任何電腦都能測。
- `src-tauri/src` 和 `src/app.ts` 只做接線（呼叫 Windows API、DOM 事件）。

**測試金字塔**：

| 層級 | 數量 | 例子 |
|---|---|---|
| 單元測試 | 最多、最快 | `resizePair` 拖曳計算、VAD 切段、重取樣頻率、提示詞組裝 |
| 整合測試 | 中等 | 模擬 Deepgram 伺服器斷線重連、用真的 Whisper 模型跑完整辨識流程 |
| 端到端 / 冒煙測試 | 少、最慢 | CI 實際啟動安裝好的程式，截圖確認視窗不會被截到 |
| 人工驗收 | 最少 | `docs/SPEC.md` §6 清單，在真的 Windows 上看 |

**修 bug 的順序**：先寫一個會失敗的測試重現問題 → 修好 → 測試變綠。這樣同一個 bug 不會回來。
例子：Whisper 太慢 → 先加「實際參數必須比預設參數快」的速度測試，再調參數。

**本機檢查**（推之前跑）：

```
npm run typecheck && npm test && npm run build
cd src-tauri && cargo fmt --all && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
```

## 6. Pull Request 與程式碼審查

**做什麼**：推分支、開 PR，填 PR 範本（`.github/pull_request_template.md`）：
摘要、關聯的 Issue（`Closes #12` 合併時會自動關掉 Issue）、怎麼測的、規格 / 文件 / CHANGELOG 有沒有更新。

**審查看什麼**：

1. 正確性：邏輯對不對、邊界情況（空值、斷線、裝置拔掉）。
2. 測試：新行為有沒有測試、測試真的會在出錯時失敗嗎。
3. 安全：金鑰只經過 `secrets.rs`、模型輸出經過 DOMPurify。
4. 可讀性：命名、註解寫「為什麼」而不是「做什麼」。
5. CSS 與版面：改到 `hidden` 切換或 `display` 樣式時，確認 CSS 不會蓋過 `hidden`（`styles.css` 有全域 `[hidden] { display: none !important }`，`tests/styles.test.ts` 守住）；jsdom 不套用樣式表，版面位置（sticky、grid、捲動）要在真的瀏覽器裡量（`tests/layout.browser.test.ts`）。來源：Sprint 0 回顧 A1、PR 60 審查。
6. 數字附出處：文件、PR 描述與作品集裡的每個數字（測試數、速度、比例）附指令輸出、CI 連結或檔案行號，審查時逐一打開核對。來源：Sprint 0 回顧 A3。

**Commit 訊息**：第一行用祈使句簡述（≤ 72 字元），空一行後寫為什麼這樣改。

## 7. 持續整合（CI，`.github/workflows/ci.yml`）

每個 PR 和每次推到 `main` 都自動跑 6 個平行工作，沒標明的都在 `windows-latest`：

| 工作 | 內容 |
|---|---|
| frontend | `npm ci`、型別檢查、vitest、Vite 建置 |
| rust-lint | `cargo fmt --check`、`cargo clippy -D warnings`（含 Whisper GPU 版） |
| rust-test | `cargo test --workspace --features vulkan`、Whisper 端到端與速度比較（無 GPU，驗證 CPU 退回）、模型雜湊驗證（需網路） |
| fuzz | ubuntu：把亂數輸入餵給 Deepgram 訊息與設定檔的解析，各 60 秒。本機：`cd src-tauri/crates/overlay-core && cargo +nightly fuzz run settings fuzz/corpus/settings fuzz/seeds/settings`。CI 的 nightly 固定在某一天，偶爾手動更新 |
| package | `tauri build` 產出 NSIS 安裝檔（附 Vulkan loader）、靜默安裝後對安裝好的程式做冒煙測試、上傳 `installer` |
| coverage | （ubuntu）前端 vitest 與 Rust `overlay-core`（含 Whisper，用 tiny 模型在 CPU 跑）的測試覆蓋率，寫在執行摘要；低於 `scripts/coverage-minimum.json` 就紅燈。門檻只能往上調：改完執行 `node scripts/coverage.ts badge` 更新 README 徽章 |

**規則**：全部綠燈才能合併。紅燈要找到根本原因再修，不重跑碰運氣、不跳過測試。

## 8. 合併

PR 綠燈且審查通過後用 merge commit 合併到 `main`，保留完整歷史。合併後分支可以刪掉。

## 9. 發佈（CD，`.github/workflows/release.yml`）

**版本號**：語意化版本 `MAJOR.MINOR.PATCH`。

- `PATCH`（0.2.0 → 0.2.1）：只修 bug。
- `MINOR`（0.2.x → 0.3.0）：新增功能，向下相容。
- `MAJOR`：不相容的變更（例如設定檔格式改了要重設）。1.0 之前 MINOR 也可能不相容。

**發佈步驟**：

1. 確認里程碑內的 Issue 都已完成。
2. 開一個 PR：把 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json` 的版本改成新版本，
   並把 `CHANGELOG.md` 的「未發佈」段落改成新版本號與日期。
3. 合併後觸發發佈，兩種方式擇一：
   - GitHub 網頁：**Actions → Release → Run workflow**，分支選 `main`，版本填 `0.2.0`。
     workflow 會在它建置的 commit 上建立 `v0.2.0` 標籤。
   - 指令列：在 `main` 上打標籤並推上去：

     ```
     git tag v0.2.0
     git push origin v0.2.0
     ```

4. `release.yml` 自動：檢查標籤和三個檔案的版本一致、CHANGELOG 有該版內容、commit 在 `main` 上、這個版本還沒發佈過 →
   跑測試 → 建置安裝檔 → 冒煙測試 → 建立 GitHub Release（附安裝檔、SHA-256、CHANGELOG 該段內容）。
5. 使用者到 Releases 頁面下載新版安裝。程式內自動更新等 repo 公開後再加（見 ADR 0008）。

**為什麼**：發佈是可重複的指令，不是手動步驟；每個版本都能追溯到一個 commit、一份 CHANGELOG。

## 10. 驗收與回饋

在真的 Windows 上照 `docs/SPEC.md` §6 驗收。發現問題就開錯誤回報 Issue，回到第 1 步。

## 附錄：這個專案目前的取捨

- **只有一位人類成員**：程式由 AI 開發者撰寫，另一個 AI agent 獨立審查（作者與審查者不能是同一個），再加上 CI 把關；
  有其他人加入時，改成在分支保護規則要求一位審查者。
- **看板由草建立**：GitHub Projects 只能用網頁或 GraphQL 建立，AI 開發環境只有 REST API，所以看板由草依 [BOARD.md](process/BOARD.md) 建立一次。
- **沒有程式碼簽章憑證**：安裝檔會出現 Windows SmartScreen 警告（憑證需要付費）。
  Release 附上 SHA-256，可以確認下載的檔案沒被竄改。
- **私人 repo**：Release 檔案要登入 GitHub 才能下載，所以還沒有程式內自動更新（ADR 0008）。
