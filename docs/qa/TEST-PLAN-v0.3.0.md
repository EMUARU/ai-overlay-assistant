# 測試計畫：v0.3.0

> 角色：QA 負責人。依據 [測試策略](TEST-STRATEGY.md)、v0.3.0 PRD 的優先序與 GitHub 里程碑 v0.3.0 的 Issue。
> 每個 Issue 的驗收標準對應到測試案例；實作 PR 必須讓「自動」案例存在且通過，「人工」案例收進文末的使用者實機驗收清單。

## 0. 範圍與優先序

| 優先 | Issue | 功能 | 主要風險 |
|---|---|---|---|
| P0 | #10 / #11（PR 12） | Whisper GPU 加速、收合 / 關閉的區塊可叫回 | R3、R7 |
| P0 | #13 | 首次使用設定精靈 | R1、R6 |
| P0 | #14 | 自動回答分辨真正的問題 | R2 |
| P0 | #15 | 整場對話記憶 | R8 |
| P0 | #16 | 匯入履歷 / 職缺 PDF | R5、隱私 |
| P1 | #17 | 精簡模式 | R1 |
| P1 | #18 | 會後報告 | R5、R8 |
| P1 | #19 | 模擬面試 | R2、R8 |
| P1 | #20 | 即時翻譯 | R5、R8、R10 |
| P1 | #22 | 個人知識庫 | R8、隱私 |
| P1 | #27 | 測試覆蓋率報告與架構圖 | — |
| P2 | #21 | 關鍵字解釋 | R5 |
| P2 | #23 | 待辦事項擷取 | — |
| P2 | #24 | 多螢幕選擇 | R1 |
| P2 | #25 | 佈景主題 | 無障礙 |
| P2 | #26 | 語音指令 | R2 |
| P2 | #28 | Proxy 密碼改存認證管理員（威脅模型 T9） | R4 |

**層級代號**：U = 單元、I = 整合、E = 端到端冒煙、M = 人工（使用者實機）、X = 探索式。
**不在範圍**：macOS / Linux、自動更新（ADR 0008，repo 公開前不做）、規避監控軟體（ADR 0002）。

**共通案例**（每個會顯示模型輸出或匯入內容的功能都要有）：

- TC-COM-01 [U] 內容含 `<img src=x onerror=alert(1)>`、`<script>`、`[x](javascript:alert(1))` 時，DOM 中沒有可執行的元素或連結。
- TC-COM-02 [U] 新設定欄位：serde camelCase 往返、缺欄位用預設、`src/types.ts` 與表單同步（`settings.rs` 測試 + `app.test.ts` 設定往返）。
- TC-COM-03 [U] 新的 Claude 請求可被「停止」與新提問中斷，錯誤顯示中文訊息。

---

## P0

### #10 / #11 Whisper GPU 加速、區塊叫回（PR 12）

| ID | 驗收標準 → 案例 | 層級 | 位置 | 資料 |
|---|---|---|---|---|
| TC-10-01 | 無 GPU 的 CI 機器上以 `--features vulkan` 建置，辨識自動改用 CPU 且結果正確 | I | `overlay-core/tests/whisper_e2e.rs` | CI 測試音檔 |
| TC-10-02 | 安裝檔包含 `vulkan-1.dll`，安裝後冒煙測試通過 | E | `ci.yml` package、`smoke.rs` | — |
| TC-10-03 | 「用 GPU 加速 Whisper」設定預設開啟、可關閉並保存 | U | `settings.rs`、`tests/app.test.ts` | — |
| TC-10-04 | 音量條旁顯示「本機 · GPU / CPU」與提示 | U | `tests/app.test.ts` | 假 `stt-status` 事件 |
| TC-10-05 | 「對方」排隊時「我」等待，只保留最新 15 秒 | I | `whisper_e2e.rs` | — |
| TC-10-06 | 太慢提示附兩個按鈕，按下後切換並重新聆聽 | U | `tests/app.test.ts` | — |
| TC-11-01 | 關閉的區塊出現「＋ 區塊名稱」，按下叫回；收合後點標題列展開 | U | `tests/app.test.ts`、`tests/layout.test.ts` | — |
| TC-11-02 | 叫回後版面保存，重新開啟一致 | U | `tests/layout.test.ts` | localStorage |

