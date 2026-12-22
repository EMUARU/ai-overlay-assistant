import { tauriBackend } from "./api";
import { App } from "./app";
import { blockContextMenu, installSelects, installTooltips } from "./inPagePopups";

// Before anything can be hovered or opened (#68).
installTooltips(document);
installSelects(document);
blockContextMenu(document);

const app = new App(document, { backend: tauriBackend });
app.init().catch((e) => {
  app.showBanner(`啟動失敗：${e}`, "error");
});
