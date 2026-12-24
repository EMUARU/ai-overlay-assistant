# CLAUDE.md

AI meeting/interview overlay for Windows: Tauri 2 (Rust) + TypeScript. The
product spec and acceptance criteria are in `docs/SPEC.md`; keep it in sync
when behaviour changes. The user writes Traditional Chinese; UI text and user
docs are Traditional Chinese, code and comments are English.

## Layout

```
index.html, src/              frontend (Vite + TS, no framework)
  app.ts                      UI controller (DOM wiring, settings form, answer rendering)
  autoAnswer.ts               when to answer automatically (question detection + pause timer)
  addressee.ts                who a question names (skip questions to someone else)
  llm.ts                      Claude streaming via the official @anthropic-ai/sdk; yes/no second opinion from Haiku, live translation
  prompt.ts                   system prompt and per-turn content
  transcript.ts               live transcript state (interim/final per speaker)
  status.ts                   one-line summary of engine / model / state
  deepgram.ts                 Deepgram model catalog + language check (mirror of settings.rs)
  tuning.ts                   gain / sensitivity helpers (mirror of tuning.rs)
  errorLog.ts                 unhandled page errors -> local log, quoted text removed
  latency.ts                  end-to-end answer latency, p50/p95, diagnostics export
  usage.ts                    tokens and estimated cost per meeting, price table with source
  contextImport.ts            put an imported resume / job description into the background text
  modes.ts                    per-mode switches (auto answer, screen, transcript) over mode defaults
  hotkeys.ts                  hotkey names, defaults, conflict / duplicate checks (mirror of settings.rs)
  codingLayout.ts             technical-interview answer sections (approach / code / complexity / tests)
  knowledge.ts                knowledge base file list in Settings
  answerBank.ts               the user's own answers: list in Settings, 存入答案庫 in a report
  sources.ts                  which knowledge base passages an answer used (last line, taken out)
  practiceList.ts             questions that went badly, asked first in the next mock interview
  mockInterview.ts            mock interview: ask, hear the microphone, grade, report
  translate.ts                live translation of the other side's lines (small model, queue)
  wakeWord.ts                 word said into the microphone that asks for an answer
  glossary.ts                 explain a term picked in the transcript or an answer
  report.ts                   report after the meeting: one template per mode
  wizard.ts                   first-run setup wizard (5 steps, writes each step on 下一步)
  inPagePopups.ts             tooltips / selects inside the page: native ones leak into screen capture
  stall.ts                    sound without transcript: recognition is stuck, restart once
  recovery.ts                 save the running meeting, offer it again after a crash
  compact.ts                  compact mode: first line of the answer + status light
  markdown.ts                 marked + DOMPurify (model output is untrusted)
  api.ts                      Backend interface over Tauri invoke/listen (faked in tests)
tests/                        vitest (jsdom for DOM tests); properties.test.ts = random input (fast-check);
                              quality/ = answer quality set for the real model, on request (docs/qa/ANSWER-QUALITY.md)
scripts/release.ts            version check + changelog notes (CI and release.yml)
scripts/soak.ts               2-hour run of the installed app: memory curve, recognition alive (soak.yml, weekly)
scripts/notices.ts            THIRD-PARTY-NOTICES for the installer; fails on a license not in src-tauri/about.toml
scripts/coverage.ts           coverage minimum (coverage-minimum.json), CI summary, README badge
docs/                         SPEC.md, DEVELOPMENT.md (process), adr/ (design decisions)
src-tauri/
  crates/overlay-core/        platform-independent logic, no Tauri dependency
    dsp.rs                    downmix + windowed-sinc resampling to 16 kHz
    vad.rs                    energy VAD segmenter (for Whisper)
    deepgram.rs               Deepgram live WebSocket client (+ reconnect, keepalive)
    whisper.rs                whisper.cpp engine (feature `whisper`)
    stt_queue.rs              local STT batching + them-first ordering (per-session gate)
    transcript_fix.rs         loop/repeat clean-up, Simplified -> Taiwan Traditional
    tuning.rs                 live per-speaker gain + VAD sensitivity (mirrored in src/tuning.ts)
    pending_secret.rs         secret leaving the settings file, kept while the credential store refuses it
    models.rs                 Whisper model catalog + SHA-256 verified downloader
    settings.rs               Settings model, validation, atomic load/save
    sealed_file.rs            one encrypted text file (recovery.rs, practice list)
    recovery.rs               the running meeting in one encrypted file; left over = the last run crashed
    vision.rs                 screenshot resize to Claude vision limits + JPEG
    document.rs               PDF / DOCX / TXT / MD text extraction for resume import (local only)
    knowledge.rs              knowledge base: split documents into passages, store locally
    knowledge_search.rs       keyword search (BM25, CJK bigrams) that picks passages for a question
    answer_bank.rs            the user's own answers: store, and pick those for the same kind of question
    latency.rs                speech-end -> final-text latency on the monotonic clock
    logs.rs                   local log: rotating files, keys redacted, diagnostics zip
    mirror.rs                 hide the window while the display is duplicated to a projector
    monitors.rs               which monitor to screenshot (overlay's or the chosen one)
    window_state.rs           remember window position / size, re-place on a monitor that still exists
    accuracy.rs               CER / WER for the Whisper benchmark (examples/whisper_bench.rs, docs/benchmarks.md)
    tests/properties.rs       random input (proptest)
    fuzz/                     cargo-fuzz targets (own workspace, nightly; CI job on ubuntu)
  src/                        Tauri app (thin glue, Windows-only device code behind cfg(windows))
    lib.rs                    state, commands, hotkeys, tray, window behaviour
    audio.rs                  cpal capture: WASAPI loopback (system audio) and mic
    listening.rs              capture -> STT engine -> "transcript"/"stt-status" events
    screen.rs                 xcap monitor capture
    logging.rs                start the log, errors from the page, export
    mirror.rs                 display query + 1 s watcher for overlay_core::mirror
    secrets.rs                API keys in Windows Credential Manager (env var fallback)
    recovery.rs               commands for overlay_core::recovery, DPAPI encryption
    smoke.rs                  launch self-test used by CI (OVERLAY_SMOKE_TEST)
    smoke_popups.rs           part 2: tooltips and select lists stay out of screen capture
    soak.rs                   recorded speech instead of a device, for scripts/soak.ts
    smoke_recovery.rs         part 3: a real crash, then the meeting is offered again
```

