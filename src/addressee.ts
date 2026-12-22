// Who a sentence is addressed to, by name (#66, SPEC F8.1c): "Alice，你那邊
// 怎麼看？" is not a question for the user. Rules only; nothing leaves the PC.

/**
 * "me" one of the user's names is in the sentence · "other" someone else is
 * named · "maybe" something that could be a name · "none" nobody is named.
 */
export type Addressee = "me" | "other" | "maybe" | "none";

/** Common English first names in offices; lower-case. Left out: names of tools people discuss (Ruby, Jasmine). */
const EN_NAMES = new Set(
  ("aaron adam alan albert alex alexander alice allen alvin amanda amber amy andrea andrew andy angel angela anita ann anna anne annie anthony arthur " +
    "ashley austin barbara ben benjamin betty bill bob bobby bonnie brandon brenda brian bruce bryan calvin cathy carl carol caroline catherine charles " +
    "charlie charlotte chloe chris christina christine christopher cindy claire claudia connie crystal cynthia daniel danny dave david dean debbie dennis derek diana " +
    "donald doris dorothy doug dylan eddie edward elaine elizabeth ellen emily emma eric erica ethan eva evan evelyn felix fiona flora francis frank fred " +
    "gary gavin george gina gloria grace greg hannah harry hank heather helen henry howard ian irene iris isaac ivan ivy jack jackie jackson jacob james jamie jane " +
    "janet jason jay jean jeff jeffrey jennifer jenny jeremy jerry jesse jessica jill jim jimmy joan joanna joe joey john johnny jonathan jordan joseph joshua " +
    "joy joyce judy julia julian julie justin karen kate katherine kathy katie kelly ken kenneth kenny kent kevin kim kyle larry laura lauren lawrence leo leon leonard " +
    "leslie lily linda lisa liz louis louise lucas lucy luke lydia mandy marcus margaret maria martin mary mason matt matthew max megan melissa michael michelle mike " +
    "miranda molly monica nancy natalie nathan neil nick nicole nina noah nora oliver olivia oscar pamela patricia patrick paul peggy peter phil philip phoebe " +
    "rachel ralph randy ray raymond rebecca richard rick rita robert robin roger ron ronald rose roy russell ryan sally sam samantha samuel sandra sandy sara sarah " +
    "scott sean serena sharon shirley simon sofia sophia sophie stan stanley stella stephanie stephen steve steven stuart sunny susan sylvia ted teresa terry theresa " +
    "thomas tiffany tim timothy tina todd tom tommy tony tracy vanessa vera veronica vicky victor victoria vincent vivian wade walter wayne wendy wesley will william " +
    "winnie winston yvonne zach zachary zoe").split(" "),
);
/** Names that are also ordinary words: only a name when written with a capital. */
const EN_ALSO_WORDS = new Set("angel amber bill crystal dean frank grace iris ivy jack joy mark may rose sunny will ray robin max".split(" "));

const SURNAME = "陳林黃張李王吳劉蔡楊許鄭謝郭洪曾邱廖賴徐周葉蘇莊呂江何蕭羅高潘簡朱鍾彭游詹胡施沈余趙盧梁顏柯翁魏孫戴范方宋鄧杜傅侯曹薛丁卓馬董溫唐藍石蔣田康鄒白涂尤巫韓龔嚴袁";
const TITLE = "(?:副總經理|總經理|副總|副理|協理|經理|執行長|董事長|處長|部長|課長|組長|主任|老師|教授|醫師|律師|博士|先生|小姐|工程師|顧問|總監|主管|總|董|姐|姊|哥)";
/** Characters common in Taiwanese given names (both must match). */
const GIVEN =
  "志明偉建宏俊傑家豪雅婷怡君淑芬美玲佳穎冠宇承翰宗恩彥廷柏文雄惠娟慧麗華秀英雯琪欣怡筱涵詩思妤品睿哲瑋誠信義仁德昌榮國強勝正忠勇龍祥瑞凱翔智賢銘嘉心儀靜芳蓉萱庭瑜珮珊郁芷晴子軒宥辰奕昱鈞霖威廉政達益聖峰毅育孟如玉珍貞芸菁媛倩曉琳瑩潔";
