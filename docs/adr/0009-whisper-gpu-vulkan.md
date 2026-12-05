# ADR 0009：Whisper 以 Vulkan 用 GPU 加速，並附帶 Vulkan loader

- 狀態：已採用
- 日期：2026-12-06

## 背景

ADR 0007 的參數調整在 CI 上讓辨識快了 5.1 倍，但使用者的電腦用 small 模型仍然跟不上即時語音
（#6）。CPU 能做的已經不多，要真正即時需要 GPU。

## 考慮過的選項

1. **CUDA**：NVIDIA 上最快；但只支援 NVIDIA，使用者要另裝 CUDA runtime，安裝檔大很多。
2. **Vulkan**：NVIDIA、AMD、Intel（含內顯）的 Windows 驅動都內建 Vulkan；whisper.cpp 有成熟的 Vulkan 後端。
3. **DirectML / OpenVINO**：whisper.cpp 支援度低或只針對特定硬體。

## 決定

使用 Vulkan（`overlay-core` 的 `vulkan` feature，CI 與安裝檔都用這個 feature 建置）。

- 程式靜態連結 `vulkan-1.dll`（Vulkan loader），沒有這個 DLL 程式會無法啟動，
  所以安裝檔附上 Khronos 的 loader（Apache 2.0，可再散布）。
- 沒有 GPU 或驅動時，loader 找不到裝置，ggml 的 Vulkan 後端註冊失敗並被略過，Whisper 自動用 CPU。
- 設定「用 GPU 加速 Whisper」預設開啟，遇到驅動問題可以關掉。
- 介面顯示 `本機 · GPU` / `本機 · CPU`，滑鼠移上去看顯示卡名稱。

另外：對方（系統聲音）的語音優先辨識，麥克風的辨識在對方有排隊時等待，只保留最新 15 秒；
跟不上時提示直接附「改用 base 模型」「改用 Deepgram」按鈕。

## 後果

- CI 安裝 Vulkan SDK 建置；測試在沒有 GPU 的 CI 機器上跑，等於驗證 CPU 退回路徑。
- 打包工作會靜默安裝真正的安裝檔、確認 `vulkan-1.dll` 在安裝目錄，並執行安裝後的程式做冒煙測試。
- 建置時間增加（編譯 Vulkan shader）；本機開發沒有 Vulkan SDK 時可不加 `--features vulkan`（只用 CPU）。
- CI 沒有 GPU，所以「GPU 真的有變快」只能在使用者電腦上人工驗收。
