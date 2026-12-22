// Knowledge base files in Settings (#51): the list, adding and removing.
// Reading, splitting and storing happen in overlay-core knowledge.rs.

import type { Backend } from "./api";
import { importExtension, MAX_FILE_BYTES } from "./contextImport";
import type { KnowledgeDoc } from "./types";

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const EMPTY = "還沒有檔案。PDF、Word、TXT、MD 都可以；只存在這台電腦。";

export class KnowledgePanel {
  private docs: KnowledgeDoc[] = [];
  private busy = false;

  constructor(
    private readonly doc: Document,
    private readonly backend: Pick<Backend, "knowledgeList" | "knowledgeAdd" | "knowledgeRemove">,
  ) {}

  private el<T extends HTMLElement>(sel: string): T {
    return this.doc.querySelector<T>(sel)!;
  }

  bind(): void {
    const input = this.el<HTMLInputElement>("#kb-file");
    this.el("#kb-add").addEventListener("click", () => {
      input.value = "";
      input.click();
    });
    input.addEventListener("change", () => void this.add([...(input.files ?? [])]));
  }

  async refresh(): Promise<void> {
    try {
      this.docs = await this.backend.knowledgeList();
    } catch (e) {
      this.say(message(e), true);
    }
    this.render();
  }

  /** Adds the files one by one; one that fails does not stop the others. */
  async add(files: readonly File[]): Promise<void> {
    if (!files.length || this.busy) return;
    this.setBusy(true);
    const added: string[] = [];
    const replaced: string[] = [];
    const known = new Set(this.docs.map((d) => d.id));
    const failed: string[] = [];
    try {
      for (const file of files) {
        this.say(`讀取 ${file.name}…`);
        try {
          if (!importExtension(file.name)) throw new Error("只支援 PDF、Word（.docx）、TXT、MD 檔");
          // Checked here too, so a huge file is never read into memory.
          if (file.size > MAX_FILE_BYTES) throw new Error("檔案超過 20 MB");
          const doc = await this.backend.knowledgeAdd(file.name, new Uint8Array(await file.arrayBuffer()));
          // Same name (the case and the folder do not matter): the new file took its place.
          (known.has(doc.id) ? replaced : added).push(`「${doc.name}」${doc.truncated ? "（太長，只取前 200,000 字）" : ""}`);
          known.add(doc.id);
        } catch (e) {
          failed.push(`「${file.name}」：${message(e)}`);
        }
      }
      await this.refresh();
    } finally {
      this.setBusy(false);
    }
    const parts = [added.length ? `已加入${added.join("、")}` : "", replaced.length ? `已取代同名的${replaced.join("、")}` : "", failed.length ? `沒有加入${failed.join("；")}` : ""];
    this.say(parts.filter(Boolean).join("。"), failed.length > 0);
  }

  private async remove(doc: KnowledgeDoc): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    try {
      await this.backend.knowledgeRemove(doc.id);
      this.say(`已移除「${doc.name}」（原本的檔案不受影響）`);
    } catch (e) {
      this.say(message(e), true);
    }
    await this.refresh();
    this.setBusy(false);
  }

  private setBusy(on: boolean): void {
    this.busy = on;
    this.el<HTMLButtonElement>("#kb-add").disabled = on;
  }

  private say(text: string, error = false): void {
    const status = this.el("#kb-status");
    status.textContent = text;
    status.classList.toggle("error", error);
    status.classList.toggle("muted", !error);
  }

  private render(): void {
    const list = this.el("#kb-list");
    if (!this.docs.length) {
      const li = this.doc.createElement("li");
      li.className = "muted";
      li.textContent = EMPTY;
      list.replaceChildren(li);
      return;
    }
    list.replaceChildren(
      ...this.docs.map((d) => {
        const li = this.doc.createElement("li");
        const name = this.doc.createElement("span");
        name.className = "kb-name";
        name.textContent = d.name;
        const size = this.doc.createElement("span");
        size.className = "muted";
        size.textContent = `${fileSize(d.size)}${d.truncated ? "，只取前 200,000 字" : ""}`;
        const remove = this.doc.createElement("button");
        remove.type = "button";
        remove.className = "small";
        remove.textContent = "移除";
        remove.setAttribute("aria-label", `移除 ${d.name}`);
        remove.addEventListener("click", () => void this.remove(d));
        li.append(name, size, remove);
        return li;
      }),
    );
  }
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
