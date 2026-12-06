## 摘要

<!-- 這個 PR 做了什麼、為什麼。 -->

關聯 Issue：Closes #

## 變更內容

-

## 怎麼測試的

- [ ] `npm run typecheck && npm test && npm run build`
- [ ] `cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace`
- [ ] 新行為有對應的測試（修 bug：先有會失敗的測試）
- [ ] 改到 `hidden` 切換或 `display` 樣式時，已確認 CSS 不會蓋過 `hidden`（`tests/styles.test.ts` 有對應案例）；版面位置（sticky、grid、捲動）用 `tests/layout.browser.test.ts` 在真的瀏覽器裡量（Windows CI 會略過，請在本機用 Playwright 跑並貼結果），jsdom 不套用 CSS
- [ ] 需要人工確認的項目：

## 文件

- [ ] `docs/SPEC.md`（行為有變時）
- [ ] `CHANGELOG.md` 的「未發佈」段落
- [ ] ADR（有難以回頭的設計決定時）
- [ ] `README.md` / `CLAUDE.md`（使用方式或結構有變時）
- [ ] 文件中的數字附出處（指令輸出、CI 連結或檔案行號）
