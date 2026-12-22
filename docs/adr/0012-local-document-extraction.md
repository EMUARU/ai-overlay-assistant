# ADR 0012：履歷 / 職缺在本機用純 Rust 函式庫抽文字（pdf-extract + zip + quick-xml）

- 狀態：已採用
- 日期：2026-12-07
- 相關：#16、威脅模型 T4 / T10 / T11

## 背景

#16 要讓使用者匯入履歷與職缺說明（PDF、Word .docx、TXT、MD），抽出文字放進背景資料。
威脅模型要求：檔案只在本機處理（T10）、惡意或超大檔案不能讓程式當掉或吃光記憶體（T11），
並且在開工前為 PDF 函式庫寫 ADR。台灣使用者的履歷多半是中文，由 Word、Google 文件或 104 匯出，
PDF 裡常是 CID 字型（Identity-H），要靠 ToUnicode 對照表才讀得出中文。

## 考慮過的選項

1. **pdf-extract（Rust，MIT，建在 lopdf 上）**：純 Rust、不用額外的 DLL，處理 CID 字型與 ToUnicode；
   放在 `overlay-core` 可以在 Linux 上直接測。缺點：版面複雜的 PDF 段落順序可能不理想，
   遇到少見格式可能 panic（要自己接住）。
2. **PDFium（Google，C++，BSD）**：抽字品質最好。缺點：要隨安裝檔附一個約 5 MB 的 DLL，
   多一個要追安全更新的 C++ 解析器，也要多一份第三方授權聲明。
3. **pdf.js 在 webview 裡跑（Mozilla，Apache-2.0）**：品質好、瀏覽器沙箱。缺點：中文要另外打包 CMap
   檔（約 1.5 MB）與 worker，jsdom 測試不好跑；解析器也會和其他檔案解析邏輯分在兩邊。
4. **只用 lopdf 的 `extract_text`**：依賴最少，但對字型編碼的處理比 pdf-extract 弱，中文履歷容易讀成亂碼。

Word 檔：.docx 是 zip 裡的 XML，用 `zip`（只開 deflate 解壓、純 Rust 的 zlib-rs）加 `quick-xml`
讀 `word/document.xml` 就夠，不需要完整的 docx 函式庫。TXT / MD 用 `encoding_rs` 處理 UTF-8、UTF-16 與 Big5。

## 決定

選 1：`overlay_core::document` 用 pdf-extract 抽 PDF、zip + quick-xml 抽 Word、encoding_rs 讀文字檔。
前端用 `<input type="file">` 讀檔，位元組以 Tauri 的原始請求內容（不是 JSON 數字陣列）傳給 `extract_document`。

防護：
- 檔案超過 20 MB 不解析；`word/document.xml` 解壓後超過 30 MB 視為無效（防 zip 炸彈）。
- 解析在 `spawn_blocking` 背景執行緒；PDF 解析包在 `catch_unwind`，panic 轉成「檔案讀不出來」。
- 抽出的文字最多 20,000 字；每頁可讀文字少於 10 個字判定為掃描 PDF 並提示（不做 OCR）。
- 沒有任何網路呼叫；文字只放進背景資料欄位，使用者按「儲存」才存。

## 後果

- 不增加安裝檔裡的 DLL。新增的函式庫都是寬鬆授權（MIT、MIT/Apache-2.0、Zlib；encoding_rs 另含 BSD-3-Clause 資料），發佈前要列進第三方授權聲明（#57）。
- 測試用 repo 內的範例檔（Word、LibreOffice 與 Chromium 產生的 PDF、掃描 PDF、Big5 文字檔，全是虛構資料）；
  真實履歷只在人工驗收時用，不提交。
- PDF 內部壓縮串流本身仍可能很大（PDF 炸彈），20 MB 上限只限制原始檔；若實際遇到再加解壓上限。
- 抽字品質不好時，使用者可以直接修改或改匯入 Word 檔；若常見履歷來源（104、CakeResume）讀不好，再評估 PDFium。
- 背景資料整份會送給 Claude（這就是匯入的目的），與手動貼上相同；只送片段的設計屬於知識庫 #22。
