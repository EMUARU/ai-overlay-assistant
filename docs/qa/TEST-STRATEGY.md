# 測試策略（QA）

> 角色：QA 負責人。這份是「活的」文件：測試方法、風險排序、品質關卡改變時就更新。
> 各版本的具體測試案例在測試計畫，例如 [TEST-PLAN-v0.3.0.md](TEST-PLAN-v0.3.0.md)。
> 規格與每條需求的驗證方式（**[自動] / [人工] / [程式審查]**）以 [`docs/SPEC.md`](../SPEC.md) 為準。

## 1. 品質目標

這個產品的品質不是「測試數量多」，而是下面四件事在使用者真的開會、面試時成立：

| # | 品質目標 | 量測方式 | 目前狀態 |
|---|---|---|---|
| Q1 | **分享螢幕、錄影、截圖時看不到浮動視窗**（使用者第一優先） | CI 冒煙測試實際截圖比對 + 使用者在 Teams / Zoom / Meet / OBS 實測 | 自動：有；人工：v0.1 起每版要做 |
| Q2 | **在對的時間自動回答**：真正的問題會觸發、寒暄與陳述句不觸發 | 標註例句集的正確率（#14：≥ 40 句，正確率寫進測試） | 目前只有少量規則測試 |
| Q3 | **夠快**：對方說話後約 1 秒出現逐字稿；問完後第一個字出現時間（基準在第一次實測後寫回） | N1 延遲量測（§5.1），寫進驗收紀錄 | 只有 Whisper 速度比較，沒有端到端延遲基準 |
| Q4 | **安全與隱私**：金鑰不落地、模型輸出不能注入腳本、日誌不含內容、只走加密連線 | 單元測試 + 程式審查清單（§5.4） | 有測試；審查清單本文件新增 |

不追求的目標：100% 覆蓋率、跨平台（macOS / Linux 在範圍外）、對抗監考 / 防作弊軟體（ADR 0002 明確不做）。

## 2. 以風險決定測試重點

路徑說明：`tests/` 指前端測試資料夾；`overlay-core/` 指 `src-tauri/crates/overlay-core/`。

**評分**：可能性 1–3 × 影響 1–3 = 風險分數。分數 ≥ 6 的風險必須有自動測試**且**有人工驗收項目；CI 無法重現的（R9 Windows 版本差異）以實機驗收紀錄替代，並在下表註明。

| 風險 | 可能性 | 影響 | 分數 | 對策（測試層級） |
|---|---|---|---|---|
| R1 防截圖失效（某次顯示視窗沒重套 `WDA_EXCLUDEFROMCAPTURE`、Windows 更新改行為、多螢幕） | 2 | 3 | **6** | 冒煙測試讀回 affinity + 截圖對照組；每版人工在 4 種分享 / 錄影工具驗證；顯示、隱藏、切換隱身後都要測 |
| R2 自動回答誤觸發（寒暄、自言自語）或漏觸發（多句描述後才問） | 3 | 2 | **6** | `autoAnswer` 單元測試 + 標註例句集（#14）；人工用面試影片實測 |
| R3 語音辨識延遲太高（Whisper 在弱 CPU、Deepgram 網路差） | 3 | 2 | **6** | Whisper 速度比較測試（CI 摘要）；F4b.6 慢速提示（程式審查）；人工在使用者電腦量 N1 |
| R4 API 金鑰外洩（寫進 `settings.json`、日誌、網址、錯誤訊息） | 1 | 3 | 3 | 設定檔不含金鑰測試、日誌與匯出遮蔽金鑰測試、Deepgram 金鑰在標頭不在網址測試；審查清單 |
| R5 模型輸出 XSS（回答中夾帶 `<script>`、事件屬性、`javascript:` 連結） | 2 | 3 | **6** | `markdown.test.ts`（DOMPurify）；CSP 審查；新增會渲染模型輸出的元件（翻譯、術語解釋、報告）都要加注入測試 |
| R6 音訊裝置邊界（拔除、切換預設裝置、xrun、奇怪取樣率） | 3 | 2 | **6** | DSP 單元測試（各種取樣率 / 聲道）；裝置清單前端測試；人工拔插耳機 |
| R7 Whisper 在弱 CPU / 無 GPU 太慢或當機（指令集、Vulkan） | 2 | 2 | 4 | 可攜建置（ADR 0006）；CI 無 GPU 驗證 CPU 退回（PR 12）；人工在使用者硬體量速度 |
| R8 提示詞費用爆量（整場記憶、知識庫、截圖重複送出） | 2 | 2 | 4 | 提示詞組裝測試驗證長度上限；截圖只附當次的測試；人工看一場 30 分鐘面試的 token 用量 |
| R9 Windows 版本差異（Win10 2004 以前不支援 `WDA_EXCLUDEFROMCAPTURE`、Win11 工具視窗樣式） | 2 | 3 | **6** | CI 只有 windows-latest（Server 2022），所以使用者實機驗收要記錄 Windows 版本；已知限制寫進 README |
| R10 新功能（翻譯、術語、知識庫）讓主流程變慢或卡 UI | 2 | 2 | 4 | 節流 / 快取單元測試；人工長時間使用（§5.3） |