**人工**：有獨立或內建顯示卡的電腦上顯示「本機 · GPU」且比 CPU 快；關閉 GPU 設定後顯示 CPU；三個區塊都能收合、關閉、叫回。

### #13 首次使用設定精靈

| ID | 驗收標準 → 案例 | 層級 | 位置 | 資料 |
|---|---|---|---|---|
| TC-13-01 | 沒有 Anthropic 金鑰（含環境變數）時第一次啟動自動開啟精靈；有金鑰時不開 | U | `tests/wizard.test.ts` | 假 `Backend` |
| TC-13-02 | 設定頁「重新執行設定精靈」可開啟 | U | `tests/wizard.test.ts` | — |
| TC-13-03 | 金鑰步驟：輸入後「測試」呼叫不花 token 的檢查，成功 / 401 / 網路錯誤顯示對應訊息 | U | `tests/wizard.test.ts` | 模擬 models 回應 |
| TC-13-04 | 語音辨識步驟：選 Deepgram 要求金鑰；選 Whisper 依 GPU 有無建議模型並可下載、顯示進度、可取消 | U | `tests/wizard.test.ts` | 假 `model-download` 事件 |
| TC-13-05 | 裝置步驟：列出播放裝置與麥克風、即時音量條、已拔除的已選裝置仍保留 | U | `tests/wizard.test.ts` | 假 `audio-level` 事件 |
| TC-13-06 | 試聽 10 秒：開始聆聽、顯示逐字稿、10 秒後自動停止；沒有任何文字時提示檢查裝置 | U | `tests/wizard.test.ts`（假時鐘） | 假 `transcript` 事件 |
| TC-13-07 | 隱身步驟：說明文字 + 「截圖測試」按鈕；結果顯示「截圖中看不到視窗」或失敗原因 | U + E | `tests/wizard.test.ts`；後端沿用 `smoke.rs` 的截圖比對邏輯 | — |
| TC-13-08 | 每一步都可略過；略過的步驟不寫入設定，完成的步驟寫入 | U | `tests/wizard.test.ts` | — |
| TC-13-09 | 完成後不再自動開啟；中途關閉，下次啟動仍開啟（仍無金鑰時） | U | `tests/wizard.test.ts` | — |
| TC-13-10 | 金鑰只透過 `secrets` 指令儲存，不出現在 `settings.json` | U | `settings.rs`、`tests/wizard.test.ts` | — |

**人工**：全新安裝（或刪除設定與認證管理員中的金鑰）後啟動，5 分鐘內走完精靈；試聽時播放 YouTube 看到「對方」逐字稿；截圖測試結果正確，並以 Win+Shift+S 自己確認。

### #14 自動回答更聰明

| ID | 驗收標準 → 案例 | 層級 | 位置 | 資料 |
|---|---|---|---|---|
| TC-14-01 | 標註例句集 ≥ 200 句（六類），整體 ≥ 95%、問別人 ≥ 90%，各類正確率寫進 CI 摘要（#66） | U | `tests/autoAnswer.test.ts` | `tests/data/autoAnswerCases.ts` |
| TC-14-02 | 寒暄 / 收音確認不觸發：「你好嗎」「聽得到嗎」「看得到我的畫面嗎」「我們開始吧」「Can you hear me?」 | U | 同上 | 同上 |
| TC-14-03 | 多句情境題：先描述 2–3 句、最後才問，問完停頓後觸發，送出的「偵測到的問題」包含整段描述 | U | `tests/autoAnswer.test.ts`、`tests/prompt.test.ts` | 假逐字稿 |
| TC-14-04 | 「我再補充一下」「還有一點」「and also…」出現時延後觸發，補充完才回答 | U | `tests/autoAnswer.test.ts`（假時鐘） | — |
| TC-14-05 | 回歸：現有規則（停頓、重新計時、自己開始回答就取消、冷卻 5 秒、手動不被打斷）仍通過 | U | `tests/autoAnswer.test.ts`、`tests/app.test.ts` | — |
| TC-14-06 | 例句集中的反例（陳述句、自言自語、反問句）列出誤判清單，方便調整 | U | 同 TC-14-01 | — |
| TC-69-01 | 二次判斷：預設不送；開啟後只有不確定的句子送出，內容沒有畫面與背景資料；1.2 秒逾時、失敗、拒絕都照規則；等待中情況改變就丟掉（#69） | U | `tests/secondOpinion.test.ts`、`tests/app.test.ts` | 假 Claude |

