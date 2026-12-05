# ADR 0001：用 Tauri 2（Rust）而不是 Electron

- 狀態：已採用
- 日期：2026-12-05

## 背景

浮動視窗要常駐在會議中，需要：透明無邊框置頂視窗、呼叫 Win32 API（防截圖、tool window）、
擷取系統音訊（WASAPI loopback）、本機語音辨識（whisper.cpp）。目標平台只有 Windows。

## 考慮過的選項

1. **Electron**：生態系大、前端熟悉；但每個程式自帶 Chromium（安裝檔 80 MB 以上、記憶體高），
   原生功能要寫 Node 原生模組。
2. **Tauri 2**：使用系統的 WebView2，安裝檔小（約 3–5 MB 不含模型）；後端是 Rust，
   可以直接呼叫 Win32、cpal、whisper-rs。缺點是 Rust 學習曲線、生態系較小。
3. **原生 WinUI / C#**：最貼近 Windows，但 UI 開發慢，跨平台核心邏輯難測試。

## 決定

使用 Tauri 2。原生能力（音訊、Win32、Whisper）是這個產品的核心，Rust 寫起來最直接；
前端仍用 TypeScript，UI 迭代快。

## 後果

- 安裝檔小、閒置記憶體低，適合會議中常駐。
- 平台無關的邏輯放在 `overlay-core` crate，Linux 上也能跑測試。
- 需要 Windows 的部分（`src-tauri/src`）只能在 Windows CI 上完整編譯與測試。
