# 貢獻指南

感謝你對這個專案有興趣！

## 目前的狀態

這是一個個人作品集專案。**目前不接受未經事先討論的外部 Pull Request**，未事先開 Issue 討論的 PR 可能會直接關閉。

歡迎的方式：

- **回報 bug**：開 Issue，選「Bug 回報」範本，附上 Windows 版本、重現步驟與預期結果。
- **功能建議**：開 Issue 說明使用情境；討論並確認方向後，才考慮接受 PR。
- **安全漏洞**：不要開公開 Issue，請依 [SECURITY.md](SECURITY.md) 私密回報。

## 授權

本專案採用 [PolyForm Noncommercial License 1.0.0](LICENSE)（source-available，不是 OSI 認可的開源授權）。

- 送出 PR 即表示你同意你的貢獻以相同授權釋出，並同意作者日後可以用其他條款（包含商用授權）重新授權整個專案，包括你的貢獻。
- 不同意這點的話，請不要送出 PR，改用 Issue 描述你的想法。

## 如果你的 PR 已經事先討論過

請照 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) 的流程：

1. PR 關聯到已討論的 Issue，填寫 PR 範本。
2. 在 `CHANGELOG.md` 的「未發佈」段落寫下使用者看得到的變更。
3. 通過所有檢查（指令見 [CLAUDE.md](CLAUDE.md) 的 Checks 段落）：
   ```
   npm ci && npm run typecheck && npm test && npm run build
   cd src-tauri && cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
   ```
4. 介面文字與使用者文件用繁體中文；程式碼與註解用英文。

## 行為準則

參與本專案請遵守 [行為準則](CODE_OF_CONDUCT.md)。
