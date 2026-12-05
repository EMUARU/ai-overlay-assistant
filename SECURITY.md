# 安全性政策

## 支援的版本

只有最新版本（`main` 分支與最新的 Release）會收到安全性修正。

## 回報漏洞

**請不要在公開的 Issue、Pull Request 或討論區回報安全漏洞。**

請使用 GitHub 的私密漏洞回報（Private vulnerability reporting）：

1. 到本 repo 的 **Security** 分頁。
2. 按 **Report a vulnerability**，填寫表單。

行為準則（[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)）的檢舉也用這個表單，標題請以 `Code of Conduct` 開頭。

回報內容請盡量包含：

- 受影響的版本或 commit
- 重現步驟（或概念驗證）
- 可能造成的影響（例如 API 金鑰外洩、遠端執行程式碼）

## 處理流程

- 收到回報後會盡量在 7 天內回覆確認。
- 確認是漏洞後，會在私密的 Security Advisory 裡討論修正方式，修正發佈後再公開。
- 這是個人維護的專案，沒有漏洞獎金，但會在 Advisory 中感謝回報者（如果你同意）。

## 範圍

特別在意的項目（威脅模型見 [docs/architecture/THREAT-MODEL.md](docs/architecture/THREAT-MODEL.md)）：

- API 金鑰（Anthropic、Deepgram）外洩，或被寫進 `settings.json`、日誌
- 模型輸出（Markdown）造成的 XSS 或在 WebView 中執行程式碼
- 下載 Whisper 模型時繞過 SHA-256 驗證
- 逐字稿、截圖被送到使用者沒有設定的服務

不在範圍內：需要已經取得使用者電腦控制權才能進行的攻擊、第三方服務（Anthropic、Deepgram）本身的漏洞（請回報給該服務）。

---

# Security Policy (English)

Please **do not** report security vulnerabilities in public issues or pull requests.
Use GitHub's private vulnerability reporting instead: open the **Security** tab of this
repository and click **Report a vulnerability**. Only the latest release and `main`
receive security fixes.