## Conventions

- Put logic in `overlay-core` (testable anywhere) or in plain TS modules;
  keep `src-tauri/src` and `app.ts` as wiring.
- API keys never go in `settings.json`; only `secrets.rs` touches them.
- Claude calls use the official TS SDK from the webview (`dangerouslyAllowBrowser`
  is intentional: it is the user's own key on their own machine). Default model
  `claude-opus-5-5`; do not hardcode other models without the user asking.
- Events Rust -> UI: `transcript`, `stt-status`, `listening-starting`, `listening`, `hotkey`,
  `click-through`, `open-settings`, `app-error`, `model-download`, `settings-changed`, `audio-level`.
- Logging (`tracing`): events, lengths and times only, never what was said, seen or
  typed (ADR 0016). `println!` goes nowhere in the app.
- Settings are serde camelCase; mirror any field change in `src/types.ts`, the
  settings form in `index.html`/`app.ts`, and the tests.
- Tooltips come from `title` and must be drawn in the page (inPagePopups.ts): no
  shadow DOM in the UI, its `title`s would open the browser's own tooltip.

## Checks (CI runs all of these on windows-latest)

```
npm ci && npm run typecheck && npm test && npm run build   # npm run coverage for a report
cd src-tauri
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --features vulkan -- -D warnings
cargo test --workspace --features vulkan
cargo test -p overlay-core --test model_download -- --ignored   # network: pinned model hashes
npx tauri build --features vulkan --config src-tauri/tauri.vulkan.conf.json
  (CI copies vulkan-1.dll into src-tauri/vulkan/ and runs `npm run notices`, which needs cargo-about, first:
  the default config bundles neither), install it silently and
  run the installed exe with OVERLAY_SMOKE_TEST=report.json
```

`--features vulkan` (GPU Whisper, ADR 0009) needs the Vulkan SDK; without it
build with the default features (CPU only).

On Linux only `overlay-core` builds natively (`cargo test -p overlay-core`);
check the app crate with `cargo clippy --target x86_64-pc-windows-msvc --no-default-features`.
Building with Whisper needs CMake, a C++ compiler and libclang.

## Process

Follow `docs/DEVELOPMENT.md`: issue with acceptance criteria -> SPEC -> ADR for
hard-to-reverse decisions -> PR (template) -> green CI -> merge. Every PR adds
its user-visible changes to `CHANGELOG.md` under 「未發佈」. Releases: bump the
three versions + CHANGELOG in a PR, then push tag `vX.Y.Z` on main or run
the Release workflow on main (`.github/workflows/release.yml`).
