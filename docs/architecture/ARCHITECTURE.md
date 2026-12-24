# 系統架構

| 項目 | 內容 |
|---|---|
| 負責角色 | 架構師 |
| 範圍 | v0.2.0 現況 + v0.3.0 新功能放在哪裡 |
| 相關文件 | [SPEC](../SPEC.md)、[ADR](../adr/README.md)、[威脅模型與隱私審查](THREAT-MODEL.md)、[PRD](../product/PRD-v0.3.0.md)、[測試策略](../qa/TEST-STRATEGY.md) |

這份文件描述「各部分怎麼接在一起」。個別取捨的理由在 ADR；行為細節在 SPEC。
架構圖用 Mermaid 撰寫，GitHub 會直接畫出來。

## 1. 架構原則

1. **邏輯和平台分開**：可以測試的邏輯放在 `overlay-core`（純 Rust，不依賴 Tauri，Linux 上也能跑測試）或純 TS 模組；
   `src-tauri/src` 和 `src/app.ts` 只做接線。這是整個專案能在 CI 跑大量自動測試的原因。
2. **資料只留在使用者電腦，除非使用者選了雲端服務**：沒有自己的後端。音訊只送往使用者選的 STT（或完全留在本機 Whisper），
   截圖只在提問時送往 Claude。
3. **金鑰只有一條路徑**：Windows 認證管理員 ↔ `secrets.rs`。設定檔永遠不含金鑰（ADR 0004）。
4. **模型輸出不可信**：所有 Claude 回應經過 DOMPurify 才進 DOM；CSP 只允許連到 `api.anthropic.com`。
5. **即時性優先**：音訊管線用有上限的通道，引擎跟不上時丟掉音訊區塊而不是阻塞擷取執行緒（卡住錄音比少一小段更糟）。

## 2. 系統脈絡（C4 第 1 層）

```mermaid
graph TB
  user(["使用者（面試者 / 與會者）"])
  other(["對方（面試官）<br/>透過會議軟體發聲"])
  subgraph pc["使用者的 Windows 電腦"]
    meet["會議軟體<br/>Teams / Zoom / Meet"]
    app["AI Overlay Assistant<br/>（本產品）"]
    credman[("Windows 認證管理員")]
    appdata[("%APPDATA% settings.json<br/>Whisper 模型檔")]
  end
  anthropic["Anthropic Claude API<br/>api.anthropic.com（HTTPS）"]
  deepgram["Deepgram 即時 STT<br/>api.deepgram.com（WSS）"]
  hf["Hugging Face<br/>Whisper 模型下載（HTTPS）"]
  gh["GitHub Actions<br/>CI 建置安裝檔"]

  other -->|聲音| meet
  meet -->|系統播放聲音| app
  user -->|麥克風、快捷鍵、看畫面| app
  app -->|逐字稿 + 背景資料 + 截圖| anthropic
  app -->|16 kHz PCM 音訊| deepgram
  app -->|首次下載，SHA-256 驗證| hf
  app --- credman
  app --- appdata
  gh -->|NSIS 安裝檔 artifact| user
  meet -. 分享螢幕時看不到浮動視窗 .- app
```

## 3. 容器與元件（C4 第 2–3 層）

```mermaid
graph LR
  subgraph webview["WebView2 前端（TypeScript）"]
    appts["app.ts<br/>UI 控制、DOM 接線"]
    auto["autoAnswer.ts<br/>問句偵測 + 停頓計時"]
    tr["transcript.ts<br/>暫定 / 定稿逐字稿"]
    pr["prompt.ts<br/>系統提示詞、每輪內容"]
    llm["llm.ts<br/>@anthropic-ai/sdk 串流"]
    md["markdown.ts<br/>marked + DOMPurify"]
    lay["modes.ts / hotkeys.ts / codingLayout.ts<br/>模式設定、快捷鍵檢查、程式題排版"]
    api["api.ts<br/>Backend 介面（invoke / listen）"]
  end
  subgraph rust["Tauri 程序（Rust）"]
    lib["lib.rs<br/>命令、快捷鍵、系統匣、視窗行為"]
    lis["listening.rs<br/>擷取 → STT → 事件"]
    aud["audio.rs<br/>cpal：WASAPI loopback + 麥克風"]
    scr["screen.rs<br/>xcap 螢幕擷取"]
    sec["secrets.rs<br/>認證管理員"]
    smoke["smoke.rs<br/>CI 冒煙自我測試"]
  end
  subgraph core["overlay-core（純 Rust，可在任何平台測試）"]
    dsp["dsp.rs 降混 + 重取樣 16 kHz"]
    vad["vad.rs 能量 VAD"]
    dg["deepgram.rs WS 用戶端 + 重連"]
    wh["whisper.rs whisper.cpp"]
    mdl["models.rs 模型目錄 + 下載驗證"]
    set["settings.rs 設定驗證 + 原子存檔"]
    vis["vision.rs 截圖縮放 + JPEG"]
    net["net.rs Proxy / TLS 規則"]
  end

  appts --> auto & tr & pr & lay & md
  appts --> llm
  appts --> api
  api <-->|invoke / 事件| lib
  lib --> lis & scr & sec
  lis --> aud
  aud --> dsp
  lis --> dg & wh
  wh --> vad
  lib --> set & mdl
  scr --> vis
  dg --> net
  mdl --> net
```