**人工**：播放一段 10 分鐘的模擬面試影片（含開場寒暄），記錄：真正問題數、觸發數、誤觸發數、漏觸發數。目標誤觸發 ≤ 1、漏觸發 ≤ 1。

### #15 整場對話記憶

| ID | 驗收標準 → 案例 | 層級 | 位置 | 資料 |
|---|---|---|---|---|
| TC-15-01 | 第 N 次回答的提示詞包含前 N−1 次的問題與回答摘要 | U | `tests/prompt.test.ts`（或新 `tests/memory.test.ts`） | — |
| TC-15-02 | 摘要長度有上限（字數 / token 估計），超過時保留最近的、丟最舊的 | U | 同上 | 30 組長問答 |
| TC-15-03 | 自動回答與手動提問都寫入、都讀取記憶 | U | `tests/app.test.ts` | — |
| TC-15-04 | 「清除」（按鈕與 `Ctrl+Shift+R`）重置記憶 | U | `tests/app.test.ts` | — |
| TC-15-05 | 被停止或錯誤的回答不寫入記憶；截圖不進記憶（只附當次，F6.3） | U | `tests/llm.test.ts`、`tests/memory.test.ts` | — |

**人工**：面試影片中對方追問「你剛剛說的那個專案…」，回答與先前內容一致；30 分鐘後看 Anthropic Console 的單次請求 token 數沒有無限成長。

### #16 匯入履歷 / 職缺 PDF

| ID | 驗收標準 → 案例 | 層級 | 位置 | 資料 |
|---|---|---|---|---|
| TC-16-01 | PDF（中文、英文、多頁、含表格）抽出文字，段落順序合理 | U | `overlay-core/tests/documents.rs` | `overlay-core/tests/fixtures/documents/`：Word 履歷、LibreOffice 與 Chromium（CID 字型、兩頁）產生的 PDF |
| TC-16-02 | TXT / MD 直接讀取，UTF-8、UTF-8 BOM、UTF-16、Big5 都正確 | U | `document.rs` 單元測試、`documents.rs` | `notes-big5.txt` |
| TC-16-03 | 掃描型 PDF（沒有文字層）顯示明確提示，不放入空白內容 | U | `documents.rs`、`tests/app.test.ts` | `scanned-sample.pdf` |
| TC-16-04 | 損毀檔、超過大小上限、不支援的副檔名顯示錯誤，不當機 | U | `document.rs` 單元測試 | 測試內產生 |
| TC-16-05 | 抽出的文字放進背景資料欄位，可編輯後儲存 | U | `tests/app.test.ts` | — |
| TC-16-06 | 處理過程沒有網路請求 | 程式審查 | `document.rs` 不依賴任何網路模組；前端只呼叫 `extract_document` | — |
| TC-16-07 | 匯入內容或檔名含 HTML / 腳本字串時只當文字顯示（TC-COM-01） | U | `tests/app.test.ts` | — |

**人工**：匯入自己的真實履歷 PDF（不提交到 repo），背景資料內容正確；面試回答引用了履歷中的經歷。

---

## P1

### #17 精簡模式

