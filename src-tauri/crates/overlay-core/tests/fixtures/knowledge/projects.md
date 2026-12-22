# 專案經歷（虛構資料，測試用）

## 結帳系統延遲優化
我在一家虛構的電商公司負責結帳服務。原本 p95 延遲是 800 毫秒，黑色星期五時會逾時。
我把同步呼叫的優惠券檢查改成平行，並用 Redis 快取商品價格，p95 降到 210 毫秒，轉換率提高 3%。

## 訊息佇列遷移
把 RabbitMQ 換成 Kafka。為了不漏訂單，做了三週的雙寫，並用 idempotency key 避免重複扣款。
每天處理大約一千兩百萬筆事件，consumer lag 維持在五秒以內。

## 搜尋功能重寫
商品搜尋從 SQL LIKE 改成 Elasticsearch，加入中文斷詞與同義詞。零結果的查詢從 18% 降到 6%。

## 資料庫分片
訂單資料表超過五億筆，我們依照使用者編號做 sharding，分成 16 個分片。
最難的是跨分片的報表，最後改成把資料同步到 BigQuery 再查。

## 監控與告警
導入 Prometheus 和 Grafana，把沒人處理的告警從每週 300 則減到 40 則，並寫了 on-call 手冊。

## 前端效能
React 頁面首次載入從 4.2 秒降到 1.6 秒：code splitting、圖片改 WebP、移除沒用到的套件。

## CI/CD pipeline
Moved builds from Jenkins to GitHub Actions. Build time went from 25 minutes to 7 by caching dependencies and running tests in parallel. Deployments use canary releases with automatic rollback.

## 資安事件處理
有一次 API 金鑰被提交到公開的儲存庫。我在 20 分鐘內撤銷金鑰、檢查存取紀錄，之後加上 pre-commit 掃描。
