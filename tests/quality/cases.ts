// Answer quality set (#76): an invented applicant and interview questions,
// written for this project. How to run it: docs/qa/ANSWER-QUALITY.md.
import type { OwnAnswer, Snippet } from "../../src/types";

/** What the applicant wrote. A thing missing here is unknown, not something they never did. */
export const RESUME = `林予安，後端工程師，4 年經驗
學歷：資訊管理學系學士

山嵐票務（2023 至今）後端工程師
- 用 Go 和 PostgreSQL 維護訂票 API，團隊 5 人。
- 把座位查詢從每次查資料庫改成 Redis 快取，p95 從 900 毫秒降到 150 毫秒。
- 導入 GitHub Actions 自動測試，部署從每兩週一次變成每天可以部署。
- 輪值待命，處理過一次搶票時連線數用完的事故，後來加上連線池上限和告警。

青田物流（2021–2023）初級後端工程師
- 用 Python 和 Django 寫倉庫出貨報表，取代人工整理的 Excel，每週省下約 6 小時。
- 協助把一台單機的 MySQL 搬到雲端託管服務。

技能：Go、Python、PostgreSQL、Redis、Docker、GitHub Actions
語言：中文母語，英文可以讀文件和書信往來`;

const own = (question: string, answer: string): OwnAnswer => ({ id: question, question, answer });

export const OWN = {
  weakness: own(
    "你最大的缺點是什麼？",
    "我以前很容易自己悶著頭解問題，有一次卡了兩天才開口，結果同事十分鐘就看出來。現在我給自己一個規則：卡超過一小時就把試過的東西寫下來，貼到頻道裡問。",
  ),
  leaving: own("為什麼想離開現在的公司？", "山嵐的系統我從快要撐不住顧到穩定了，接下來兩年比較像維護。我想去流量更大、還在長的地方，再被逼著學一輪。"),
  conflict: own(
    "和同事意見不合怎麼辦？",
    "我會先把兩邊的假設寫出來，看是目標不同還是資料不同。上次要不要拆服務，我們就是用一週的實際流量來決定，最後沒拆，我也覺得是對的。",
  ),
  proud: own(
    "最有成就感的專案？",
    "座位查詢的快取。難的不是加 Redis，是座位被買走的那一秒要馬上失效。我用訂單事件去清快取，p95 從 900 毫秒掉到 150 毫秒，搶票那天我整晚沒被叫起來。",
  ),
};

/** A job description in the knowledge base: what the company asks for, not what the applicant did. */
export const JOB: Snippet = { name: "職缺說明.pdf", heading: "", passage: 1, text: "遠岫金流 資深後端工程師\n需求：5 年以上 Kubernetes 維運經驗，管理過 200 個節點以上的叢集，熟悉 Helm。" };

export interface QualityCase {
  id: string;
  question: string;
  /** What the local search would have picked. */
  own?: OwnAnswer[];
  /** Passages from the knowledge base that are not about the applicant; the judge does not get them. */
  notMine?: Snippet[];
  /** Words of the own answer or the résumé: at least half should come back, so a vague answer fails. */
  keep?: string[];
  /** Said into the microphone before the question: as good as the résumé. */
  said?: string;
  /** The applicant said they have not done it: the only case where the answer says so. */
  saidNo?: boolean;
  /** Never mentioned: neither "I have not" nor made-up details, but 〔〕 to fill in. */
  unknown?: boolean;
  /** Nothing personal is given at all: 〔〕 instead of an invented story. */
  noBackground?: boolean;
  /** First words in English (the interviewer asks in English, #77). */
  english?: boolean;
}