| ID | 案例 | 層級 | 位置 |
|---|---|---|---|
| TC-17-01 | 快捷鍵與標題列按鈕切換精簡 / 完整；快捷鍵可在設定修改且不與其他重複（F2.1） | U | `tests/app.test.ts`、`hotkeys.rs` |
| TC-17-02 | 精簡模式只顯示回答第一行粗體重點與狀態燈號；串流中第一行更新 | U | `tests/app.test.ts` |
| TC-17-03 | 視窗高度縮小、切回完整模式恢復原尺寸 | U（呼叫後端 resize 的參數） | `tests/app.test.ts` |
| TC-17-04 | 狀態保存，重啟後相同 | U | `tests/app.test.ts`、`settings.rs` |
| TC-17-05 | 精簡模式下防截圖仍有效（尺寸改變後重套） | E | `smoke.rs` 增加切換後檢查 |

**人工**：分享螢幕時切換精簡 / 完整，對方都看不到；精簡模式一眼讀得到答案。

### #18 會後報告

| ID | 案例 | 層級 | 位置 |
|---|---|---|---|
| TC-18-01 | 報告提示詞包含整場逐字稿（超過上限時摘要 / 截斷）並要求：問題清單、我的回答重點、每題建議、整體評分 | U | `tests/report.test.ts` |
| TC-18-02 | 沒有逐字稿時顯示「無法產生」且不呼叫 API | U | `tests/report.test.ts` |
| TC-18-03 | 報告可複製、匯出 Markdown | U | `tests/report.test.ts` |
| TC-18-04 | 報告渲染經過 DOMPurify（TC-COM-01） | U | `tests/report.test.ts` |
| TC-18-05 | 「報告」只在沒聆聽時出現；沒有「我」的逐字稿時不評分 | U | `tests/report.test.ts` |

**人工**：一場 15 分鐘模擬面試後產生報告，問題清單與實際相符、建議具體。

### #19 模擬面試

| ID | 案例 | 層級 | 位置 |
|---|---|---|---|
| TC-19-01 | 依情境（技術 / 行為 / 業務）與背景資料出題，一次一題 | U | `tests/mockInterview.test.ts` |
| TC-19-02 | 只用「我」的逐字稿判斷回答結束（停頓），之後送評分並出下一題 | U（假時鐘） | 同上 |
| TC-19-03 | 模擬面試時自動回答（F8）停用，避免 AI 替自己回答 | U | 同上 |
| TC-19-04 | 結束後產生會後報告（重用 #18） | U | 同上 |
| TC-19-05 | 隨時可結束；結束後回到一般模式 | U | 同上 |

**人工**：用麥克風完成 3 題練習，分數與建議合理，最後有報告。

### #20 即時翻譯

| ID | 案例 | 層級 | 位置 |
|---|---|---|---|
| TC-20-01 | 設定開啟翻譯與目標語言並保存 | U | `settings.rs`、`tests/app.test.ts` |
| TC-20-02 | 只對「對方」的定稿句子送翻譯，暫定文字不送（節流） | U | `tests/translate.test.ts` |
| TC-20-03 | 短時間多句合併或排隊，同時進行的請求數有上限 | U（假時鐘） | 同上 |
| TC-20-04 | 翻譯顯示在原文下方，不覆蓋原文；失敗時原文照常 | U | `tests/transcript.test.ts`、`tests/app.test.ts` |
| TC-20-05 | 翻譯結果以 `textContent` 或 DOMPurify 顯示（TC-COM-01） | U | `tests/translate.test.ts` |

**人工**：播放英文與日文影片，翻譯延遲可接受、不影響自動回答速度。

### #22 個人知識庫

| ID | 案例 | 層級 | 位置 |
|---|---|---|---|
| TC-22-01 | 加入 / 移除多個 TXT、MD、PDF；檔案清單保存（內容在本機） | U | `knowledge.rs`、`tests/knowledge.test.ts` |
| TC-22-02 | 切段與關鍵字比對：對問題挑出最相關的前 k 段，排序穩定 | U | `knowledge_search.rs`、`tests/knowledge_search.rs`（標註問題） |
| TC-22-03 | 放進提示詞的片段總長有上限 | U | `knowledge_search.rs` |
| TC-22-04 | 回答中標示引用的檔名 | U | `tests/prompt.test.ts`、`tests/app.test.ts` |
| TC-22-05 | 整個資料庫不會被送出，只有選中的片段（檢查請求內容） | U | `tests/knowledge.test.ts` |

