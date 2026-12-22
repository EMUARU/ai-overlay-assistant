# 技術亮點與面試講稿

這份文件是給面試用的：每個亮點都有「問題 → 為什麼難 → 怎麼解 → 怎麼證明 → 取捨」，
並附程式碼位置，面試官問到細節時可以直接打開。數字都來自 CI 或 ADR，沒有實測過的寫明「未實測」。

| # | 亮點 | 展現的能力 | 細節 |
|---|---|---|---|
| 1 | 分享螢幕時看不到視窗，而且用 CI 截圖證明 | Windows 系統程式設計、可測試性設計 | [§1](#1-防截圖用-ci-實際截圖證明) |
| 2 | 錄下「電腦播放的聲音」並即時轉成 16 kHz | 音訊 / 訊號處理、即時系統 | [§2](#2-wasapi-loopback-與串流重取樣) |
| 3 | Whisper 即時化：CPU 快 5.1 倍，再加 Vulkan GPU | 效能分析、C++ 函式庫整合、跨硬體部署 | [§3](#3-whisper-即時化參數調校-51-倍--vulkan-gpu) |
| 4 | 兩個 STT 引擎共用一個介面；Deepgram 斷線自動重連 | 抽象設計、網路可靠度 | [§4](#4-兩個語音辨識引擎一個介面) |
| 5 | 「對方問完了嗎？」自動回答時機 | 啟發式演算法、資料驅動測試 | [§5](#5-自動回答的時機判斷) |
| 6 | Windows CI：建置、安裝、啟動自我檢查 | CI/CD、測試金字塔 | [§6](#6-在-windows-上跑完整-ci安裝後自我檢查) |
| 7 | 安全：金鑰、模型輸出、網路 | 威脅建模、縱深防禦 | [§7](#7-安全與隱私) |
| 8 | 流程：從需求到發佈 | 工程管理 | [§8](#8-工程流程) |

---

## 1. 防截圖，用 CI 實際截圖證明

**問題**：使用者最在意的是：分享螢幕、錄影、截圖時對方看不到浮動視窗，視窗也不能出現在工作列和 Alt+Tab。

**為什麼難**
- `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` 只要某次顯示視窗後沒有重新套用，就會悄悄失效。
- Tauri 底層的視窗庫（tao）每次顯示視窗都會重設延伸樣式，`WS_EX_TOOLWINDOW` 會被洗掉，視窗又跑回工作列。
- 「看不到」很難自動驗證：只讀回 API 設定值，無法證明截圖裡真的沒有視窗。

**怎麼解**
- 每次顯示時重新套用 display affinity。
- 對視窗做 subclass，攔截 `WM_STYLECHANGING`：不管是誰改樣式，都把 tool window 樣式補回去（`src-tauri/src/lib.rs`）。

**怎麼證明**：`src-tauri/src/smoke.rs` 在 CI 上啟動真正安裝好的程式，對視窗所在區域截三張圖：
1. 視窗顯示且受保護
2. 視窗隱藏（基準）
3. 暫時關閉保護（**對照組**）

通過條件是「1 和 2 幾乎相同（平均差 < 4），而且 3 和 2 明顯不同」。對照組證明這個測試**看得到**視窗，所以「看不到」不是假陽性。

**取捨**：只用 Windows 官方 API。規避監考或防作弊軟體的手法（隱藏程序、注入）明確列為範圍外（ADR 0002）。

**面試一句話**：「我不只是呼叫 API，而是設計了一個有對照組的截圖測試，讓 CI 能證明視窗真的截不到。」

## 2. WASAPI loopback 與串流重取樣

**問題**：要聽到「對方」說話，就得擷取電腦**正在播放**的聲音，而且不能要求使用者安裝虛擬音效卡或開啟「立體聲混音」。

**怎麼解**
- 用 cpal 在 WASAPI 的輸出裝置上開 loopback 擷取，麥克風另開一條（`src-tauri/src/audio.rs`）。
- 裝置可能是 44.1 / 48 / 96 kHz，也可能是單聲道、立體聲或 5.1。`overlay-core/src/dsp.rs` 先降混成單聲道，再用**串流式 windowed-sinc 重取樣器**轉成 16 kHz：
  - 降頻時把截止頻率降到輸出的 Nyquist 頻率，避免高頻混疊進語音頻帶。
  - 重取樣器在每個區塊之間保留狀態，所以資料不管切成幾塊，輸出都和一次處理整段相同（有測試驗證）。
- 音訊回呼執行緒不能被卡住：用有上限的通道交給辨識引擎；引擎跟不上時丟掉區塊，不阻塞錄音（`try_send`）。
- WASAPI 的 xrun（例如靜音後開始播放）和預設裝置切換不當成錯誤，只有真正的裝置中斷才提示使用者。

**怎麼證明**：DSP 單元測試涵蓋各種取樣率與聲道組合，並驗證正弦波轉換後頻率不變、跨區塊沒有斷點。

**面試一句話**：「重取樣不能只做線性插值。降頻要先低通濾波，否則混疊會讓辨識變差，而且串流處理要保證切塊不影響結果。」

## 3. Whisper 即時化：參數調校 5.1 倍 + Vulkan GPU

**問題**：使用者回報本機 Whisper 的逐字稿「幾分鐘都出不來」（#6）。

**分析**：whisper.cpp 的預設參數是為離線轉錄設計的：
- 每段都編碼完整的 30 秒視窗，3 秒的一句話成本和 30 秒一樣。
- 信心低時會用更高溫度重新解碼，最多 6 次。
- 語音一段一段排隊，一旦落後就越積越多。

**第一步：參數（ADR 0007）**
- `audio_ctx` 依語音長度設定：實際長度加 1 秒緩衝，最少約 10 秒視窗，避免重複輸出（`audio_ctx_for`，`overlay-core/src/whisper.rs`）。
- 關閉溫度重試，設 `single_segment`、`no_timestamps`，開 flash attention。
- 落後時把排隊的語音合併成一次辨識（最長 15 秒）。
- **CI 速度比較測試**：同一段語音用預設參數和實際參數各跑一次，實際參數必須比較快，倍數寫進 CI 摘要。結果是快 **5.1 倍**。

**第二步：GPU（ADR 0009）**
- 選 Vulkan 而不是 CUDA：NVIDIA、AMD、Intel 內顯的 Windows 驅動都內建 Vulkan，使用者不用另裝 runtime。
- 沒有 GPU 時，ggml 的 Vulkan 後端會註冊失敗並被略過，自動改用 CPU。CI 機器沒有 GPU，所以 CI 測試其實就在驗證這條退回路徑。
- 「對方優先」排程（`overlay-core/src/stt_queue.rs` 的 `PriorityGate`）：對方的語音在排隊時，麥克風的辨識先等，只保留最新 15 秒。
- PR 12 審查發現一個競態：停止後馬上重新開始時，上一輪的 worker 會影響新一輪的計數器。修法是把計數器移到「每次聆聽」的範圍。

**第三步：可攜性（ADR 0006）**：whisper.cpp 預設用建置機器的所有指令集。CI 機器有 AVX-512，建出來的程式在使用者的 CPU 上直接 `STATUS_ILLEGAL_INSTRUCTION`。改成 `GGML_NATIVE=OFF`，以 AVX2/FMA 為基準。

**取捨與誠實**
- GPU 加速的倍數**未實測**：CI 沒有 GPU，要在使用者電腦上人工驗收。
- 安裝檔自帶 `vulkan-1.dll`，違反 Khronos「應用程式不要自帶 loader」的建議。換來的是沒有 Vulkan 驅動的電腦也能開啟程式。更好的 `/DELAYLOAD` 方案列為後續改進。

**面試一句話**：「我先量測找出預設參數不適合即時場景，用 CI 速度測試鎖住 5.1 倍的改善，再用 Vulkan 加 GPU，並確保沒有 GPU 時程式照樣能用。」

## 4. 兩個語音辨識引擎，一個介面

- Deepgram（雲端串流、延遲最低）和本機 Whisper（免費、聲音不離開電腦）都實作同一個 `SttEvent` 介面，UI 和自動回答不知道背後是哪一個（ADR 0003）。
- Deepgram 用戶端（`overlay-core/src/deepgram.rs`）：
  - 斷線時以 1s、2s、4s… 指數退避重連，上限 30 秒。
  - 收到 401 就停止重試，並顯示金鑰錯誤。
  - 沒有聲音時送 `KeepAlive`，避免被伺服器斷線。
  - 停止時送 `CloseStream`，收齊最後的結果。
  - 金鑰放在標頭，不放在網址。
- 支援 HTTP Proxy：自己實作 `CONNECT` 通道，TLS 在通道內端對端建立（`overlay-core/src/net.rs`）。
- **怎麼證明**：整合測試在本機啟動假的 WebSocket 伺服器和 CONNECT Proxy，模擬斷線、401 和 KeepAlive。

## 5. 自動回答的時機判斷

**問題**：要在「對方問完問題、停頓了」的那一刻自動回答。太早會打斷對方，太晚就沒用了；寒暄也不能觸發。

**怎麼解**（`src/autoAnswer.ts`）
- **問句判斷**：中英文規則各一套。
  - 中文：疑問詞、句尾的「嗎」「呢」、「介紹一下」這類請求句。
  - 英文：疑問詞開頭、「tell me」「walk me through」這類句型。
- **排除**：寒暄和確認收音（「聽得到嗎」「Can you hear me」）、自我介紹開場（「我先介紹一下」）、還沒說完（「我補充一下」）。
- **時機**：對方的最後一段話定稿後，等一段可設定的停頓（預設 1.2 秒）。等待中對方又開口就重新計時；我自己開始說話就取消。5 秒內連問的第二題併成同一個回答；自動回答不會打斷使用者手動要求的回答。
- **為什麼用規則而不是 LLM**：判斷每秒都在跑，呼叫 LLM 會增加延遲和費用。規則可以在本機零延遲執行，也能完全測試。規則拿不準的少數句子（286 句裡 11 句）可以選擇再問一次小模型，最多等 1.2 秒，逾時照規則走；預設關閉，正確率還沒用真實模型量過（ADR 0013）。

**怎麼證明**
- 分得出在問誰：用名字、稱呼和句型規則判斷「Alice，你那邊怎麼看？」不是在問使用者（`src/addressee.ts`），全部在本機判斷。
- 286 句自己寫的標註例句分六類（`tests/data/autoAnswerCases.ts`），CI 摘要列出每一類的正確率，整體低於 95% 或「問別人」低於 90% 就失敗。
- **怎麼看這個正確率**：規則看著例句調過，所以 CI 上的數字是防止退步用的，不是實戰正確率。規則寫好後另外寫了 56 句新的（`FRESH`），第一次判斷對 43 句（77%），錯最多的是寒暄（8 句對 2 句）；之後才修規則。真實會議的正確率要靠實際使用累積。
- 計時邏輯用假時鐘測試。
- 實戰誤觸發率要在實機驗收時量測（PRD 指標 M2）。

## 6. 在 Windows 上跑完整 CI，安裝後自我檢查

每個 PR 在 `windows-latest` 上平行跑這些工作（`.github/workflows/ci.yml`）：

| 工作 | 內容 |
|---|---|
| frontend | 型別檢查、vitest（jsdom）、Vite 建置 |
| rust-lint | `cargo fmt --check`、`clippy -D warnings`（含 Vulkan 版） |
| rust-test | 單元與整合測試，含真的 Whisper 模型端到端與速度比較；固定 SHA-256 的模型下載測試（需網路） |
| coverage | 前端（vitest）與 Rust 核心（cargo llvm-cov）的覆蓋率寫進執行摘要，低於 `scripts/coverage-minimum.json` 就失敗 |
| package | 打包 NSIS 安裝檔、**靜默安裝**、啟動安裝好的程式做冒煙測試（快捷鍵註冊、工具視窗樣式、防截圖、Vulkan loader 與授權檔在安裝目錄） |

- 可測試性是架構決定的：邏輯放在不依賴 Tauri 的 `overlay-core` crate（Linux 也能跑測試）或純 TS 模組；前端透過 `Backend` 介面和 Rust 溝通，測試時換成假的實作。
- 2026-12-06 計數：前端 137 個測試（vitest 回報），Rust 94 個測試函式（以 `#[test]` 計，含只在 Windows 跑的）。數字會隨開發增加，面試前用「數字來源」的指令重新計數。
- 發佈：在 `main` 推版本標籤，或手動觸發 Release workflow。它會檢查三個檔案的版本號一致、CHANGELOG 有這一版的內容、commit 在 `main` 上，然後建置、跑冒煙測試、建立 GitHub Release 並附上 SHA-256。

## 7. 安全與隱私

細節見[威脅模型](architecture/THREAT-MODEL.md)（STRIDE T1–T13）。

- **金鑰**：存在 Windows 認證管理員，只有 `secrets.rs` 會碰；有測試確認設定檔不含金鑰（ADR 0004）。
- **模型輸出不可信**：一律經過 DOMPurify；CSP 只允許連到 `api.anthropic.com`。威脅模型也誠實寫出 CSP 擋不住的剩餘風險：注入的腳本仍可經由 Anthropic API 把資料送出。
- **連到服務的連線一律 TLS**：到 Claude、Deepgram、Hugging Face 都加密，程式拒絕連到非本機的未加密網址。設定 HTTP Proxy 時只做 CONNECT 通道，TLS 端對端建立；到 Proxy 本身的那一段（含 Proxy 帳密）不加密，見 #28。Whisper 模型用固定的 SHA-256 驗證。
- **不蒐集遙測、不錄音，日誌只存本機且不記內容**：選本機 Whisper 時，聲音完全不離開電腦。
- 審查中發現 Proxy 密碼以明文存在設定檔，已開 Issue #28 追蹤，沒有略過不提。

## 8. 工程流程

- 需求用 Issue 寫驗收標準，SPEC 的每條需求都標明怎麼驗證（[自動] / [人工] / [程式審查]）。
- 開發前期的各角色文件：[PRD](product/PRD-v0.3.0.md)、[UX](design/UX.md)、[架構](architecture/ARCHITECTURE.md)、[測試策略](qa/TEST-STRATEGY.md)、[RACI](TEAM.md)。
- 難以回頭的決定都寫成 ADR（`docs/adr/`），每份都記錄考慮過的選項和代價。
- 修 bug 先寫一個會失敗的測試；PR 作者和審查者必須是不同的人（在這個專案裡是不同的 AI agent）。使用者在實機驗收後簽核。

## 連線預熱與提示快取（#67）

- 開始聆聽就先建立到 Anthropic 的連線（查一次模型資訊，不花 token），第一題不用等 DNS、TCP、TLS。
- 快取只認「從頭開始逐字相同」的內容，所以請求照變動頻率排：系統提示與背景資料 → 較早的逐字稿 → 之前的問答 → 最新的逐字稿與問題。逐字稿切成不再改變的段落，新的只往後加。`tests/usage.test.ts` 直接比對前後兩次請求，確認快取前綴逐字相同。
- 改動前後的延遲（對方說完 → 第一個字的 p50 / p95）**還沒有實機數字**，不要引用。量測方法：同一台電腦、同樣的模型與 effort，改動前後的版本各聽同一段面試錄音、自動回答至少 20 題，設定頁「診斷：延遲、用量與日誌」複製 JSON，比較 `summary.firstToken` 與 `summary.total`，並用 `usage.meeting.cacheHits` 確認快取有命中。

## 常見追問與回答

| 面試官可能問 | 回答重點 |
|---|---|
| 為什麼選 Tauri 不選 Electron？ | 用系統內建的 WebView2，安裝檔和記憶體小很多（實測安裝檔約 8.8 MB，含 Whisper 與 Vulkan；Electron 光 Chromium 就 80 MB 以上）；Rust 適合寫音訊與系統 API；需要 Win32 呼叫時可以直接用（ADR 0001）。 |
| 為什麼從 webview 呼叫 Claude，金鑰不會外洩嗎？ | 官方 SDK 的串流與錯誤處理是現成的；這是使用者自己的金鑰、跑在自己的電腦上。CSP 加 DOMPurify 是防線，剩餘風險寫在威脅模型（ADR 0005）。 |
| 延遲怎麼控制？ | 串流 STT、停頓計時在本機、截圖只在超過 2576 px / 4784 視覺 token 時才縮、Opus 預設 effort low、答案第一行就是重點。 |
| 最難的 bug 是什麼？ | 可以講 AVX-512 建置在使用者 CPU 上當掉（ADR 0006），或停止後馬上重新開始的計數器競態（ADR 0009）。兩個都是「CI 綠燈但實機出錯」，之後都補上了防護。 |
| 如果重做會改什麼？ | `app.ts` 太大，要拆模組；Vulkan 改成 delay-load；自動回答加標註資料的實戰評估。 |
| 測試怎麼測 UI？ | 純邏輯抽成模組做單元測試；DOM 行為用 jsdom 加假的 Backend；CI 截圖測試只驗證系統層級的行為；真正的觀感留給人工驗收清單。 |

## 數字來源

每個數字都可以追溯，面試前若程式有變，照這張表重新確認。

| 數字 | 來源 |
|---|---|
| Whisper 實際參數比預設快 5.1 倍 | [ADR 0009](adr/0009-whisper-gpu-vulkan.md) 背景段；測試 `live_params_are_faster_than_defaults`（`src-tauri/crates/overlay-core/tests/whisper_e2e.rs`），每次 CI 把倍數寫進 rust-test 工作的執行摘要（PR #5 合併時量到 5.1 倍） |
| 防截圖判定門檻：受保護 vs 隱藏平均差 < 4，關閉保護 vs 隱藏差距再多 8 以上 | `src-tauri/src/smoke.rs` 的 `verify_capture_exclusion` |
| 286 句標註例句、門檻 95% / 90% | `tests/data/autoAnswerCases.ts`；`tests/autoAnswer.test.ts` 的「reaches the accuracy targets on the labelled set」，每次 CI 把各類正確率寫進 frontend 工作的執行摘要 |
| 新例句第一次判斷 43 / 56 | 2026-12-22 開發 #66 時量測；規則之後依這些句子修過，所以現在重跑會比較高 |
| 前端 137 個測試、Rust 94 個測試函式 | 2026-12-06 在 `main`（`7190226`）上：`npx vitest run` 回報 137 passed；`grep -rn "#\[test\]\|#\[tokio::test\]" src-tauri \| wc -l` 為 94（app crate 的測試只能在 Windows 執行，所以用屬性計數） |
| 重連退避 1s→30s、停頓 1.2 秒、冷卻 5 秒 | `overlay-core/src/deepgram.rs` 的 `Backoff`；SPEC F4a.5、F8.2、F8.4 |
| 截圖長邊 ≤ 2576 px、≤ 4784 視覺 token | SPEC F5.3；`overlay-core/src/vision.rs` |
| 安裝檔約 8.8 MB | CI `installer` artifact（壓縮後）在 `main` 上的大小，2026-12-06 量測（8,776,425 bytes；含 Whisper、Vulkan loader；不含模型）。ADR 0001 做決定時估計 3–5 MB、Electron 80 MB 以上 |