/** Two-character words made of name characters, or that open a sentence. */
const NOT_NAMES = new Set(
  "如思 如意 心儀 正義 智慧 信義 文明 明文 文華 國文 英文 國家 家國 美國 德國 英國 強勝 誠信 仁義 正如 誠如 明智 勝達 達成 高達 智能 小心 小組 小時 小計 小結 小說 小子 小事 小孩 小弟 老實 老闆 老師 阿姨 老婆 老公 小編 小費 小型 小數 小量 小白 老樣 老是 老人 老鼠 老外 家庭 信心 雄心 美麗 華麗 忠誠 忠義 高階主管 高級主管 高層主管".split(" "),
);
const ZH_GIVEN = `[${GIVEN}]{2}`;
/** 小美, 阿德, 老王, 志明, 陳志明, 王經理. */
const ZH_NAME = `(?:[${SURNAME}][\\u4e00-\\u9fff]?[\\u4e00-\\u9fff]?${TITLE}|[小阿老][\\u4e00-\\u9fff]|[${SURNAME}]?${ZH_GIVEN}|[${GIVEN}](?:哥|姐|姊))`;
const EN_WORD = "[A-Za-z][A-Za-z'-]*";
const LEAD = "(?:(?:那麼|那|好的|好|嗯|對|然後|接下來|所以|欸|嘿|okay|ok|hey|hi|hello|so|and|well|alright|great|thanks|謝謝)[\\s，,、。.]*)*";
/** What follows a name when someone is being asked: "你…", "可以…", a comma. */
const ZH_AFTER = "(?=\\s*(?:[，,、：:]|你|妳|您|那邊|這邊|可以|要不要|能不能|方便|先|來|$))";

const VOCATIVES: RegExp[] = [
  // At the start: "Alice，…", "那 Peter 你…", "王經理，…"
  new RegExp(`^${LEAD}(${EN_WORD})${ZH_AFTER}`, "i"),
  new RegExp(`^${LEAD}(${ZH_NAME})${ZH_AFTER}`, "i"),
  // Handing over: "請 Alice 說明", "麻煩志明分享", "我想請教林老師，…"
  new RegExp(`(?:請教|麻煩|請|想問|問一下|輪到|換|邀請)\\s*(?:一下)?\\s*(${EN_WORD}|${ZH_NAME})(?=\\s*(?:[，,、]|你|您|來|說|講|分享|報告|介紹|回答|補充|先|幫|把|$))`, "i"),
  /\b(?:question for|over to you,?|let's hear from|hear from|ask|back to)\s+([A-Za-z][A-Za-z'-]*)/i,
  // With a title: "Dr. Chen, …"
  /\b((?:dr|mr|mrs|ms|prof)\.?\s+[A-Z][a-z]+)\s*,/i,
  // At the end: "What do you think, Emily?", "…誰在處理，David？"
  new RegExp(`[，,、]\\s*(${EN_WORD}|${ZH_NAME})\\s*[？?。.!！]*$`, "i"),
];

/** Capitalised or lower-case word that is a person's first name. */
function isEnglishName(word: string): boolean {
  const w = word.toLowerCase();
  if (EN_ALSO_WORDS.has(w) || w === "mark") return /^[A-Z][a-z]/.test(word);
  return EN_NAMES.has(w);
}

/** The user's own names, from one settings field ("小安、Andy"). */
export function parseNames(field: string): string[] {
  return field
    .split(/[、，,;；/\n]+/)
    .map((n) => n.trim())
    .filter(Boolean);
}

function mentions(text: string, name: string): boolean {
  if (!/^[\x00-\x7f]+$/.test(name)) return text.includes(name);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z])${escaped}(?![A-Za-z])`, "i").test(text);
}

/** Who one sentence is addressed to. `mine` are the user's own names. */
export function addressee(sentence: string, mine: readonly string[]): Addressee {
  const s = sentence.trim();
  // Named together with someone else, or only mentioned: still worth answering.
  if (mine.some((n) => mentions(s, n))) return "me";
  let maybe = false;
  for (const re of VOCATIVES) {
    const name = re.exec(s)?.[1];
    if (!name) continue;
    if (/^[A-Za-z]/.test(name)) {
      if (isEnglishName(name) || /\s/.test(name)) return "other";
      // "Docker 你熟嗎" asks about Docker; an unknown capitalised word before
      // a comma or 你 may be a rarer name.
      if (/^[A-Z][a-z]+$/.test(name)) maybe = true;
    } else if (!NOT_NAMES.has(name)) return "other";
  }
  return maybe ? "maybe" : "none";
}
