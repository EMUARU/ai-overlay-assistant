# AI Overlay Assistant

個人 side project：會議 / 面試用的 AI 助理浮動視窗（Windows，Tauri 2 + Rust）。

## 目前骨架有的功能

- 透明、無邊框、永遠置頂、不顯示在工作列的浮動視窗
- **防截圖 / 防螢幕分享**：`contentProtected`（Windows 的 `WDA_EXCLUDEFROMCAPTURE`），在 Teams、Zoom、Meet 分享畫面時看不到
- 全域快捷鍵 **Ctrl+\\** 顯示 / 隱藏
- 拖曳標題列移動視窗
- 輸入問題 → 呼叫 Claude API 回答（`src-tauri/src/llm.rs`）
- 預留模組：系統音訊擷取 `audio.rs`、語音轉文字 `stt.rs`

## 在 Windows 上執行

1. 安裝前置需求（只需一次）：
   - [Rust](https://rustup.rs/)
   - [Node.js](https://nodejs.org/) LTS
   - Visual Studio Build Tools，勾選「使用 C++ 的桌面開發」
   - WebView2（Windows 10/11 通常已內建）
2. 設定 API key（PowerShell）：
   ```powershell
   setx ANTHROPIC_API_KEY "sk-ant-..."
   ```
   設定後重開終端機。
3. 執行：
   ```powershell
   npm install
   npm run tauri dev
   ```
4. 打包成安裝檔：`npm run tauri build`

## 專案結構

```
index.html, src/        前端（Vite + TypeScript）
src-tauri/
  tauri.conf.json       視窗設定（透明、置頂、防截圖）
  src/lib.rs            啟動、快捷鍵、ask_llm 指令
  src/llm.rs            Claude Messages API
  src/audio.rs          TODO：WASAPI loopback 擷取系統音訊
  src/stt.rs            TODO：語音轉文字，結果用 "transcript" 事件送到前端
```

## 下一步

1. `audio.rs`：用 `wasapi` 或 `cpal` 做 loopback 擷取
2. `stt.rs`：選定 STT（本機 whisper-rs 或雲端串流）
3. `llm.rs`：改成串流輸出
4. 加入截圖 + 看圖回答、滑鼠穿透模式
