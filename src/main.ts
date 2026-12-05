import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

const form = document.querySelector<HTMLFormElement>("#ask")!;
const input = document.querySelector<HTMLInputElement>("#prompt")!;
const answer = document.querySelector<HTMLDivElement>("#answer")!;
const transcript = document.querySelector<HTMLDivElement>("#transcript")!;

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const prompt = input.value.trim();
  if (!prompt) return;
  input.value = "";
  answer.textContent = "思考中…";
  try {
    answer.textContent = await invoke<string>("ask_llm", {
      prompt,
      context: transcript.textContent ?? "",
    });
  } catch (err) {
    answer.textContent = `錯誤：${err}`;
  }
});

// The Rust side will emit "transcript" events once audio + STT are implemented.
listen<string>("transcript", (event) => {
  transcript.textContent += `\n${event.payload}`;
  transcript.scrollTop = transcript.scrollHeight;
});