### 前後端介面

前端只透過 `api.ts` 的 `Backend` 介面和 Rust 溝通（測試時用 `tests/helpers.ts` 的假實作）。

| 方向 | 名稱 | 用途 |
|---|---|---|
| 前端 → Rust（命令） | `get_settings` / `save_settings` | 讀寫設定（Rust 端驗證） |
| | `secret_status` / `set_secret` / `get_anthropic_key` | 金鑰狀態；寫入認證管理員；取出 Anthropic 金鑰給 SDK 用 |
| | `start_listening` / `stop_listening` / `audio_devices` | 聆聽控制與裝置清單 |
| | `capture_screen` | 擷取視窗所在螢幕，回傳縮放後的 JPEG |
| | `whisper_models` / `download_model` / `cancel_download` | 模型管理 |
| | `set_click_through` / `hide_overlay` / `toggle_maximize` / `quit_app` / `ui_state` / `frontend_ready` | 視窗行為 |
| Rust → 前端（事件） | `transcript` | 一段逐字稿（說話者、文字、是否定稿） |
| | `stt-status` / `listening` / `audio-level` | 連線狀態（connected / reconnecting / error / fatal / stopped）、聆聽中、音量 |
| | `hotkey` / `click-through` / `open-settings` / `settings-changed` | 快捷鍵與系統匣動作、設定同步 |
| | `model-download` / `app-error` | 下載進度、錯誤 |

## 4. 資料流

### 4.1 音訊 → 逐字稿

```mermaid
sequenceDiagram
  autonumber
  participant OS as Windows 音訊<br/>(WASAPI)
  participant A as audio.rs<br/>擷取執行緒
  participant D as dsp.rs
  participant L as listening.rs
  participant S as STT 引擎<br/>(Deepgram / Whisper)
  participant UI as 前端<br/>transcript.ts

  OS->>A: 播放裝置 loopback（對方）/ 麥克風（我）<br/>任意取樣率、聲道
  A->>D: f32 樣本
  D-->>A: 16 kHz 單聲道
  A->>L: 有上限的通道（滿了就丟掉這個區塊，不阻塞）
  L-->>UI: audio-level（每 100 ms）
  alt Deepgram（預設）
    L->>S: i16 PCM 經 WSS，金鑰在 Authorization 標頭
    S-->>L: 暫定 / 定稿結果；斷線退避重連 1s→30s
  else 本機 Whisper
    L->>S: vad.rs 切段（靜音 ≥ 700 ms 或 15 秒）
    S-->>L: 辨識結果（背景執行緒；PR 12 加入 GPU 與「對方」優先）
  end
  L-->>UI: transcript 事件（speaker、text、final）
  L-->>UI: stt-status（connected / reconnecting / error / fatal / stopped）
```

「對方」和「我」各有一條獨立的擷取 → 引擎管線，逐字稿用 `speaker` 區分。

### 4.2 逐字稿 → 自動回答 → 浮動視窗

```mermaid
sequenceDiagram
  autonumber
  participant T as transcript.ts
  participant AA as autoAnswer.ts
  participant APP as app.ts
  participant R as Rust<br/>capture_screen
  participant P as prompt.ts
  participant C as llm.ts → Claude API
  participant M as markdown.ts

  T->>AA: 「對方」一段定稿
  AA->>AA: 是問句嗎？（中英文規則）
  AA->>AA: 等停頓（預設 1.2 s）<br/>對方繼續說 → 重新計時；我開始說 → 取消
  AA->>APP: 觸發（冷卻 5 s）
  APP->>R: 擷取畫面
  R-->>APP: JPEG（長邊 ≤ 2576 px、≤ 4784 視覺 token）
  APP->>P: 最近逐字稿 + 背景資料 + 偵測到的問題 + 截圖 + 情境
  P-->>APP: system + messages
  APP->>C: messages.stream（預設 claude-opus-5-5，effort low）
  loop 串流
    C-->>APP: 文字片段
    APP->>M: Markdown → DOMPurify
    M-->>APP: 安全 HTML（從頂端顯示，不自動捲動）
  end
```

