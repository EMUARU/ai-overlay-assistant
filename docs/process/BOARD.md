# 看板：GitHub Projects 設定

看板用 GitHub Projects（新版 Projects）。它是 repo 擁有者帳號底下的物件，
AI 開發環境只能用 GitHub REST API，沒有建立 Projects 的權限（Projects 只能用 GraphQL 或網頁建立），
所以由草在網頁上建立一次，之後 Issue 和 PR 會自動加入。

## 1. 建立步驟（約 10 分鐘）

> 看板已於 2026-12-06 建立：<https://github.com/users/EMUARU/projects/2>。以下步驟已依實際操作的 GitHub 介面驗證並修正，
> 之後重建或開新看板時照做。GitHub 改版後若有不符，請以實際畫面為準並回報修正。

1. 打開 <https://github.com/EMUARU/ai-overlay-assistant> → 上方 **Projects** 分頁 → **Link a project** 旁的下拉 → **New project**
   （或從頭像 → Your projects → **New project**）。
2. 範本選 **Board**，名稱填 `AI Overlay 開發看板`，按 **Create project**。
3. **Status 選項**：Status 是單選欄位，看板的欄就是它的選項。右上 `⋯` → **Settings** → 左側 **Fields** 下的 **Status**：
   - 既有選項用 `⋯` → **Edit** 改名，**+ Add option** 新增，拖曳調整順序，最後是這 6 個：
     `產品待辦`、`Sprint 待辦`、`進行中`、`審查中`、`待驗收`、`完成`。
   - Status 欄位**沒有預設值**可設：新 Issue 進哪一欄由第 6 步的 Workflow「Item added to project → `產品待辦`」決定，
     所以**要先開好這個 Workflow 再開 Auto-add**，否則自動加入的 Issue 會落在別的欄（第一次建立時就全部落在 `Sprint 待辦`）。
4. **WIP 上限**：回到看板，每欄標題的 `⋯` → **Set limit**：進行中 `1`、審查中 `2`、待驗收 `3`。
5. **新增欄位**：Settings 左側 **Fields** 旁的 **+** → 對話框中選 **Create a project field**
   （不要按 *Manage Issue Fields*，那是帳號層級的 Issue 欄位，不是這個看板的）：
   - `Sprint`：類型 **Iteration**，長度 **1 week**，開始日 **2026-12-07（週一）**。
   - `Points`：類型 **Number**（填 Issue 的 `points: N` 標籤數字，Insights 才能加總）。
6. **自動化**（Settings → **Workflows**）：
   - **Item added to project** → Status 設為 `產品待辦`（**最先開**）。
   - **Auto-add to project**：左邊下拉選 repo `ai-overlay-assistant`，篩選只寫 `is:issue,pr is:open`（篩選框不接受 `repo:`），儲存並開啟。
     **儲存時 GitHub 會把目前符合條件的 Issue 和 PR 一次加進來**，Status 由下面的「Item added to project」設成 `產品待辦`（先開這個 Workflow）。
   - **Item closed** 與 **Pull request merged** → Status 設為 `完成`。
   - **Item reopened** → Status 設為 `Sprint 待辦`。
7. **檢查現有的 Issue**：第 6 步的 Auto-add 多半已經把未關閉的 Issue 加進來了。少的才用看板最下方 **+ Add item** → 輸入 `#` 選 repo 補上；
   若有 Issue 落在錯的欄，在表格檢視全選後把 Status 改成 `產品待辦`。
8. **Sprint 1 的項目**：依 [Sprint 1 規劃](../sprints/sprint-01-plan.md)，把承諾項目的 `Sprint` 設為 Sprint 1、Status 設為 `Sprint 待辦`，
   並把 `Points` 填上標籤的數字（標籤是正本，見 [估點](AGILE.md#4-估點)）。
9. **燃盡 / 燃起圖**：上方 **Insights** → New chart → 版面選 **Burn up**，X 軸選 **Time**（選 `Sprint` 畫不出燃起圖），篩選 `sprint:@current`，
   加總欄位選 `Points`。Sprint 檢視時截圖放進回顧紀錄。
10. （選用）Settings → **Visibility** 保持 Private；repo 公開時再一起改成 Public，面試時可以直接開連結展示。

## 2. 建議的檢視（Views）

| 檢視 | 版面 | 篩選 / 分組 | 用途 |
|---|---|---|---|
| Sprint 看板 | Board | `sprint:@current`，依 Status 分欄 | 每日站會、展示目前進度 |
| 產品待辦 | Table | `-status:完成`，依 Priority 排序，顯示 Points、Milestone | Sprint 規劃時挑項目 |
| 路線圖 | Roadmap | 依 `Sprint` 欄位 | 展示版本預估 |

## 3. 建好之後

看板網址：<https://github.com/users/EMUARU/projects/2>（也列在 [README](../../README.md)）。
之後由 Scrum Master（協調者）在規劃與回顧時更新看板。
