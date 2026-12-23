# 架構決策紀錄（ADR）

每份紀錄說明一個「選了就很難改」的決定：背景、選項、決定、後果。
已採用的 ADR 不修改；要推翻就寫一份新的，並把舊的狀態改成「已被 000Y 取代」。

| 編號 | 決定 | 狀態 |
|---|---|---|
| [0001](0001-tauri-over-electron.md) | 用 Tauri 2（Rust）而不是 Electron | 已採用 |
| [0002](0002-capture-exclusion.md) | 用 Windows 官方的防截圖 API，不做規避監控軟體 | 已採用 |
| [0003](0003-two-stt-engines.md) | 同時支援 Deepgram 串流與本機 Whisper | 已採用 |
| [0004](0004-secrets-in-credential-manager.md) | API 金鑰存在 Windows 認證管理員 | 已採用 |
| [0005](0005-claude-from-webview.md) | 從 webview 用官方 TS SDK 呼叫 Claude | 已採用 |
| [0006](0006-portable-whisper-build.md) | whisper.cpp 以可攜的 AVX2 指令集建置 | 已採用 |
| [0007](0007-whisper-live-params.md) | Whisper 以即時速度為優先的解碼參數 | 已採用 |
| [0008](0008-release-and-updates.md) | 推標籤自動發佈 GitHub Release；自動更新等 repo 公開後 | 已採用 |
| [0009](0009-whisper-gpu-vulkan.md) | Whisper 以 Vulkan 用 GPU 加速，並附帶 Vulkan loader | 已採用 |
| [0010](0010-whisper-loop-guard-and-script.md) | Whisper 跳針防護與繁體輸出 | 已採用 |
| [0011](0011-cloud-stt-models.md) | 線上語音模型的選項（Deepgram 模型選單，暫不加第二家） | 已採用 |
| [0012](0012-local-document-extraction.md) | 履歷 / 職缺在本機用純 Rust 函式庫抽文字 | 已採用 |
| [0013](0013-second-opinion-small-model.md) | 規則拿不準時可選擇請 Haiku 再判斷一次（預設關閉） | 已採用 |
| [0014](0014-knowledge-base-storage.md) | 知識庫切段後存成本機 JSON，不加密、不用資料庫 | 已採用 |
| [0015](0015-live-translation.md) | 即時翻譯用 Claude Haiku，不用語音供應商（預設關閉） | 已採用 |
| [0016](0016-local-diagnostic-log.md) | 診斷日誌只存本機、不記內容，預設開啟 | 已採用 |
| [0017](0017-crash-recovery-file.md) | 會議內容加密暫存在本機，當機後接續 | 已採用 |

新的 ADR 從 [0000-template.md](0000-template.md) 複製。
