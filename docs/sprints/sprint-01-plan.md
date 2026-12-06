# Sprint 1 規劃（2026-12-07 ~ 2026-12-13）

> 狀態：**重新規劃，待草確認（2026-12-06）**；原規劃草已於 2026-12-06 確認（見 §3 起）
> 主持：協調者（Scrum Master）· 核准：草

## 0. 重新規劃（2026-12-06 晚）

**為什麼重排**：Sprint 開始前，#33（PR 60）和 #13（PR 63）就提前完成並經草實機驗收合併；同一天 Natively 對照（[COMPETITOR-NATIVELY.md](../product/COMPETITOR-NATIVELY.md)，PR 64）的第一批草也核准了。草要求「之前 0.3.0 的也要做」，所以把 v0.3.0 剩下的待辦和第一批合成一份排序，排到 Sprint 4。產品重新定位還在討論，有結論後 Sprint 2 起的順序可能再調。

### 0.1 新估點（開發者、審查者各自估，AGILE §4）

| Issue | 開發者 | 審查者 | 採用 | 說明 |
|---|---|---|---|---|
| [#65](https://github.com/EMUARU/ai-overlay-assistant/issues/65) 回答長度、縮短 / 展開 | 3 | 5 | 5 | 相鄰級距取較保守的；兩個新快捷鍵與 SPEC 三處更新比預想多 |
| [#66](https://github.com/EMUARU/ai-overlay-assistant/issues/66) 自動回答 v2 | 8 | 13 | 8 | 差兩級：審查者把 Haiku 二次判斷 + ADR 算進去。照審查者建議拆出 [#69](https://github.com/EMUARU/ai-overlay-assistant/issues/69)（3 點） |
| [#67](https://github.com/EMUARU/ai-overlay-assistant/issues/67) 預熱、快取、用量 | 5 | 5 | 5 | 依賴 #36 的量測 |
| [#68](https://github.com/EMUARU/ai-overlay-assistant/issues/68) 隱形補洞 | 8 | 13 | 8 | 差兩級：外露驗證與自繪元件的不確定性高。照審查者建議拆出 [#70](https://github.com/EMUARU/ai-overlay-assistant/issues/70)（系統匣、投影鏡像、相容表，5 點） |
| [#16](https://github.com/EMUARU/ai-overlay-assistant/issues/16) 匯入履歷（加 DOCX / TXT / MD） | 5 | 5 | 5 | DOCX 是 zip + XML，增加不到一點 |
| #15、#36 | — | — | 5、8 | 兩人都同意維持原點數 |

### 0.2 Sprint 1 新承諾

Sprint 目標不變：**面試當下用得安心**，加上「回答長短可以選」。

| # | Issue | 點數 | 狀態 |
|---|---|---|---|
| — | #31、#42、#44（開始前完成） | 9 | ✅ |
| — | [#33](https://github.com/EMUARU/ai-overlay-assistant/issues/33) 主畫面（PR 60） | 8 | ✅ 2026-12-06 |
| — | [#13](https://github.com/EMUARU/ai-overlay-assistant/issues/13) 設定精靈（PR 63） | 8 | ✅ 2026-12-06 |
| 1 | [#45](https://github.com/EMUARU/ai-overlay-assistant/issues/45) PR 範本與審查清單 | 1 | |
| 2 | [#15](https://github.com/EMUARU/ai-overlay-assistant/issues/15) 整場對話記憶 | 5 | |
| 3 | [#36](https://github.com/EMUARU/ai-overlay-assistant/issues/36) 端到端延遲量測 | 8 | 原為彈性項目，升為承諾（第一批 P0；Sprint 2 的 #67 要用它量前後差異，所以排在前面） |
| 4 | [#65](https://github.com/EMUARU/ai-overlay-assistant/issues/65) 回答長度、縮短 / 展開 | 5 | 新增（第一批）；PR 寫 `Closes #23` |
| 5 | [#16](https://github.com/EMUARU/ai-overlay-assistant/issues/16) 匯入履歷 / 職缺（PDF、DOCX、TXT、MD） | 5 | |
| | **合計** | **49**（已完成 25，剩 24） | |

承諾高於速度基準（39），因為 25 點在開始前就完成了；剩下的 24 點和 Sprint 0 一週的量相當。#36 排在 #65、#16 前面：Sprint 2 的 #67 依賴它，#65、#16 延到下一輪則不影響別的項目。實際瓶頸是草的實機驗收，該週時間不夠就把最後一項移到下一輪（AGILE 規則）。

### 0.3 之後的排序（暫定，每個 Sprint 開始時再確認）

| Sprint | 期間 | 目標 | 項目 | 點數 |
|---|---|---|---|---|
| 2 | 12-14 ~ 12-20 | **回答更快、該答才答、真的看不到** | #67 預熱 / 快取 / 用量 5（必須在 #36 之後）、#66 自動回答 v2 8、#69 Haiku 二次判斷 3、#68 隱形補洞 8、#70 系統匣 / 投影 / 相容表 5、#17 精簡模式 5 | 34 |
| 3 | 12-21 ~ 12-27 | **會後與資料來源** | #18 會後報告 5、#19 模擬面試 8、#20 即時翻譯 5、#51 / #52 / #53 知識庫 12、#28 Proxy 密碼 2 | 32 |
| 4 | 12-28 ~ 01-03 | **加分項與技術深度** | #24 多螢幕 2、#25 主題 3、#21 關鍵字解釋 3、#26 語音指令 5、#37 Whisper 基準 5、#38 property / fuzz 5、#39 日誌 5、#40 覆蓋率門檻 1 | 29 |

- 排序原則：第一批 P0 優先於 v0.3.0 的 P1，v0.3.0 的 P1 優先於 P2 與技術深度項目（PRD §優先序）。
- [#28](https://github.com/EMUARU/ai-overlay-assistant/issues/28) Proxy 密碼明文是威脅模型找到的安全問題：Sprint 2 有空檔時先補它，再做 #17。
- [#23](https://github.com/EMUARU/ai-overlay-assistant/issues/23) 會議待辦：#65 讓「摘要」最後列出待辦，取代獨立功能；#65 合併後建議關閉 #23。
- [#57](https://github.com/EMUARU/ai-overlay-assistant/issues/57) 第三方授權聲明：第一次正式發佈前做，不排進 Sprint。
- 第二批（P1：會議歷史、圖解、截圖強化、詞彙表等，COMPETITOR-NATIVELY §4.2）還沒開 Issue，等重新定位有結論再排。
- v0.3.0 的功能預計 Sprint 4 結束時完成（剩 24 + 34 + 32 + 29 = 119 點，以每週約 30–40 點估）；正式發佈仍等草驗收整個產品。

---

以下是原規劃（2026-12-06 草確認），保留作紀錄。

## 1. Sprint 目標

**面試當下用得安心**：一眼看懂程式狀態、收音可以調、追問時 AI 記得前面的回答、履歷一鍵匯入，新使用者 5 分鐘內設定完成。

## 2. 容量與速度

| 項目 | 數值 | 來源 |
|---|---|---|
| 速度基準 | 39 點（Sprint 0，兩天，回溯估點） | [Sprint 0 回顧](sprint-00-retro.md) |
| 本 Sprint 可用容量 | 約 36 點 | 瓶頸不是開發速度，而是草的實機驗收與審查輪數：Sprint 0 的 PR 平均審查 2 輪以上，開發環境一次只能推一個分支 |
| 承諾點數 | **36 點** | 下表合計 |

只有一個 Sprint 的數據，所以容量刻意保守；Sprint 3 起改用最近 3 個 Sprint 的平均。

## 3. Sprint 待辦

依建議的完成順序排列（同一個開發環境一次一個 PR）。

| # | Issue | 點數 | 優先序 | 為什麼放進這個 Sprint | DoR |
|---|---|---|---|---|---|
| 1 | [#31](https://github.com/EMUARU/ai-overlay-assistant/issues/31) 麥克風增益與靈敏度 | 3 | high | 草實機回報收音太小；PR 43 已在審查中 | ✅ |
| 2 | [#45](https://github.com/EMUARU/ai-overlay-assistant/issues/45) PR 範本與審查清單 | 1 | medium | Sprint 0 回顧改進行動 A1、A3 | ✅ |
| 3 | [#42](https://github.com/EMUARU/ai-overlay-assistant/issues/42) 狀態列：引擎、模型、GPU 一眼看懂 | 3 | high | 草實機回報「看不出程式現狀」 | 缺 UX 狀態文案（併入 #33 的 UX §8） |
| 4 | [#15](https://github.com/EMUARU/ai-overlay-assistant/issues/15) 整場對話記憶 | 5 | high（PRD P0） | PRD 指標 M6（追問一致性）的前提 | ✅ |
| 5 | [#16](https://github.com/EMUARU/ai-overlay-assistant/issues/16) 匯入履歷 / 職缺 PDF | 5 | high（PRD P0） | 面試準備的第一步，回答品質直接受影響 | ✅ |
| 6 | [#33](https://github.com/EMUARU/ai-overlay-assistant/issues/33) 統一視窗與區塊控制（實作） | 8 | medium | UX 設計已核准（PR 34），#42 的狀態列要放在同一套控制裡 | 缺測試案例（QA 補） |
| 7 | [#13](https://github.com/EMUARU/ai-overlay-assistant/issues/13) 首次使用設定精靈 | 8 | high（PRD P0） | PRD 指標 M4（5 分鐘上手）；放最後是因為精靈要用到 #31、#42 的音量與狀態元件 | ✅ |
| 8 | [#44](https://github.com/EMUARU/ai-overlay-assistant/issues/44) Scrum 節奏、估點、看板與回顧 | 3 | medium | 本規劃本身；看板由草建立後完成 | ✅ |
| | **合計** | **36** | | | |

**彈性項目**（承諾之外，有空才做）：[#36](https://github.com/EMUARU/ai-overlay-assistant/issues/36) 端到端延遲量測（8 點），作品集的技術亮點，但不影響 Sprint 目標。

## 4. 風險與依賴

| 風險 | 影響 | 對策 |
|---|---|---|
| 草的實機驗收時間有限 | 「待驗收」欄塞住，Sprint 結束時點數算不進去 | 待驗收 WIP 上限 3；每個 PR 附「要在實機看的 3 件事」，一次驗收多個 |
| #33 與 #42 都改標題列與控制列 | 兩個 PR 互相衝突 | 先做 #42（小），#33 再整合；兩者由同一個開發環境依序完成 |
| #15 的摘要讓每次呼叫的 token 變多 | 延遲與費用上升（PRD M7） | 摘要字數上限有測試；草驗收時看 Anthropic Console 用量 |
| 開發環境一次一個分支 | 審查等待時開發閒置 | 審查等待期間，開發者先做下一個 Issue 的測試案例與設計（不推送） |

## 5. 上個 Sprint 的改進行動

| 行動 | 負責 | 這個 Sprint 怎麼做到 |
|---|---|---|
| A1 CSS 蓋過 hidden 的檢查 | 開發 + 審查 | #45；#42、#33、#13 都是 UI PR，審查時逐一檢查 |
| A2 一個 PR 一個 Issue、文件 PR 也要審查 | 開發 + 協調者 | 上表每列一個 PR |
| A3 數字附出處 | 開發 + 審查 | #45；#36 若有做，實測數字附 CI 或匯出的 JSON |