手動「建議回答」快捷鍵走同一條路徑，只是跳過問句判斷與冷卻。新的手動提問會中斷舊的串流（F6.5）；自動回答只會取代舊的自動回答，**不會**打斷使用者手動要求的回答（F8.4）。

### 4.3 設定與金鑰

```mermaid
graph LR
  form["設定頁表單"] -->|save_settings| v["settings.rs 驗證<br/>快捷鍵、Proxy、範圍"]
  v -->|原子寫入：暫存檔 → rename| file[("settings.json<br/>不含金鑰")]
  form -->|set_secret| s["secrets.rs"] --> cm[("Windows 認證管理員")]
  s -. 沒設定時 .-> env["ANTHROPIC_API_KEY /<br/>DEEPGRAM_API_KEY 環境變數"]
  cm -->|get_anthropic_key| sdk["llm.ts（只在記憶體）"]
  cm -->|Rust 內部讀取| dgc["deepgram.rs"]
```

## 5. 執行緒與並行

| 執行單位 | 做什麼 | 為什麼這樣切 |
|---|---|---|
| WebView2 UI 執行緒 | DOM、計時器、Claude 串流（async） | 前端無阻塞工作；串流是非同步 I/O |
| Tauri 主執行緒 | 視窗事件、系統匣、快捷鍵 | Windows 視窗 API 要求在主執行緒 |
| 每個音訊裝置一條擷取執行緒 | cpal 回呼 + 重取樣 | 音訊回呼不能被其他工作卡住 |
| tokio 非同步任務 | Deepgram WebSocket（收送、KeepAlive、重連） | I/O 密集 |
| Whisper 專用執行緒 | 辨識（CPU 或 Vulkan GPU） | CPU 密集，不能卡住 async runtime |
| `spawn_blocking` | 螢幕擷取、列裝置、啟動聆聽 | 短時間阻塞呼叫 |

## 6. 部署與建置

```mermaid
graph LR
  dev["開發者分支"] -->|PR| ci["GitHub Actions windows-latest<br/>frontend / rust-lint / rust-test / package"]
  ci -->|全綠| main["main"]
  ci --> art["installer artifact<br/>（NSIS）"]
  art --> user["使用者實機驗收"]
  main -->|Release workflow / 推 tag| rel["GitHub Release<br/>安裝檔 + SHA-256"]
```

