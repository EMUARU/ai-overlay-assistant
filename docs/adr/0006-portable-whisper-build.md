# ADR 0006：whisper.cpp 以可攜的 AVX2 指令集建置

- 狀態：已採用
- 日期：2026-12-05

## 背景

whisper.cpp 預設 `GGML_NATIVE=ON`，會用建置機器 CPU 的所有指令集（例如 AVX-512）。
CI 機器上建出來的程式，在使用者沒有那些指令的 CPU 上會直接當掉（`STATUS_ILLEGAL_INSTRUCTION`），
CI 的測試也曾因此失敗。

## 決定

在 `src-tauri/.cargo/config.toml` 設 `GGML_NATIVE=OFF`，以 AVX2 / FMA 為基準建置
（2013 年以後的主流 CPU 都有），並更換 CI 快取鍵避免沿用舊的建置結果。

## 後果

- 安裝檔可以在任何近十年的 x86-64 電腦上執行。
- 在支援 AVX-512 的 CPU 上會稍慢一點，換取不會當機。
