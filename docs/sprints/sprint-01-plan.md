# Sprint 1 規劃（2026-12-07 ~ 2026-12-13）

> 狀態：**草已確認（2026-12-06）**
> 主持：協調者（Scrum Master）· 核准：草

> **開工前更新（2026-12-06）**：#31、#42、#44（共 9 點）在 Sprint 1 開始前就提前完成並關閉；依草的決定仍算在 Sprint 1
> （看板上 Sprint 設為 Sprint 1、Status 為完成），承諾維持 **36 點**，其中 9 點已完成，剩餘 27 點（#13、#15、#16、#33、#45）。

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
