# 交接：專案暫停（2026-12-08）

草在 2026-12-08 決定階段性暫停。本文件記錄暫停當下每件工作的狀態、還剩什麼、怎麼接回來。
接手前先讀 `CLAUDE.md`、`docs/DEVELOPMENT.md`、`docs/sprints/sprint-01-plan.md`。

## 1. Sprint 1 狀態

| Issue | 內容 | 狀態 |
|---|---|---|
| #45 | PR 範本、審查清單 | ✅ PR 72 已合併 |
| #15 | 整場對話記憶 | ✅ PR 73 已合併（草實機 OK） |
| #36 | 端到端延遲量測與診斷 | ✅ PR 74 已合併（草實機 OK，實測見下方） |
| #65（含 #23） | 回答長度、改短／展開、摘要附待辦 | 🟡 **PR 81，草稿，不可合併**（見第 2 節） |
| #16 | 匯入履歷／職缺（PDF、Word、TXT、MD） | 🟡 本機完成、沒開 PR；程式在 `docs/handoff/16-resume-import.patch`（第 3 節） |
| #80 | 本機 Whisper 延遲扣掉 0.7 秒停頓偵測 | 🟡 已開 Issue；修正寫好放在 `docs/handoff/80-whisper-speech-end.patch` |

PR 74 的實機數字（RTX 4060 Laptop、Whisper large-v3-turbo、Sonnet 5.5 effort medium、自動回答 2 次）：
對方說完 → 第一個字出現在畫面約 3.2–3.5 秒（語音轉文字約 0.4 秒，未含 #80 的 0.7 秒；等停頓 1.2 秒；第一個字約 1.8 秒）。
目標是 p50 < 2.5 秒，下一步是 #67（暖機、提示詞快取）。

## 2. PR 81（#65）還剩什麼

分支 `claude/project-thread-c30shw`。審查已通過的內容：每個模式各自的回答長度（「短」= 提詞卡，技術面試不套用）、長度規則只隨「回答」送出、改短／展開針對畫面上那則回答、重寫取代記憶中的原回答、摘要附 `- [ ]` 待辦清單、錄快捷鍵時暫停全域快捷鍵。

合併前必須處理：

1. **快捷鍵預設要在所有鍵盤上都能用**（草 2026-12-08：「你必須考慮滿版鍵盤以及其他種類的通用性」）。
   目前改短／展開是 `Ctrl+Shift+Alt+-` / `=`，在 JIS 鍵盤上 `Equal` 是「^」鍵，其他配置也不一致；上一則／下一則回答的 `,` / `.` 也一樣有問題。
   方向：預設只用各配置標示一致的鍵（字母、數字、F 鍵、Enter、Backspace、方向鍵），不用標點鍵；另外接受數字鍵盤的對應鍵（`NumpadSubtract` / `NumpadAdd`），沒有數字鍵盤的筆電與 TKL 也能用。
   新的字母要先對照 VS Code、JetBrains、Teams 的預設鍵（現有衝突清單在 `src/hotkeys.ts` 的 `KNOWN_CONFLICTS`），再更新 `settings.rs` 預設值與遷移、`hotkeys.ts`、SPEC F2。
2. **快捷鍵登錄的競態（🟡）**：審查建議的 `hotkey_lock` 會和外掛的 `run_main_thread!` 互鎖（整個視窗凍結），暫停前已移除。
   正確做法：`register_hotkeys` 只在主執行緒執行；開始／停止聆聽等背景執行緒用 `app.run_on_main_thread(...)` 派過去，警告在閉包裡發出。
   實機驗證：按 ▶ 後立刻點快捷鍵欄位，重複幾次，視窗不能卡住、欄位要收得到按鍵。
3. 草在實機說「`Ctrl+Shift+Alt+-` 感覺沒用」：已加「還沒有回答可以改短」提示，且可能就是鍵盤配置問題（第 1 點）。改完後請草再測一次。
4. 再請審查 thread 看過、CI 綠燈、草實機 OK 才合併。

## 3. #16 匯入履歷：怎麼接回來

`docs/handoff/16-resume-import.patch` 是完整的 commit（程式、測試、範例檔、ADR 0012、SPEC F7.1a、CHANGELOG、威脅模型與測試計畫更新）。
範例檔全是虛構資料。

```
git checkout -b <新分支> origin/main
git am docs/handoff/16-resume-import.patch   # 若和 #65 的 CHANGELOG / SPEC 衝突，手動合併
cd src-tauri && cargo test -p overlay-core   # documents.rs 5 個實際檔案測試
```

之後照流程開 PR（`Closes #16`），送審、CI、請草用自己的履歷 PDF 實機匯入一次（不要提交真實履歷）。

## 4. #80：怎麼接回來

`docs/handoff/80-whisper-speech-end.patch` 是工作目錄的 diff（`git apply`）：`vad::Segmenter::push_timed` / `flush_timed` 回報片段開始與最後一個語音框的位置，Whisper 用語音結束位置算延遲。
審查的 ⚪：不要讓 `start` 往前偏，改成 `duration` = 語音長度、即時倍率另外傳解碼長度。完成後刪掉 SPEC F9.18 的「已知限制」。

## 5. 之後的順序（已核准的計畫，見 sprint-01-plan.md §0）

- Sprint 2：#67（暖機、快取、用量；必須在 #36 之後）、#66 自動回答 v2、#69 Haiku、#68 隱身缺口、#70 系統匣／鏡像／相容、#17 精簡模式（有空先做 #28）。
- Sprint 3：#18、#19、#20、#51–#53、#28。
- Sprint 4：#24、#25、#21、#26、#37–#40。
- 產品重新定位在另一個 thread 進行，優先順序可能會變，接回時先問草。

## 6. 規則提醒

- 合併條件：CI 綠燈 + 審查 thread 核准 + 草實機 OK。
- 不做規避監考／防作弊／監控軟體的功能（不偽裝程序、不做隱形打字）。
- API 金鑰只經過 `secrets.rs`；repo 是公開的，不提交任何秘密或個人資料。
- 不抄 Natively 的程式碼、提示詞或測試資料（授權）。
- 只推 `claude/project-thread-c30shw`；合併後 GitHub 會刪掉分支，直接重新推。
