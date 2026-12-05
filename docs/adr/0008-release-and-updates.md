# ADR 0008：推版本標籤自動發佈 GitHub Release；自動更新等 repo 公開後再做

- 狀態：已採用
- 日期：2026-12-06

## 背景

之前的安裝檔只是 CI 的 artifact：要到 Actions 頁面找、90 天後過期、沒有版本號，
也無法知道某個安裝檔對應哪些變更。

## 考慮過的選項

1. **手動發佈**：自己建置、上傳。容易漏步驟，結果無法重現。
2. **推標籤（或在 Actions 按 Run workflow）自動發佈**：`vX.Y.Z` 標籤或手動觸發 `release.yml`，檢查版本一致、測試、建置、冒煙測試，
   建立 GitHub Release（安裝檔、SHA-256、CHANGELOG 該段）。
3. **再加上程式內自動更新**（`tauri-plugin-updater`）：程式啟動時讀 `latest.json`，下載並驗證簽章後更新。

## 決定

先做選項 2。選項 3 需要程式能匿名下載 Release 檔案，但這個 repo 是私人的，
私人 repo 的 Release 檔案要登入才能下載；把存取權杖放進程式裡並不安全。
等 repo 公開（或改用公開的發佈位置）時，再以新的 ADR 加上自動更新。

## 後果

- 每個版本都有固定的下載位置、版本號、變更說明與雜湊值，不會過期。
- `scripts/release.ts` 確保 `package.json`、`Cargo.toml`、`tauri.conf.json` 版本一致（CI 每次都檢查），
  且 CHANGELOG 有該版本的內容。
- 發佈的 commit 必須在 `main` 上，避免從未審查的分支發佈；同一版本不能發佈兩次。
- 使用者目前要手動下載新版安裝；安裝檔沒有程式碼簽章，Windows 會顯示 SmartScreen 警告。
