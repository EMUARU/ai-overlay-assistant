import { tauriBackend } from "./api";
import { App } from "./app";

const app = new App(document, { backend: tauriBackend });
app.init().catch((e) => {
  app.showBanner(`啟動失敗：${e}`, "error");
});
