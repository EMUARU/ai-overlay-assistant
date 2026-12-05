# 看板：GitHub Projects 設定

看板用 GitHub Projects（新版 Projects）。它是 repo 擁有者帳號底下的物件，
AI 開發環境只能用 GitHub REST API，沒有建立 Projects 的權限（Projects 只能用 GraphQL 或網頁建立），
所以由草在網頁上建立一次，之後 Issue 和 PR 會自動加入。

## 1. 建立步驟（約 10 分鐘）

1. 打開 <https://github.com/EMUARU/ai-overlay-assistant> → 上方 **Projects** 分頁 → **Link a project** 旁的下拉 → **New project**
   （或從頭像 → Your projects → **New project**）。
2. 範本選 **Board**，名稱填 `AI Overlay 開發看板`，按 **Create project**。
3. **Status 欄位**：在看板上把預設的 `Todo / In Progress / Done` 改成下面 6 欄（欄位標題旁的 `⋯` → Rename；最右邊 `+` 新增）：
   `產品待辦`、`Sprint 待辦`、`進行中`、`審查中`、`待驗收`、`完成`。
4. **WIP 上限**：每欄標題的 `⋯` → **Set limit**：進行中 `1`、審查中 `2`、待驗收 `3`。
5. **新增欄位**（右上 `⋯` → Settings → Custom fields → **+ New field**）：
   - `Sprint`：類型 **Iteration**，長度 **1 week**，開始日 **2026-12-07（週一）**。
   - `Points`：類型 **Number**（填 Issue 的 `points: N` 標籤數字，Insights 才能加總）。
6. **自動化**（Settings → **Workflows**）：
   - **Auto-add to project**：開啟，篩選 `repo:EMUARU/ai-overlay-assistant is:issue,pr is:open`。
   - **Item added to project** → Status 設為 `產品待辦`。
   - **Item closed** 與 **Pull request merged** → Status 設為 `完成`。
   - **Item reopened** → Status 設為 `Sprint 待辦`。
7. **把現有的 Issue 加進來**：看板最下方 **+ Add item** → 輸入 `#` 選 repo，或在 repo 的 Issues 清單全選後
   右側 **Projects** 選這個看板。v0.3.0 里程碑內未關閉的 Issue 都加入即可。
8. **Sprint 1 的項目**：依 [Sprint 1 規劃](../sprints/sprint-01-plan.md)，把承諾項目的 `Sprint` 設為 Sprint 1、Status 設為 `Sprint 待辦`，
   並把 `Points` 填上標籤的數字。
9. **燃盡 / 燃起圖**：上方 **Insights** → New chart → 版面選 **Burn up**，X 軸 `Sprint`，篩選 `sprint:@current`，
   加總欄位選 `Points`。Sprint 檢視時截圖放進回顧紀錄。
10. （選用）Settings → **Visibility** 保持 Private；repo 公開時再一起改成 Public，面試時可以直接開連結展示。

## 2. 建議的檢視（Views）

| 檢視 | 版面 | 篩選 / 分組 | 用途 |
|---|---|---|---|
| Sprint 看板 | Board | `sprint:@current`，依 Status 分欄 | 每日站會、展示目前進度 |
| 產品待辦 | Table | `-status:完成`，依 Priority 排序，顯示 Points、Milestone | Sprint 規劃時挑項目 |
| 路線圖 | Roadmap | 依 `Sprint` 欄位 | 展示版本預估 |

## 3. 建好之後

在專案對話告訴協調者看板網址；之後由 Scrum Master（協調者）在規劃與回顧時更新看板，
看板網址也補進本文件與 [README](../../README.md)。
