# 版本紀錄

格式參考 [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/)，版本號遵循[語意化版本](https://semver.org/lang/zh-TW/)。
每個 PR 把變更寫進「未發佈」；發佈時把「未發佈」改成版本號與日期。

## [未發佈]

### 新增
- Whisper 用 GPU 加速（Vulkan：NVIDIA、AMD、Intel 都支援），沒有顯示卡時自動改用 CPU；音量條旁顯示「本機 · GPU / CPU」，設定可關閉 GPU（#10）。
- 語音辨識跟不上時，提示直接附「改用 base 模型」「改用 Deepgram」按鈕。
- CI 測試覆蓋率報告（前端與 Rust 核心）、README 架構圖（#27）。

### 修正
- 對方的語音優先辨識，麥克風不再搶運算；辨識太慢不再被標成「有問題」。
- 點區塊標題列就能收合 / 展開；關閉的區塊在下方出現「＋」按鈕叫回；沒有程式碼時程式碼區塊也能展開（#11）。

## [0.2.0] - 2026-12-06

### 新增
- 逐字稿 / 回答 / 程式碼三個區塊：拖曳調整高度、收合、關閉，標題列 ▤ 選單叫回，版面會記住。
- 程式碼自動移到程式碼區，顯示語言、一鍵複製，回答中留下連結。
- 標題列視窗控制：縮到系統匣、最大化 / 還原、結束程式。
- 各回答情境的專屬格式（技術面試：思路 → 步驟 → 參考程式碼 → 測試 → 複雜度）。
- 逐字稿懸掛縮排、各區塊 A− / A+ 字體。
- 隱身模式開關（`Ctrl+Shift+H`、👁、系統匣、設定頁同步）、回答情境預設與自訂指示。
- 選擇播放裝置與麥克風、即時音量條、測試 Anthropic 金鑰、按鍵錄製快捷鍵、回答紀錄 ◀ ▶。
- 支援整個組織範圍的 Anthropic 金鑰（Workspace ID）。
- 開發流程文件、架構決策紀錄（ADR）、Issue / PR 範本、推版本標籤自動發佈 GitHub Release；設定頁顯示版本號。

### 修正
- Whisper 逐字稿太慢或出不來：只編碼實際語音長度、不重複解碼、排隊語音合併辨識；不再把真實語音當成靜音丟掉；辨識中會顯示提示。
- 三個不同步的隱藏控制整合成一份隱身狀態。
- whisper.cpp 改以可攜指令集建置，不會在其他 CPU 上當掉。
- 音訊中斷（xrun）不再顯示為錯誤。
- 回答固定從頂端顯示。

## [0.1.0] - 2026-12-05

### 新增
- 第一個完整版本：防截圖浮動視窗、系統音訊與麥克風逐字稿（Deepgram / 本機 Whisper）、
  自動回答、螢幕分析、Claude 串流回答、設定頁、系統匣、全域快捷鍵、Windows CI 與安裝檔。

[未發佈]: https://github.com/EMUARU/ai-overlay-assistant/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/EMUARU/ai-overlay-assistant/compare/285e32f...v0.2.0
[0.1.0]: https://github.com/EMUARU/ai-overlay-assistant/tree/285e32f