新增功能時，在測試計畫裡標出它碰到哪些風險；碰到 R1、R5 的 PR 一律要附人工驗收項目。

## 3. 測試層級與這個 repo 的對應

```
        ▲ 少、慢、貴
        │   人工驗收（使用者實機）      ← 每版發佈前，草在自己的 Windows 上
        │   探索式測試                  ← 大功能合併前，開發者 / QA
        │   端到端冒煙（OVERLAY_SMOKE_TEST） ← 每個 PR 的 CI package 工作
        │   整合測試（模擬伺服器、真模型） ← 每個 PR 的 CI rust-test 工作
        │   單元測試（vitest、cargo test）   ← 推之前本機 + 每個 PR
        ▼ 多、快、便宜
```

| 層級 | 工具 / 位置 | 範圍 | 誰跑 | 什麼時候 | 通過標準 |
|---|---|---|---|---|---|
| 單元（前端） | vitest + jsdom，`tests/*.test.ts`，假的 `Backend`（`tests/helpers.ts`） | 純 TS 模組（`autoAnswer`、`prompt`、`transcript`、`layout`、`markdown`）與 `app.ts` 的 DOM 行為 | 開發者本機；CI `frontend` | 推之前、每個 PR | 全綠；新行為必須有測試 |
| 單元（Rust） | `cargo test -p overlay-core`，各模組 `#[cfg(test)]` | DSP、VAD、設定驗證、Deepgram 協定解析、影像縮放、Proxy 解析 | 開發者（Linux 也能跑）；CI `rust-test` | 推之前、每個 PR | 全綠；`clippy -D warnings`、`fmt --check` |
| 隨機輸入（property） | proptest：`overlay-core/tests/properties.rs`；fast-check：`tests/properties.test.ts` | 任何輸入都要成立的規則：重取樣長度與範圍、音訊怎麼切塊結果都一樣、清理跳針不動到數字且做兩次結果相同、使用者說話後不會自動回答、冷卻時間內的問題會合併 | 開發者本機；CI `rust-test`、`frontend` | 推之前、每個 PR | 全綠；失敗時會印出縮到最短的反例，修好後把反例加成一般測試（proptest 自己存的 `proptest-regressions` 因此不進版控） |
| 模糊測試（fuzz） | cargo-fuzz：`overlay-core/fuzz/`（Deepgram 訊息、設定檔） | 解析外部文字不會當掉；接受的設定檔寫出再讀回要一樣 | CI `fuzz`（ubuntu，需要 nightly） | 每個 PR，各 60 秒 | 沒有當掉；弄壞它的輸入會附在 CI artifact |
| 整合 | `src-tauri/crates/overlay-core/tests/deepgram_mock.rs`（本機 WebSocket 假伺服器、CONNECT Proxy）、`src-tauri/crates/overlay-core/tests/whisper_e2e.rs`（真的 Whisper 模型 + 測試音檔）、`model_download.rs`（本機 HTTP 伺服器）；前端以模擬 SSE 測 Claude 串流（`llm.test.ts`） | 跨模組流程、網路錯誤、重連、真模型辨識 | CI `rust-test` | 每個 PR；`--ignored` 網路測試在 CI 跑 | 全綠；速度比較寫進 CI 摘要 |
| 端到端冒煙 | `src-tauri/src/smoke.rs`，`OVERLAY_SMOKE_TEST=report.json` 啟動安裝後的 exe | 前端載入、快捷鍵註冊、工具視窗樣式（不進 Alt+Tab）、防截圖（讀回 affinity + 實際截圖對照組） | CI `package` | 每個 PR、每次發佈 | 報告所有必要檢查通過，exit 0 |
| 探索式 | 測試章程（charter），30–60 分鐘一次 | 新功能的組合情境（例：精簡模式 + 自動回答 + 多螢幕） | 開發者 / QA | P0、P1 功能合併前 | 發現的問題都開 Issue |
| 人工驗收 | 測試計畫的「使用者實機驗收清單」 | CI 做不到的：真的會議軟體分享、真的聲音裝置、真的 GPU、主觀回答品質 | **使用者（草）** | 每個版本發佈前；重大修正後 | 清單全部通過並在發佈 PR 簽核（§7） |

