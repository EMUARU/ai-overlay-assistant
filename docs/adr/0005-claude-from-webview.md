# ADR 0005：從 webview 用官方 TS SDK 呼叫 Claude

- 狀態：已採用
- 日期：2026-12-05

## 背景

回答要串流顯示，並附上截圖與逐字稿。可以從 Rust 後端或從前端 webview 呼叫 API。

## 考慮過的選項

1. **Rust 後端呼叫**：金鑰不進 webview；但 Rust 沒有官方 SDK，要自己處理串流、錯誤、重試。
2. **webview 用官方 `@anthropic-ai/sdk`**：串流、錯誤型別、重試都是現成的；需要 `dangerouslyAllowBrowser`。

## 決定

選項 2。這是使用者自己電腦上的自己的金鑰，沒有第三方網頁會載入；
CSP 只允許連到 `api.anthropic.com`，模型輸出一律經過 DOMPurify。
預設模型 `claude-opus-5-5`。

## 後果

- 金鑰在需要時才由後端交給前端，不寫入任何檔案。
- 前端測試可以用模擬的 SSE 回應完整測試串流與錯誤處理。
