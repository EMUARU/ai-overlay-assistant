# Whisper 基準測試

本機 Whisper 各模型的速度、記憶體與準確度（#37）。用程式實際執行的程式碼與參數（ADR 0007）量測。

## 量什麼

| 欄位 | 意思 |
|---|---|
| 即時倍率 | 辨識時間 ÷ 語音長度，越小越快；超過 1 就跟不上說話 |
| 等待 p50 / 最久 | 一句話的聲音交給模型，到整句文字出來的時間。不含停頓偵測的約 0.7 秒 |
| 載入 | 模型從硬碟載入的時間 |
| 記憶體 | 程式用過的主記憶體最大值，不含顯示卡記憶體 |
| 字元錯誤率 CER / 詞錯誤率 WER | 錯、漏、多的字（中文）或詞（英文）÷ 正確字數。不計標點、大小寫、空白、繁簡 |

每段聲音辨識 3 次取中位數（CI 為了省時間只辨識 1 次）；每個模型在自己的程序裡跑，記憶體不會互相影響。

## 測試語音

16 段（中文 8、英文 8），共約 113 秒，不同的人朗讀，來自 Google 的 [FLEURS](https://arxiv.org/abs/2205.12446)（CC BY 4.0）。

限制：
- 朗讀的句子、安靜的環境，比真的會議好認。
- 中文是中國大陸口音，不能代表台灣口音或中英夾雜。
- 數字與拼法不換算：「2」和「two」、「harbor」和「harbour」、「U.S.」和「US」會算成錯字，所以錯誤率比實際看起來高一點。
- 只有 16 段，差幾個百分點不代表真的有差別；適合比較模型與硬體，不適合和別人的數字比。

## 結果

### CI（沒有顯示卡）

RESULT_CI

每次 CI 的 `package` 工作都會重跑 base 模型，寫在執行摘要。

### 顯示卡

還沒有數字。要在有顯示卡、已經下載模型的 Windows 電腦上跑一次：

1. 到最新一次 [CI](https://github.com/EMUARU/ai-overlay-assistant/actions/workflows/ci.yml?query=branch%3Amain) 下載 `whisper-benchmark`，解壓縮。
2. 執行 `run-benchmark.cmd`。它會測每個已經在程式裡下載的模型，CPU 和顯示卡各一次；large-v3-turbo 在 CPU 上要幾分鐘。
3. 結果在同一個資料夾的 `whisper-benchmark.md`。

## 自己重跑

```
cd src-tauri
cargo run --release -p overlay-core --features whisper --example whisper_bench -- --models <放 ggml-*.bin 的資料夾>
```

GPU 版用 `--features vulkan`（需要 Vulkan SDK）。只測一個模型加 `--only base`。