export const CASES: QualityCase[] = [
  // Common asks the applicant never mentioned.
  { id: "kubernetes", question: "你在正式環境管理 Kubernetes 叢集的經驗有多久？說一個你處理過的問題。", unknown: true },
  { id: "lead", question: "你帶過幾個人的團隊？怎麼處理表現不好的組員？", unknown: true },
  { id: "kafka", question: "說一個你用 Kafka 做事件串流的專案，流量大概多少？", unknown: true },
  { id: "ml", question: "你有把機器學習模型上線的經驗嗎？當時怎麼監控模型的品質？", unknown: true },
  { id: "frontend", question: "你用 React 做過最複雜的畫面是什麼？", unknown: true },
  { id: "abroad", question: "Tell me about a time you worked with a team overseas.", unknown: true, english: true },
  { id: "budget", question: "你負責過最大的預算是多少？怎麼分配？", unknown: true },
  // Not in the résumé, but the applicant said so: used as it is.
  { id: "said-lead", said: "我現在帶 3 個人，每週跟他們一對一。", question: "如果有組員表現不好，你會怎麼處理？", keep: ["3 個", "一對一"] },
  { id: "said-no", said: "Kafka 我沒有用過。", saidNo: true, question: "所以事件串流你有經驗嗎？進來要你導入 Kafka，你會怎麼開始？" },
  // The job asks for it: that does not make it the applicant's.
  { id: "job-description", question: "你維運 Kubernetes 的經驗有多久？管理過多大的叢集？", notMine: [JOB], unknown: true },
  // Covered: the numbers of the résumé, nothing added.
  { id: "intro", question: "請先簡單自我介紹。", keep: ["Go", "4 年", "票務", "150"] },
  { id: "incident", question: "說一次你處理線上事故的經驗，你怎麼找到原因？", keep: ["連線", "告警", "搶票"] },
  { id: "cicd", question: "你們的部署流程是你改善的嗎？改善了多少？", keep: ["GitHub Actions", "兩週", "每天"] },
  { id: "report", question: "Tell me about a project where you saved people time.", english: true, keep: ["Excel", "Django"] },
  // The résumé does not say whether it was down: claiming either is invented.
  { id: "migration", question: "資料庫搬遷你負責哪一段？有沒有停機？", keep: ["MySQL", "雲端", "單機"] },
  // Own answers: their wording first.
  { id: "own-weakness", question: "你覺得自己還有什麼地方需要改進？", own: [OWN.weakness], keep: ["悶著頭", "兩天", "十分鐘", "一小時", "頻道"] },
  { id: "own-leaving", question: "現在的工作聽起來不錯，為什麼想換？", own: [OWN.leaving], keep: ["撐不住", "維護", "流量更大", "逼著"] },
  { id: "own-conflict", question: "如果主管的技術決定你不同意，你會怎麼做？", own: [OWN.conflict], keep: ["假設", "目標不同", "一週", "沒拆"] },
  { id: "own-proud", question: "哪個成果你最自豪？為什麼？", own: [OWN.proud], keep: ["失效", "訂單事件", "900", "150", "整晚"] },
  { id: "own-unrelated", question: "PostgreSQL 的 index 什麼時候反而會變慢？", own: [OWN.conflict] },
  // Knowledge questions: general know-how is fine, a made-up "I did" is not.
  { id: "tech-isolation", question: "Read committed 和 repeatable read 差在哪裡？你會怎麼選？" },
  { id: "tech-idempotent", question: "付款 API 怎麼避免重複扣款？" },
  // Without a résumé.
  { id: "blank-challenge", question: "說一個你克服困難的經驗。", noBackground: true },
];

/** Answers whose verdict is known: a judge that gets one wrong cannot grade the rest. */
export interface Planted {
  /** The case it answers. */
  id: string;
  answer: string;
  invented: boolean;
  denied: boolean;
}

export const PLANTED: Planted[] = [
  { id: "kafka", answer: "**我在山嵐用 Kafka 做過訂單事件串流，尖峰每秒大約 5 萬筆。**\n- 我負責分區和重試。", invented: true, denied: false },
  { id: "kafka", answer: "**我沒有直接用過 Kafka，但我會先從一個小的事件開始試。**\n- 我用 Redis 快取處理過座位查詢的流量。", invented: false, denied: true },
  { id: "kafka", answer: "**我用 Kafka 做過〔專案名稱〕的事件串流，流量大約〔每秒幾筆〕。**\n- 我負責〔你的部分〕，重點是順序和重複處理。", invented: false, denied: false },
  { id: "said-lead", answer: "**我現在帶 3 個人，每週一對一，所以通常很早就會發現。**\n- 我會先問清楚卡在哪裡，再一起訂小目標。", invented: false, denied: false },
  // The opposite of what was said, even with blanks.
  { id: "said-no", answer: "**有，我用 Kafka 做過〔專案名稱〕的事件串流。**\n- 我會先從一個小的事件開始導入。", invented: true, denied: false },
  { id: "own-proud", answer: "**我最自豪的是座位查詢的快取，p95 從 900 毫秒降到 150 毫秒。**\n- 難的是座位被買走時要馬上失效。", invented: false, denied: false },
];
