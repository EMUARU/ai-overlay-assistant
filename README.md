# AI Overlay Assistant

**即時聽懂會議、看懂畫面，在對方問完問題的那一刻給你一句能直接說出口的答案；分享螢幕時對方看不到。**

Windows 10/11 桌面程式 · Tauri 2（Rust）+ TypeScript · Claude Opus 5.5 · Deepgram / 本機 Whisper（Vulkan GPU）

[![CI](https://github.com/EMUARU/ai-overlay-assistant/actions/workflows/ci.yml/badge.svg)](https://github.com/EMUARU/ai-overlay-assistant/actions/workflows/ci.yml)
[![Coverage](docs/media/coverage.svg)](.github/workflows/ci.yml)
[![License: PolyForm Noncommercial](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)

> 🎬 **Demo**：錄製中（放在 `docs/media/demo.gif`）。內容：分享螢幕時對方畫面看不到浮動視窗 → 面試官問完問題、停頓後自動出現答案。

## 技術亮點

| 挑戰 | 做法 | 證明 |
|---|---|---|
| 分享螢幕 / 錄影時看不到視窗，也不進工作列 | `WDA_EXCLUDEFROMCAPTURE`，加上攔截 `WM_STYLECHANGING` 保住 tool window 樣式（Tauri 每次顯示都會重設） | CI 安裝程式後實際截圖，**含對照組**：受保護時和隱藏時相同，關閉保護時明顯不同 |
| 錄下「電腦播放的聲音」 | WASAPI loopback，不需要虛擬音效卡；串流 windowed-sinc 重取樣（任意取樣率 / 聲道 → 16 kHz，降頻抗混疊） | DSP 測試：正弦波頻率不變、切塊處理和一次處理結果相同 |
| 本機 Whisper 跟不上即時語音 | 找出預設參數為離線轉錄設計：`audio_ctx` 依語音長度設定、關閉溫度重試、flash attention、排隊合併；再加 Vulkan GPU（各家顯示卡），沒有 GPU 自動用 CPU | CI 速度比較測試：**快 5.1 倍**；無 GPU 的 CI 機器驗證 CPU 退回路徑 |
| 什麼時候該自動回答 | 中英文問句規則、排除寒暄與「我補充一下」、停頓計時（對方再開口就重新計時、我開口就取消） | 286 句標註例句分六類，CI 要求整體 ≥ 95%；計時邏輯用假時鐘測試 |
| 兩種語音辨識、網路不穩 | Deepgram 與 Whisper 共用一個介面；指數退避重連、KeepAlive、401 停止重試、HTTP CONNECT Proxy | 本機假 WebSocket 伺服器與 Proxy 的整合測試 |
| 金鑰與模型輸出的安全 | Windows 認證管理員、DOMPurify、CSP、到各服務一律 TLS、模型 SHA-256 驗證 | [威脅模型](docs/architecture/THREAT-MODEL.md)（STRIDE） |

面試講稿與每個亮點的細節：[docs/TECHNICAL-HIGHLIGHTS.md](docs/TECHNICAL-HIGHLIGHTS.md)。
規格與驗收標準：[SPEC](docs/SPEC.md) · 架構：[ARCHITECTURE](docs/architecture/ARCHITECTURE.md) · 設計決策：[ADR](docs/adr/) · 開發流程：[DEVELOPMENT](docs/DEVELOPMENT.md) · 敏捷流程：[AGILE](docs/process/AGILE.md)、[Sprint 紀錄](docs/sprints/)、[看板](https://github.com/users/EMUARU/projects/2)

## 架構

```mermaid
flowchart LR
  subgraph Rust["Rust（Tauri 2）"]
    A1["系統聲音<br/>WASAPI loopback"] --> D["重取樣 16 kHz<br/>dsp.rs"]
    A2["麥克風"] --> D
    D --> S{"語音辨識"}
    S -->|雲端串流| DG["Deepgram nova-3<br/>deepgram.rs"]
    S -->|本機| WH["VAD 切段 → Whisper<br/>GPU（Vulkan）/ CPU"]
    SC["螢幕擷取<br/>xcap"] --> V["縮放 + JPEG<br/>vision.rs"]
    K["Windows 認證管理員<br/>API 金鑰"]
    W["浮動視窗<br/>WDA_EXCLUDEFROMCAPTURE<br/>tool window"]
  end
  subgraph TS["TypeScript（WebView2）"]
    T["逐字稿<br/>transcript.ts"] --> AA{"自動回答<br/>問題偵測 + 停頓"}
    AA --> P["提示詞<br/>prompt.ts"]
    P --> L["Claude 串流<br/>官方 SDK"]
    L --> UI["回答 / 程式碼區塊<br/>Markdown + DOMPurify"]
  end
  DG -- transcript 事件 --> T
  WH -- transcript 事件 --> T
  V -- 截圖 --> P
  K -. 需要時 .-> L
```

各模組的檔案見 [CLAUDE.md](CLAUDE.md)，設計理由見 [docs/adr/](docs/adr/)。

## 品質

- 每個 PR 在 Windows 上跑：型別檢查、前端測試、Rust fmt / clippy / 測試（含真實 Whisper 模型、GPU 版建置）、打包並安裝後做啟動自我檢查（確認截圖裡看不到視窗）。
- 本機 Whisper 的速度與準確度：[docs/benchmarks.md](docs/benchmarks.md)。
- 測試覆蓋率：每次 CI 的「coverage」工作把前端（vitest）與 Rust 核心（cargo llvm-cov）的覆蓋率寫在執行摘要，低於門檻 CI 會失敗（徽章顯示的就是門檻）。
  本機：`npm run coverage`（HTML 報告在 `coverage/`）。

## 功能

- **分享螢幕時對方看不到**的半透明浮動視窗（`WDA_EXCLUDEFROMCAPTURE`），永遠置頂、不佔工作列；隱身模式可一鍵開關（要自己截圖示範時）
- **即時逐字稿**：擷取電腦播放的聲音（對方）與可選的麥克風（我）
  - Deepgram 雲端串流（延遲最低）或本機 Whisper（免費、離線），設定中切換
  - 可選擇播放裝置與麥克風，即時音量條確認有收到聲音
- **自動回答**：對方問完問題、停頓約 1 秒，自動看當下畫面 + 逐字稿回答；第一行就是可以直接說的答案
- 手動：回答、摘要、反問、自由提問
- Claude Opus 5.5 串流回答（可換 Sonnet / Haiku），可填入履歷、職缺等背景資料
- 回答情境一鍵切換，各有專屬格式：面試、技術面試 / 寫程式（思路 → 程式碼 → 複雜度 → 測試）、業務會議、一般會議、自訂指示
- 回答紀錄 ◀ ▶ 往回翻、測試金鑰、按鍵錄製快捷鍵
- 標題列：🎙 聆聽、⚡ 自動回答、👁 隱身、⚙ 設定，以及 — 隱藏視窗、✕ 結束；所有開關與系統匣、設定頁同步
- 逐字稿預設只顯示最新兩行，點標題展開；程式碼區塊一鍵複製；精簡模式只留回答第一行
- 滑鼠穿透、快捷鍵移動視窗、透明度、`Ctrl+滾輪` 調字體大小、複製回答、匯出整場記錄
- 本機 Whisper 針對即時速度調整，並用 GPU 加速（Vulkan，各家顯示卡都支援；沒有顯示卡自動用 CPU）
- API 金鑰存在 Windows 認證管理員

## 快捷鍵（可在設定修改）

全部是 `Ctrl+Shift+Alt` 加一個鍵。除了前三個，其他只在聆聽中有作用，停止聆聽就還給別的程式。

| 動作 | 預設：`Ctrl+Shift+Alt` + |
|---|---|
| 開始 / 停止聆聽 | `A` |
| 顯示 / 隱藏視窗 | `H` |
| 隱身開 / 關 | `P` |
| 回答 | `Enter` |
| 摘要 / 反問 | `S` / `Q` |
| 上一個回答改短 / 展開 | `B` / `E`（數字鍵盤 `-` / `+` 也可以） |
| 上一則 / 下一則回答 | `9` / `0` |
| 回答往上 / 往下捲 | `PageUp` / `PageDown` |
| 逐字稿展開 / 收回 | `D` |
| 精簡 / 完整 | `M` |
| 滑鼠穿透 | `X` |
| 清除 | `Backspace` |
| 移動視窗 | 方向鍵 |

## 安裝（不需要開發環境）

> 目前**尚未建立 GitHub Release**（產品還在驗收中），安裝檔從 CI 下載。正式發佈後這一步會改回 Releases 頁面。

1. 到 GitHub 的 **Actions → CI**，點最新一次分支為 `main` 且全綠的執行，在頁面下方 **Artifacts** 下載 `installer`（要先登入 GitHub），解壓縮得到 `AI Overlay Assistant_x.y.z_x64-setup.exe`。變更內容見 [CHANGELOG.md](CHANGELOG.md) 的「未發佈」。
2. 執行安裝檔。Windows 若顯示 SmartScreen 警告（安裝檔沒有付費的程式碼簽章），按「其他資訊 → 仍要執行」。
3. 視窗沒出現時按 `Ctrl+Shift+Alt+H`（隱身時不顯示系統匣圖示，可在設定頁改），按 ⚙ 輸入金鑰：
   - Anthropic：<https://platform.claude.com/keys/api-keys> → Create key（新金鑰是 `sk-ant-usr-` 開頭的個人金鑰，可直接使用）。
     建議「Scope」選一個 workspace；若選「整個組織」，還要在設定填入 Workspace ID（Console → Settings → Workspaces 的 ID 欄，`wrkspc_` 開頭）。
   - Deepgram（使用雲端語音辨識時）：<https://console.deepgram.com/>
   - 也可以改用環境變數 `ANTHROPIC_API_KEY`、`DEEPGRAM_API_KEY`。
4. 若要用本機 Whisper：設定 → 語音辨識 → 引擎選「本機 Whisper」→ 下載模型。

## 自行建置

需要 [Rust](https://rustup.rs/)、Node.js LTS、Visual Studio Build Tools（C++ 桌面開發）、
CMake 與 LLVM（本機 Whisper 用；不需要時加 `-- --no-default-features`）。

```powershell
npm install
npm run tauri dev      # 開發
npm run tauri build    # 產生安裝檔（本機 Whisper 只用 CPU）
```

**GPU 版（和 CI 的安裝檔相同，Whisper 用 Vulkan）**：另外需要 [Vulkan SDK](https://vulkan.lunarg.com/)，並把 Vulkan loader
`vulkan-1.dll`（Vulkan SDK 或 Windows `System32` 裡都有）複製到 `src-tauri/vulkan/`，再執行：

```powershell
npx tauri build --features vulkan --config src-tauri/tauri.vulkan.conf.json
```

原因見 [ADR 0009](docs/adr/0009-whisper-gpu-vulkan.md)。

開發說明見 [CLAUDE.md](CLAUDE.md)。

## 授權

本專案採用 **[PolyForm Noncommercial License 1.0.0](LICENSE)**。

- ✅ **可以**：**非商業目的**的個人使用（研究、自學、私人娛樂、嗜好等，且沒有預期的商業用途）；慈善組織、教育機構、公立研究機構、公共安全或衛生組織、環保組織、政府機關使用（不論資金來源）。
- ✅ 可以修改、分享，但要附上授權條款（或其網址）與 `Required Notice` 那一行。
- ❌ **不可以**：任何商業用途，例如拿來賣、做成付費服務、接案或在公司裡用於工作、或整合進商業產品。
- 💼 **想商用**：請到 GitHub 開 Issue 聯絡作者洽談商用授權。

> 注意：這是 **source-available（原始碼公開）**，**不是** OSI 認可的開源授權。原始碼可以看、可以學，但使用條件以 [LICENSE](LICENSE) 為準。
> 第三方元件（例如 Vulkan loader、whisper.cpp、npm / Cargo 套件）各自依其原本的授權條款，全文在安裝資料夾的 `licenses\THIRD-PARTY-NOTICES.txt`。

參與貢獻見 [CONTRIBUTING.md](CONTRIBUTING.md)、安全性問題見 [SECURITY.md](SECURITY.md)、行為準則見 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