**原則**：

- 邏輯放 `overlay-core` 或純 TS 模組，讓它在單元層就能測；`app.ts`、`src-tauri/src` 只做接線（`CLAUDE.md`）。
- 能在 CI 自動化的就不要留給人工；人工清單只放「需要真硬體、真軟體或主觀判斷」的項目。
- 每個 **[人工]** 規格項都必須出現在某一版的實機驗收清單裡，否則等於沒驗證。

## 4. 目前覆蓋盤點（main 上的 v0.2.0；標「PR 12」的項目尚未合併）

約 84 個 vitest 測試、74 個 Rust 測試（含 `#[ignore]` 網路測試）。依規格區域：

| 規格區域 | 自動測試 | 檔案 | 只有人工 / 缺口 |
|---|---|---|---|
| F1 浮動視窗、隱身 | 隱身切換與四處同步、視窗控制、透明度；冒煙測試驗證防截圖與工具視窗 | `tests/app.test.ts`、`src-tauri/src/smoke.rs` | 真的 Teams / Zoom / Meet / OBS 分享；拖曳、滑鼠穿透、系統匣（F1.3–F1.5） |
| F2 快捷鍵 | 預設可解析且不重複、錄製、拒絕無效 | `src-tauri/src/hotkeys.rs`、`tests/app.test.ts` | 儲存後立即生效（冒煙只驗證註冊） |
| F3 音訊擷取 | 降混與重取樣（44.1k / 48k / 96k、單 / 立體 / 5.1）、音量條、拔除裝置仍可選 | `overlay-core/src/dsp.rs`、`src-tauri/src/audio.rs`、`tests/app.test.ts` | WASAPI loopback 實際收音、裝置拔除不當機（F3.1、F3.5） |
| F4a Deepgram | URL 參數、訊息解析、金鑰在標頭、CloseStream、斷線重連、401 不重試、KeepAlive、Proxy | `overlay-core/src/deepgram.rs`、`overlay-core/tests/deepgram_mock.rs` | 真實網路下的延遲（N1） |
| F4b Whisper | VAD 切段、幻覺過濾、真模型辨識、即時參數比預設快、GPU→CPU 退回（PR 12，未合併） | `overlay-core/src/vad.rs`、`whisper.rs`、`tests/whisper_e2e.rs`、`overlay-core/tests/model_download.rs` | 使用者電腦的實際速度與辨識品質；有 GPU 的速度 |
| F5 螢幕擷取 | 縮放到 Claude 影像上限、JPEG 編碼 | `overlay-core/src/vision.rs`、`src-tauri/src/screen.rs` | 多螢幕選對螢幕（F5.1） |
| F6 AI 回答 | 串流、請求內容、歷史上限、拒答 / 截斷、新提問中斷舊的、金鑰錯誤 | `tests/llm.test.ts`、`tests/prompt.test.ts`、`tests/app.test.ts` | 回答品質（主觀） |
| F7 設定 | 驗證、缺欄位預設、損毀備份、原子寫入、不含金鑰 | `overlay-core/src/settings.rs`、`src-tauri/src/secrets.rs` | 設定頁分區收合（F9.7） |
| F8 自動回答 | 問句判斷、停頓計時、對方繼續說話重新計時、自己回答取消、冷卻、開關 | `tests/autoAnswer.test.ts`、`tests/app.test.ts` | **只有約 10 個例句**，沒有正確率指標（#14） |
| F9 便利功能 | 複製、匯出、字體、回答紀錄、程式碼區、版面收合 / 叫回 | `tests/app.test.ts`、`tests/layout.test.ts`、`tests/transcript.test.ts` | 回答從頂端顯示（F9.13） |
| F10 網路與隱私 | 拒絕非本機的未加密網址、Proxy 解析與 CONNECT 通道 | `overlay-core/src/net.rs`、`overlay-core/tests/deepgram_mock.rs`、`overlay-core/tests/model_download.rs` | 日誌不含內容靠程式審查；金鑰遮蔽有測試（`overlay-core/src/logs.rs`） |
| 發佈 | 版本一致、CHANGELOG 抽取 | `tests/release.test.ts` | — |