**人工**：放入自己的專案筆記，被問到相關問題時回答引用正確檔案。

### #27 測試覆蓋率與架構圖

| ID | 案例 | 層級 | 位置 |
|---|---|---|---|
| TC-27-01 | CI `frontend` 產生 vitest 覆蓋率並寫進 job summary | E（CI） | `ci.yml` |
| TC-27-02 | CI 產生 Rust 覆蓋率（`overlay-core`）並寫進 job summary | E（CI） | `ci.yml` |
| TC-27-03 | README 架構圖與實際模組一致（審查） | 程式審查 | `README.md` |

---

## P2

| Issue | 案例 | 層級 | 位置 | 人工 |
|---|---|---|---|---|
| #21 關鍵字解釋 | TC-21-01 選取 / 點擊詞出現小視窗；TC-21-02 同一詞第二次不重送請求（快取）；TC-21-03 解釋經過消毒 | U | `tests/glossary.test.ts` | 點三個術語，解釋正確、小視窗不擋住回答 |
| #23 待辦事項 | TC-23-01 「待辦」模式提示詞要求負責人 / 事項 / 期限；TC-23-02 輸出可複製成 Markdown 清單 | U | `tests/prompt.test.ts`、`tests/app.test.ts` | 一段會議影片產生的待辦合理 |
| #24 多螢幕 | TC-24-01 設定可選「視窗所在螢幕」或指定螢幕，保存；TC-24-02 指定的螢幕已拔除時退回視窗所在螢幕並提示；TC-24-03 主畫面顯示目前螢幕 | U | `tests/app.test.ts`、`screen.rs` | 雙螢幕上分別指定，分析的畫面正確；兩個螢幕都看不到浮動視窗 |
| #25 佈景主題 | TC-25-01 深色 / 淺色 / 高對比立即生效並保存；TC-25-02 主要文字對比度 ≥ 4.5:1（以 CSS 變數計算） | U | `tests/theme.test.ts` | 在白色網頁上用淺色與高對比主題都看得清楚 |
| #26 語音指令 | TC-26-01 麥克風逐字稿出現喚醒詞觸發「建議回答」；TC-26-02 預設關閉；TC-26-03 喚醒詞不進提示詞；TC-26-04 對方說出喚醒詞不觸發 | U | `tests/autoAnswer.test.ts` 或 `tests/voiceCommand.test.ts` | 說出喚醒詞後數秒內出現回答 |
| #28 Proxy 密碼 | TC-28-01 存檔後 `settings.json` 不含 Proxy 密碼；TC-28-02 舊設定檔含密碼的網址載入時搬到認證管理員並移除；TC-28-03 CONNECT 通道仍帶正確帳密標頭 | U + I | `overlay-core/src/settings.rs`、`overlay-core/tests/deepgram_mock.rs` | 用含帳密的 Proxy 開始聆聽仍可連線 |

---

## 探索式測試章程（P0 / P1 合併前各一次，30–60 分鐘）

1. **第一次使用者**：全新安裝，只看精靈不看文件，記錄卡住的地方。
2. **真實面試**：開 Meet 分享螢幕 + 面試影片 + 自動回答 + 整場記憶 + 履歷 PDF，追問、打斷、靜默。
3. **惡劣環境**：斷網、拔耳機、切換預設裝置、CPU 滿載（同時跑編譯），看錯誤訊息與恢復。
4. **小螢幕**：1366×768、精簡模式、高 DPI 150%，所有按鈕可用、文字不被裁切。

