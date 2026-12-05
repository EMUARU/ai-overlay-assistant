# ADR 0011：線上語音模型的選項（Deepgram 模型選單，暫不加第二家）

- 狀態：已採用
- 日期：2026-12-05
- 相關：#32、ADR 0003

## 背景

使用者回饋：「線上語音模型應該也要有選項才對」。目前設定頁的 Deepgram 模型是一個自由輸入框，
預設 `nova-3`，打錯或選到不支援中文的模型時，要到開始聆聽才會從 Deepgram 收到錯誤。

## 考慮過的選項

### A. Deepgram 內的模型選單

依 Deepgram 文件（Models overview，2026-12）整理即時串流可用、和本程式語言設定相關的模型：

| 模型 | 中文 | 多語混合（`multi`） | 備註 |
|---|---|---|---|
| nova-3 | zh-TW、zh-CN（zh-TW 為單語模型） | ✓ | 目前最準，預設 |
| nova-2 | zh-TW、zh-CN | ✗（只有西英混合） | 舊版，給 nova-3 表現不好的情況比較用 |
| nova-3-medical | ✗ | ✓（英、西、法、德等，不含中文） | 醫療用語 |
| Flux | ✗ | ✗ | 走 v2 端點（`/v2/listen`）、只支援英文，本程式不採用 |

價格（Deepgram 官網，隨用隨付，2026-12）：nova-3 單語 $0.0048／分（約 $0.29／小時，促銷價），
多語 $0.0058／分；新帳號送 $200 額度。

### B. 加入第二家雲端串流語音辨識

| 服務 | 即時串流價格（約，每小時） | 中文／繁體 | 評估 |
|---|---|---|---|
| Soniox | $0.12 | 支援中文、同句中英混合；官網未說明繁體輸出 | 最便宜、中英混合強，值得之後實測 |
| AssemblyAI（STT-3.7 Realtime） | $0.30 | 價格頁未列串流語言 | 待確認中文 |
| Azure Speech | 官網需用計算機查；每月 5 小時免費 | 有 zh-TW 地區模型 | 需 Azure 訂閱與區域金鑰，設定門檻高 |
| OpenAI gpt-realtime-whisper | $1.02 | 文件未列語言 | 最貴 |
| Google、Speechmatics | — | 有中文 | 沒有比上面更明顯的好處 |

每加一家就要：新的串流客戶端（各家協定不同）、新的金鑰（`secrets.rs`、Windows 認證管理員）、
設定頁一組欄位、錯誤處理與重連、測試，以及使用者再去註冊一個帳號。

## 決定

1. **現在做 A**：設定頁改成下拉選單（nova-3／nova-2／nova-3-medical／自訂…），選「自訂」才出現文字欄，
   保留輸入新模型名稱的彈性。模型與語言的相容表放在 `overlay-core::settings::DEEPGRAM_MODELS`
   （前端 `src/deepgram.ts` 為鏡像），儲存時驗證「已知模型 + 不支援的語言」並擋下，表單上即時顯示提示；
   自訂名稱不檢查。
   舊設定檔若存了現在會被擋的組合，讀檔時自動把模型改回 nova-3，其他設定全部保留（不會被當成壞檔）。
2. **B 暫不做**：Deepgram 已涵蓋 zh-TW 單語與中英混合，價格在可接受範圍，還有本機 Whisper 作為不用錢的選項。
   第二家的成本（新協定、新金鑰、新帳號）大於目前的好處。若使用者實測 Deepgram 中文準確度不夠，
   優先評估 Soniox（最便宜、中英混合），屆時另開 issue 與 ADR。

## 影響

- 好處：選錯模型在設定頁就看得到，不用等到聆聽失敗；新模型仍可用「自訂」填入。
- 代價：相容表要跟著 Deepgram 文件更新（Rust 與 TS 兩處）。
- 價格與語言支援會變動，本 ADR 的數字只代表 2026-12 的查詢結果。

## 參考

- Deepgram Models overview：https://developers.deepgram.com/docs/models-overview
- Deepgram Pricing：https://deepgram.com/pricing
- Soniox Pricing：https://soniox.com/pricing ；中文頁：https://soniox.com/speech-to-text/chinese
- AssemblyAI Pricing：https://www.assemblyai.com/pricing.md
- OpenAI gpt-realtime-whisper：https://developers.openai.com/api/docs/models/gpt-realtime-whisper
- Azure Speech 定價：https://azure.microsoft.com/en-us/pricing/details/speech/