**已知缺口與處理方式**：

| 缺口 | 影響的風險 | 處理 |
|---|---|---|
| 沒有覆蓋率量測，無法客觀說「哪裡沒測到」 | 全部 | Issue #27：CI 產生前端（vitest `--coverage`）與 Rust（`cargo llvm-cov`）覆蓋率寫進 job summary；先量測、不設門檻，一版後再訂最低值 |
| CI 沒辦法用真的會議軟體分享螢幕 | R1 | 冒煙測試用截圖對照組替代；真的分享留在每版人工清單第一項 |
| 沒有回答延遲基準 | R3 | §5.1 的量測方法；先由人工記錄，之後考慮在 `llm.ts` 加首字時間（只在記憶體、不寫檔） |
| 自動回答判斷沒有標註資料集 | R2 | #14 建立 `tests/fixtures/questions.json` 並在測試輸出正確率 |
| `app.ts` 單檔近千行、測試集中在 `app.test.ts` | 維護性 | 新功能抽成純模組（例 `wizard.ts`、`memory.ts`、`kb.ts`）各自測試 |
| CI 只有 Windows Server 2022，沒有 Win10 / Win11 家用版 | R9 | 實機驗收紀錄 Windows 版本與組建號 |

## 5. 非功能測試

### 5.1 延遲（N1）

| 指標 | 起點 | 終點 | 目標 | 怎麼量 |
|---|---|---|---|---|
| 逐字稿延遲（Deepgram） | 播放的語音說出某個字 | 該字以暫定文字出現 | ≈ 1 秒 | 播放有時間軸的測試影片，螢幕錄影（隱身關閉）逐格比對；量 10 句取中位數 |
| 逐字稿延遲（Whisper） | 一句話結束 | 定稿文字出現 | 3 秒內（一般筆電、base / small） | 同上；CI 速度比較是相對值，實機量絕對值 |
| 自動回答首字時間 | 對方問句的最後一個字 | 回答第一個字出現 | 停頓設定（預設 1.2 s）+ 數秒 | 同上；記錄模型與 effort |
| 手動回答首字時間 | 按下 `Ctrl+Shift+Enter` | 第一個字 | 基準在第一次實測後寫回（Opus + effort low），之後不得明顯變慢 | 同上 |

結果寫進實機驗收簽核的「延遲」欄，作為下一版的比較基準。

### 5.2 資源使用

連續聆聽 60 分鐘（Deepgram 與 Whisper 各一次），用工作管理員或 `Get-Process` 每 5 分鐘記錄 CPU 與記憶體：

