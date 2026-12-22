// Sentences the auto-answer rules were not tuned on, written by the reviewer
// of PR 88 (#66). Report the score; do not change a rule to fit one of them.
// Default options: { oneOnOne: true } (interview).
export interface HeldOut {
  text: string;
  answer: boolean;
  names?: string[];
  oneOnOne?: boolean;
}

export const HELD_OUT: HeldOut[] = [
  { text: "你在上一份工作最有成就感的專案是哪一個？", answer: true },
  { text: "那你會怎麼設計一個短網址服務", answer: true },
  { text: "Kevin，這週的部署你那邊順利嗎？", answer: false, names: ["小安"] },
  { text: "小安，你覺得這個方案可行嗎？", answer: true, names: ["小安"] },
  { text: "你對加班的看法是什麼", answer: true },
  { text: "為什麼想離開現在的公司", answer: true },
  { text: "我們再看看吧", answer: false },
  { text: "Can you walk me through your last project?", answer: true },
  { text: "I think that's all from my side.", answer: false },
  { text: "Any questions for us?", answer: true },
  { text: "Docker 你熟嗎？", answer: true },
  { text: "Redis 跟 Memcached 差在哪", answer: true },
  { text: "你有什麼問題想問我們的嗎", answer: true },
  { text: "好，那我們今天就先到這裡", answer: false },
  { text: "大家聽得到我的聲音嗎？", answer: false },
  { text: "陳經理，你們那邊的預算確定了嗎？", answer: false, names: ["Andy"] },
  { text: "你期望的薪資大概多少", answer: true },
  { text: "Jason 剛剛提到的那個做法，你怎麼看？", answer: true, names: ["Andy"] },
  { text: "接下來請志明報告一下進度", answer: false, names: ["Andy"] },
  { text: "我想了解一下你在團隊裡的角色", answer: true },
  { text: "你平常怎麼學新技術", answer: true },
  { text: "How would you handle a disagreement with your manager", answer: true },
  { text: "What we're looking for is someone who can lead.", answer: false },
  { text: "Grace 你那邊呢？", answer: false, names: ["Andy"] },
  { text: "那你呢？", answer: true },
  { text: "你可以先自我介紹一下", answer: true },
  { text: "時間差不多了，最後你還有沒有想補充的", answer: true },
  { text: "這部分我們之後會再寄信跟你說明", answer: false },
  { text: "如果系統突然流量暴增十倍，你會先做什麼", answer: true },
  { text: "請問一下 Peter 你那邊測試做完了嗎", answer: false, names: ["Andy"] },
  { text: "Rust 的 ownership 是什麼概念", answer: true },
  { text: "我們有二十幾位工程師，你習慣多大的團隊", answer: true },
  { text: "你大概幾點可以下班", answer: true },
];

/** The review found these wrong and a rule was fixed for them: not held out any more. */
export const FOUND_IN_REVIEW: HeldOut[] = [
  { text: "我們團隊目前用 Kubernetes 跑大概三十幾個服務。", answer: false },
  { text: "這個問題沒有標準答案，你就照你的想法說", answer: true },
  { text: "說一下你處理過最難的 bug", answer: true },
  { text: "你待過十幾個專案，哪個最難", answer: true },
];
