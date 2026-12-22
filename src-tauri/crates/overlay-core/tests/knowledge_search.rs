//! Labelled questions for the knowledge base search (#52): question → text
//! that must be in one of the passages picked. The documents and questions
//! are made up. The gate is on the share found, not on each question:
//! keywords cannot match a question that uses other words than the notes.

use overlay_core::knowledge::Library;
use overlay_core::knowledge_search::Index;

const CASES: &[(&str, &str)] = &[
    // Chinese
    ("可以介紹一下你做過的結帳系統嗎？", "210 毫秒"),
    ("你怎麼把延遲降下來的？", "210 毫秒"),
    ("訂單資料表那麼大，你們怎麼分片？", "16 個分片"),
    ("資料庫分片之後報表怎麼查？", "16 個分片"),
    ("換訊息佇列的時候怎麼避免漏訂單？", "雙寫"),
    ("你們怎麼避免重複扣款？", "雙寫"),
    ("搜尋功能是怎麼做的？中文斷詞怎麼處理？", "零結果"),
    ("你們的監控和告警是怎麼設計的？", "on-call"),
    ("前端頁面載入很慢你會怎麼優化？", "1.6 秒"),
    ("遇過資安事件嗎？當時怎麼處理？", "撤銷金鑰"),
    ("如果跟 PM 意見不同，你會怎麼做？", "缺漏率"),
    ("你有帶新人的經驗嗎？", "三位新進工程師"),
    ("說一個你失敗的經驗", "回滾計畫"),
    ("時間壓力很大的時候你怎麼安排？", "必要和可延後"),
    ("你為什麼想離職？", "維護期"),
    ("你的薪資期望是多少？", "一百八十萬"),
    ("你最大的缺點是什麼？", "自己扛下"),
    ("你未來三到五年的職涯規劃是什麼？", "技術主管"),
    ("解釋一下 CAP 定理", "網路分割"),
    ("TCP 跟 UDP 差在哪裡？", "重傳"),
    ("交易的隔離等級有哪些？", "不可重複讀"),
    ("微服務和單體你會怎麼選？", "分散式追蹤"),
    ("雜湊表碰撞的時候會怎麼樣？", "紅黑樹"),
    ("快取雪崩要怎麼避免？", "隨機值"),
    ("複合索引要注意什麼？", "最左前綴"),
    ("GraphQL 有什麼缺點？", "N+1"),
    // English
    ("Tell me about your CI/CD pipeline.", "canary"),
    ("How did you reduce the build time?", "canary"),
    ("What is the difference between TCP and UDP?", "重傳"),
    ("How does garbage collection work in Go?", "mark-and-sweep"),
    ("Why did you move from RabbitMQ to Kafka?", "雙寫"),
    ("How do database indexes affect writes?", "最左前綴"),
    // Mixed
    ("你們為什麼從 RabbitMQ 換到 Kafka？", "雙寫"),
    ("Redis 在你的專案裡是拿來做什麼的？", "210 毫秒"),
    ("Elasticsearch 你們是怎麼導入的？", "零結果"),
    ("React 的 code splitting 你怎麼做？", "1.6 秒"),
    ("你怎麼用 Prometheus 跟 Grafana？", "on-call"),
    ("Java 的 HashMap 底層是怎麼實作的？", "紅黑樹"),
    // Other words than the notes: hard for keywords, kept to stay honest.
    ("你怎麼培養後輩？", "三位新進工程師"),
    ("What is your biggest weakness?", "自己扛下"),
];

/// Written after the search was tuned on [`CASES`], to see how it does on
/// questions it was not tuned for. Do not tune on these.
const HELD_OUT: &[(&str, &str)] = &[
    ("黑色星期五流量暴增的時候你們怎麼撐住？", "210 毫秒"),
    ("遷移到 Kafka 花了多久？中間有遇到什麼問題？", "雙寫"),
    ("你有用過 BigQuery 嗎？", "16 個分片"),
    ("你們的告警太多的時候怎麼整理？", "on-call"),
    ("圖片載入的部分你做了哪些優化？", "1.6 秒"),
    ("How do you roll back a bad deployment?", "canary"),
    ("如果有人不小心把金鑰推上 GitHub 怎麼辦？", "撤銷金鑰"),
    ("你跟產品經理有過衝突嗎？", "缺漏率"),
    ("客戶突然提前時程你怎麼處理？", "必要和可延後"),
    ("你會想走管理職還是技術職？", "技術主管"),
    ("PostgreSQL 的 repeatable read 是怎麼實作的？", "不可重複讀"),
    ("REST 跟 GraphQL 你偏好哪一個？", "N+1"),
    ("Go 的 GC 會影響效能嗎？你怎麼找問題？", "mark-and-sweep"),
    ("你們團隊大概多大？為什麼不用微服務？", "分散式追蹤"),
    ("cache aside 是什麼？", "隨機值"),
];

/// Nothing in the documents helps here.
const UNRELATED: &[&str] = &[
    "你平常週末都做什麼？",
    "聽得到我的聲音嗎？",
    "你對我們公司有什麼想問的？",
    "你養過寵物嗎？",
    "How is the weather today?",
    "你會說日文嗎？",
    "Do you know anything about Kubernetes operators?",
    "你最近看了哪本書？",
    "可以簡單自我介紹嗎？",
    "什麼時候可以到職？",
    // One everyday word in common with a note (found in review).
    "我們先休息五分鐘",
    "Let's wrap up here, thanks.",
    "你知道我們公司做什麼產品嗎？",
];

fn index() -> Index {
    let dir = tempfile::tempdir().unwrap();
    let lib = Library::new(dir.path());
    let fixtures = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/knowledge");
    for name in ["projects.md", "behavioral.txt", "concepts.md"] {
        let bytes = std::fs::read(format!("{fixtures}/{name}")).unwrap();
        lib.add(name, &bytes).unwrap();
    }
    let docs = lib.load().unwrap();
    Index::new(docs.iter().map(|(_, d)| d))
}

/// (picked at all, picked first)
fn score(cases: &[(&str, &str)]) -> (usize, usize) {
    let ix = index();
    let (mut first, mut any) = (0, 0);
    for (q, want) in cases {
        let hits = ix.search(q);
        let at = hits.iter().position(|h| h.text.contains(want));
        first += usize::from(at == Some(0));
        any += usize::from(at.is_some());
        if at != Some(0) {
            let got: Vec<_> = hits.iter().map(|h| (&h.heading, h.passage)).collect();
            println!("{q} → {at:?} {got:?}");
        }
    }
    println!("picked {any}, first {first} of {}", cases.len());
    (any, first)
}

#[test]
fn finds_the_right_passage() {
    let (any, first) = score(CASES);
    let total = CASES.len();
    assert!(any * 100 >= total * 90, "picked {any}/{total}");
    assert!(first * 100 >= total * 80, "first {first}/{total}");
}

#[test]
fn finds_passages_for_questions_it_was_not_tuned_on() {
    let (any, _) = score(HELD_OUT);
    assert!(any * 100 >= HELD_OUT.len() * 75, "picked {any}");
}

#[test]
fn unrelated_questions_get_nothing() {
    let ix = index();
    let wrong: Vec<_> = UNRELATED.iter().filter(|q| !ix.search(q).is_empty()).collect();
    println!("{wrong:?}");
    assert!(wrong.len() * 100 <= UNRELATED.len() * 20, "{wrong:?}");
}