- 記憶體不持續成長（60 分鐘內增加 < 100 MB，逐字稿本身除外）。
- Deepgram 模式閒置時 CPU < 5%；Whisper 模式不讓其他程式（會議軟體）卡頓。

### 5.3 長時間測試（soak）

**自動，每週一次**（`.github/workflows/soak.yml`，#75）：安裝好的程式用本機 Whisper base 聽 2 小時錄好的語音（兩位說話者輪流，正常速度），每分鐘量整個程式（含 WebView2）的記憶體。通過標準寫在 `scripts/soak.ts`：最後四分之一的記憶體中位數比暖機後的那四分之一多不超過 60 MB、最久 120 秒內一定有新逐字稿、引擎沒有被自動重啟、畫面持續更新、程式沒有中途結束。結果與曲線在該次執行的摘要。不擋 PR；改到這個測試本身的 PR 會先跑 20 分鐘，那只確認測試本身會動：兩段的間隔短，每分鐘漏 6 MB 以上才抓得到；2 小時那次約每分鐘 1 MB 就抓得到。沒有涵蓋：真的聲音裝置、Deepgram、GPU、AI 回答（CI 沒有金鑰）。

**人工**：每個 MINOR 版本做一次 90 分鐘模擬會議：聆聽 + 自動回答開啟 + 中途切換隱身、收合區塊、拔插耳機、斷網 30 秒再恢復。通過標準：不當機、Deepgram 自動重連、逐字稿與回答區仍可操作、匯出內容完整。

### 5.4 隱私與安全檢查清單

每個碰到網路、檔案、模型輸出或金鑰的 PR，審查時逐項勾選：

- [ ] 金鑰只經過 `secrets.rs`；`settings.json` 不含金鑰（有測試）；錯誤訊息不印出金鑰。
- [ ] 新的對外連線是 HTTPS / WSS，且加進 CSP `connect-src`（`tauri.conf.json`）時有理由；非本機的 `http://` 被拒絕（`net.rs`）。
- [ ] 模型輸出、匯入檔案內容、翻譯 / 術語解釋結果都經過 `markdown.ts`（DOMPurify）或 `textContent`，不用 `innerHTML` 直接塞字串；新元件有 `<img onerror>`、`<script>`、`javascript:` 注入測試。
- [ ] 不新增遙測或錄音存檔；新的日誌只記長度與時間，不記說了、看到或輸入的內容（F10.3、F10.5）。實機檢查：使用一場後 `%APPDATA%\dev.personal.ai-overlay-assistant\` 只有 `settings.json`、`settings.json.bak`（若有）與模型；版面存在 WebView2 的 localStorage設定。
- [ ] 本機處理的資料（PDF 匯入、知識庫）不送到 Claude 以外的服務；送到 Claude 的只有提示詞需要的片段。
- [ ] 選 Whisper 時沒有音訊離開本機（F10.4）。

## 6. 測試資料政策

| 資料 | 位置 | 規則 |
|---|---|---|
| 自動回答標註例句（#14） | `tests/fixtures/questions.json` | ≥ 40 句，中英各半；每句標 `expected: "question" \| "chitchat" \| "statement" \| "continuation"`；包含寒暄（「聽得到嗎」）、多句情境題、「我再補充一下」、反問句、英文 `walk me through`。測試輸出正確率，低於門檻即失敗 |
| 測試音檔 | CI 從固定網址下載並快取（`ci.yml` Whisper test assets），不放進 repo | 公開授權的語音；記錄來源與 SHA-256 |
| PDF / TXT / MD（#16、#22） | `tests/fixtures/docs/` | 自己產生的假履歷、假職缺（中英文、多頁、含表格）；一份**掃描型 PDF**（只有圖片、沒有文字層）；一份損毀的 PDF；一份超大檔案（測上限） |
| 模型下載 | 單元測試用本機 HTTP 伺服器；只有 `--ignored` 測試連 Hugging Face | 雜湊固定在 `models.rs` |
| Claude 回應 | 模擬 SSE（`llm.test.ts`） | 不在測試中呼叫真的 API、不花錢 |

**禁止**：真實個人履歷、真實面試錄音、任何 API 金鑰或 Workspace ID 放進 repo 或 CI log。CI 需要的祕密只放 GitHub Secrets（目前不需要）。

## 7. 缺陷管理

### 嚴重度

| 等級 | 定義 | 這個產品的例子 | 處理 |
|---|---|---|---|
| **S1 致命** | 核心承諾失效或資料 / 安全問題 | 分享螢幕時對方看得到浮動視窗；金鑰被寫進檔案；模型輸出能執行腳本；啟動即當機 | 停止發佈；立即修；修好前不合併其他功能 |
| **S2 嚴重** | 主要功能不能用，沒有替代方案 | 聽不到聲音沒有逐字稿；自動回答完全不觸發；Whisper 幾分鐘都沒結果（#6） | 該版必修 |
| **S3 一般** | 功能可用但有錯，有替代方案 | 收合的區塊叫不回來但能重設版面（#11）；某快捷鍵錄製失敗但可手打 | 排入當前或下一版 |
| **S4 輕微** | 外觀、文字、偶發小問題 | 提示文字錯字、對齊差 1px | 有空再修 |

### 流程

1. 使用錯誤回報範本（`.github/ISSUE_TEMPLATE/bug.yml`）開 Issue：重現步驟、預期 / 實際結果、Windows 版本、STT 引擎、截圖（隱身關閉）。標 `type: bug` 與 `priority`，S1 / S2 對應 `priority: high`。
2. **每個 bug 修正都要先有一個會失敗的回歸測試**（`DEVELOPMENT.md` §5）；無法自動化的（例如只在某會議軟體發生）就加進實機驗收清單並在 PR 說明原因。
3. 由回報的人（通常是使用者）在實機確認後才關 Issue；只有 CI 綠燈不算修好（例：#6 等使用者確認 Whisper 速度）。

### 不穩定（flaky）測試

- 不重跑碰運氣、不加 retry 讓它變綠、不 `#[ignore]` / `it.skip` 隔離（repo 規則：找到根本原因再修）。
- 常見根因與處理：計時相依 → 用 vitest 假時鐘（`autoAnswer` 已這樣做）；網路 → 本機假伺服器；速度比較 → 比較相對值並留餘裕。
- 發現不穩定時開 `type: bug` Issue，記錄失敗的 CI run 連結。

