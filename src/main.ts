import { tauriBackend } from "./api";
import { App } from "./app";
import { describeError, installErrorLog } from "./errorLog";
import { blockContextMenu, installSelects, installTooltips } from "./inPagePopups";

installErrorLog(window, tauriBackend.logError);
// Before anything can be hovered or opened (#68).
installTooltips(document);
installSelects(document);
blockContextMenu(document);

const app = new App(document, { backend: tauriBackend });
app.init().catch((e) => {
  void tauriBackend.logError(describeError(e)).catch(() => {});
  app.showBanner(`啟動失敗：${e}`, "error");
});