- 安裝位置：每使用者安裝（NSIS），設定在 `%APPDATA%\dev.personal.ai-overlay-assistant\`。
- 沒有程式碼簽章憑證（SmartScreen 會警告），Release 附 SHA-256（ADR 0008）。
- whisper.cpp 以可攜指令集建置（ADR 0006）；GPU 版附 Vulkan loader（ADR 0009，在尚未合併的 PR 12）。

## 7. v0.3.0 新功能放在哪裡

原則不變：判斷與組裝邏輯是純模組（可單元測試），`app.ts` 只接線。下表是架構師給開發的建議落點，
實作時若發現更好的切法，在 PR 說明理由；若是難以回頭的決定就寫 ADR。

| Issue | 新模組 / 修改 | 資料流變化 | 需要 ADR？ |
|---|---|---|---|
| #13 設定精靈 | `src/wizard.ts`（步驟狀態機，純 TS）；`settings.rs` 加 `setupCompleted`（自動開啟條件：旗標為 false 且沒有 Anthropic 金鑰，見 UX §3.3） | 無新的對外連線；試聽重用 `start_listening`，隱身測試重用 `capture_screen` | 否 |
| #14 聰明自動回答 | 擴充 `autoAnswer.ts`：寒暄 / 收音確認排除、多句問題合併、「我再補充」延後；`tests/fixtures/questions.json` | 本機規則；規則「不確定」時可選擇多問一次 Haiku（#69，預設關閉） | ADR 0013 |
| #15 對話記憶 | `src/memory.ts`：本場問答摘要（字數上限）；`prompt.ts` 帶入 | 每次請求多帶摘要文字；只在記憶體，「清除」重置 | 否 |
| #16 匯入 PDF | `overlay-core` 新模組（PDF / TXT / MD 文字抽取）+ 一個命令 | 檔案只在本機讀取，抽出的文字存進背景資料設定 | 是：PDF 函式庫選擇（Rust 端 vs. 前端 pdf.js；授權、體積、安全性） |
| #17 精簡模式 | `app.ts` / `styles.css` 加模式；`lib.rs` 調整視窗大小；新快捷鍵 | 無 | 否 |
| #18 會後報告 | `src/report.ts`（每個模式的報告樣板）；`app.ts` 顯示，沿用複製與匯出 | 整場逐字稿一次送 Claude（使用者按下才送） | 否 |
| #19 模擬面試 | `src/mockInterview.ts`（出題 → 聽我回答 → 評分狀態機） | 獨立畫面，自動回答與對話記憶都不參與；`start_listening` 多一個 `micOnly`，只開麥克風 | 否 |
| #20 即時翻譯 | `src/translate.ts`（節流佇列，只送「對方」定稿句） | 每句定稿多一次 Claude 呼叫（節流、可關） | 是：用 Claude 或 STT 供應商的翻譯（PRD Q3） |
| #21 術語解釋 | `src/glossary.ts`（快取） | 使用者點擊時送一個詞給 Claude；同一詞不重送 | 否 |
| #22 知識庫 | `overlay_core::knowledge`：本機切段、存放、關鍵字比對；`src/knowledge.ts`：設定頁清單 | 只把挑中的片段放進提示詞，整個資料庫不上傳 | ADR 0014 |
| #114 答案庫 | `overlay_core::answer_bank`：存放與比對；`src/answerBank.ts`：設定頁清單、報告的「存入答案庫」 | 同上，最多 2 則 | ADR 0014 |
| #23 待辦 | `prompt.ts` 新模式 | 同摘要 | 否 |
| #24 多螢幕 | `screen.rs` 依設定選螢幕；`settings.rs` 新欄位 | 無 | 否 |
| #25 主題 | CSS 變數 + `settings.rs` 新欄位 | 無 | 否 |
| #26 語音指令 | `autoAnswer.ts` 旁的喚醒詞偵測（麥克風逐字稿） | 喚醒詞本身從提示詞移除 | 否 |
| #27 覆蓋率 | CI：`vitest --coverage`、`cargo llvm-cov`；README 架構圖引用本文件 §2 | 無 | 否 |

v0.3.0 之後的資料流總覽（虛線為新增）：

```mermaid
graph LR
  files["履歷 / 職缺 / 筆記檔"] -.->|"#16 #22 本機抽取"| bg["背景資料 + 本機知識庫"]
  bg -.->|只送挑中的片段| prompt["prompt.ts"]
  stt["對方定稿句"] --> auto["autoAnswer.ts"]
  stt -.->|"#20 節流"| tl["translate.ts"] -.-> claude
  auto --> prompt
  mem["memory.ts 本場摘要"] -.->|"#15"| prompt
  prompt --> claude["Claude API"]
  claude --> ui["浮動視窗 / 精簡模式"]
  claude -.->|"#18"| report["會後報告 → 匯出 Markdown"]
```

## 8. 品質屬性與對應設計

| 品質屬性 | 目標 | 架構上怎麼達成 | 怎麼驗證 |
|---|---|---|---|
| 隱私 / 隱身 | 分享螢幕看不到視窗 | `WDA_EXCLUDEFROMCAPTURE`，每次顯示重套；工具視窗不進工作列（ADR 0002） | 冒煙測試截圖對照；實機驗收 |
| 延遲 | SPEC N1 | 串流 STT；停頓計時在前端本機；effort low；截圖不超過 2576 px / 4784 token | 實機量測（測試策略 §5.1） |
| 可靠度 | 斷線不需手動處理 | Deepgram 退避重連 + KeepAlive；裝置消失時退回預設裝置 | 模擬伺服器斷線測試 |
| 安全 | 金鑰不外洩、模型輸出不能執行 | 認證管理員；CSP；DOMPurify | [威脅模型](THREAT-MODEL.md) |
| 可測試性 | 邏輯可在 CI 跑 | `overlay-core` + 純 TS 模組；`Backend` 介面可替換 | CI 測試數量與覆蓋率（#27） |
| 可攜性 | 不同 CPU / 有無 GPU 都能跑 | 可攜 whisper.cpp；Vulkan 失敗退回 CPU（PR 12） | CI 無 GPU 測試（PR 12）；實機 |

## 9. 已知的架構債

| 項目 | 影響 | 何時處理 |
|---|---|---|
| `app.ts` 近千行，集中了大部分 UI 接線 | 新功能容易互相影響；測試只能透過 DOM | v0.3.0 新功能各自成模組（§7），`app.ts` 只增加接線；之後拆出 `settingsForm.ts` |
| Anthropic 金鑰會經 `get_anthropic_key` 進入 webview 記憶體 | webview 若被注入腳本可讀到金鑰（緩解見威脅模型 T3） | 維持（ADR 0005 的已知後果）；CSP 與 DOMPurify 是主要防線 |
| CI 只有 Windows Server 2022 | Win10 / Win11 家用版差異只能靠實機 | 實機驗收紀錄 Windows 版本 |