## 8. 發佈的進入 / 結束標準（以 v0.3.0 為例）

**進入（開始發佈測試）**：

- 里程碑 v0.3.0 中所有 P0 Issue（#10、#11、#13、#14、#15、#16）已合併；P1 / P2 未完成的移到下一個里程碑並在 CHANGELOG 不列出。
- `main` 的 CI 全綠（frontend、rust-lint、rust-test、package 含冒煙測試），並取得該 commit 的 `installer` artifact。
- 測試計畫中所有自動化案例都已有對應測試。

**結束（可以發佈）**：

- 沒有未關閉的 S1 / S2。
- 使用者用**該 commit 的安裝檔**完成 [v0.3.0 實機驗收清單](TEST-PLAN-v0.3.0.md#使用者實機驗收清單v030)，所有項目通過或有已知限制說明。
- 簽核區塊（日期、Windows 版本、硬體、結果、問題 Issue）貼在**發佈 PR**的說明裡；發佈 PR 合併後才觸發 Release workflow（`DEVELOPMENT.md` §9）。
- CHANGELOG「未發佈」內容與實際通過驗收的功能一致。

## 9. 角色與責任（測試相關）

| 工作 | 負責 |
|---|---|
| 寫單元 / 整合測試、維持 CI 綠燈 | 開發者（AI 開發 thread） |
| 維護本策略與每版測試計畫、審查測試是否真的會在出錯時失敗 | QA 負責人 |
| 探索式測試、延遲與資源量測 | 開發者 / QA，結果附在 PR |
| 實機驗收與簽核、確認 bug 修好後關 Issue | 使用者（草） |

完整的角色分工與交接見[團隊流程文件（RACI）](../TEAM.md)。