發現的問題一律開 Issue，嚴重度依[測試策略 §7](TEST-STRATEGY.md#7-缺陷管理)。

---

## 使用者實機驗收清單（v0.3.0）

> 由 **草** 在自己的 Windows 電腦上，用發佈候選 commit 的 CI `installer` 安裝檔逐項勾選。
> 任何一項失敗就開錯誤回報 Issue 並把連結填在簽核區塊；S1 / S2 未修好不發佈。

### A. 回歸：既有核心（SPEC §6）

- [ ] A1 安裝並啟動，浮動視窗出現、系統匣有圖示、工作列與 Alt+Tab 看不到。
- [ ] A2 **防截圖**：隱身開啟時，下列每一項都看不到浮動視窗：
  - [ ] Teams 分享整個螢幕
  - [ ] Zoom 分享整個螢幕
  - [ ] Google Meet 分享整個螢幕
  - [ ] OBS 錄製螢幕
  - [ ] Win+Shift+S 截圖
  - [ ] 隱藏後再顯示（`Ctrl+\`）、切換精簡模式後再測一次
- [ ] A3 關閉隱身（👁）後 Win+Shift+S 截得到視窗；標題列、系統匣、設定頁的隱身狀態同步。
- [ ] A4 Deepgram：`Ctrl+Shift+L` 播放 YouTube 中文影片，「對方」逐字稿約 1 秒內出現。
- [ ] A5 開啟麥克風，說話出現「我」的逐字稿。
- [ ] A6 `Ctrl+Shift+Enter` 回答串流出現，內容參考逐字稿與螢幕。
- [ ] A7 自動回答：面試影片中對方問完約 1 秒後自動回答，第一行可直接說出口。
- [ ] A8 標題列 — / □ / ✕、`Ctrl+Shift+X` 穿透、`Ctrl+Alt+方向鍵` 移動、`Ctrl+\` 隱藏都正常。

### B. P0 新功能

- [ ] B1（#10）Whisper 顯示「本機 · GPU」或「本機 · CPU」，對方說完 3 秒內出現文字。
- [ ] B2（#11）三個區塊都能收合、關閉，並用「＋ 區塊名稱」叫回。
- [ ] B3（#13）全新安裝後精靈自動開啟，5 分鐘內完成；試聽有逐字稿；截圖測試結果正確。
- [ ] B4（#14）10 分鐘模擬面試影片：開場寒暄不觸發；誤觸發 ≤ 1、漏觸發 ≤ 1（記錄數字：問題 __ / 觸發 __ / 誤 __ / 漏 __）。
- [ ] B5（#15）對方追問時回答與先前一致；「清除」後不再引用。
- [ ] B6（#16）匯入自己的履歷 PDF 與職缺說明，背景資料正確；掃描型 PDF 有提示。

### C. P1 / P2 新功能（有合併的才測）

- [ ] C1（#17）精簡模式只顯示一行答案，切換狀態會記住。
- [ ] C2（#18）會後報告問題清單正確，可匯出 Markdown。
- [ ] C3（#19）模擬面試完成 3 題，有分數、建議與報告。
- [ ] C4（#20）英文 / 日文影片的翻譯顯示在原文下方。
- [ ] C5（#22）知識庫回答引用正確檔名。
- [ ] C6（#21 / #23 / #24 / #25 / #26）依上方 P2 表格「人工」欄。

### D. 非功能

- [ ] D1 延遲（記錄中位數）：Deepgram 逐字稿 __ 秒；Whisper 逐字稿 __ 秒；自動回答首字 __ 秒；手動回答首字 __ 秒。
- [ ] D2 連續聆聽 60 分鐘：記憶體開始 __ MB → 結束 __ MB；會議軟體不卡頓。
- [ ] D3 使用後 `%APPDATA%\dev.personal.ai-overlay-assistant\` 沒有日誌檔；`settings.json` 沒有金鑰（#28 合併後也沒有 Proxy 密碼）。

### 簽核

```
驗收版本 / commit：
CI run（installer）：
日期：
Windows 版本與組建（winver）：
硬體（CPU / GPU / RAM / 螢幕數）：
使用的 STT 引擎與 Whisper 模型：
結果：□ 全部通過  □ 通過，有已知限制（列出）  □ 不通過
失敗或限制的 Issue：#
簽核人：草
```

把填好的簽核區塊貼進 v0.3.0 發佈 PR 的說明，作為發佈的結束標準（[測試策略 §8](TEST-STRATEGY.md#8-發佈的進入--結束標準以-v030-為例)）。
