# 技術概念（自己的說法，測試用）

## 索引
B-tree index speeds up reads but slows writes. 複合索引要照最左前綴的順序查詢才用得到。

## 交易隔離等級
Read committed 會有不可重複讀；repeatable read 在 PostgreSQL 用快照；serializable 最安全但衝突時要重試。

## CAP 定理
網路分割時只能在一致性和可用性之間選一個。付款選一致性，商品瀏覽選可用性。

## TCP 和 UDP
TCP 有連線、重傳和順序保證；UDP 沒有，但延遲低，適合語音和遊戲。

## Garbage collection
Go uses a concurrent mark-and-sweep collector. Pauses are short, but allocation-heavy code still costs CPU. 我用 pprof 找出配置最多的函式。

## 微服務與單體
單體容易開發與除錯；微服務讓團隊各自部署，但多了網路失敗、分散式追蹤和版本相容的問題。十人以下的團隊我會先選單體。

## REST 與 GraphQL
REST 好快取、好除錯；GraphQL 讓前端自己決定欄位，但要防止查詢過深和 N+1。

## 雜湊表
平均 O(1) 查詢，碰撞多時退化。Java 的 HashMap 在桶子太長時會改成紅黑樹。

## 快取失效
常見做法是 cache aside 加上過期時間。熱門的鍵同時過期會造成雪崩，所以過期時間加上隨機值。
