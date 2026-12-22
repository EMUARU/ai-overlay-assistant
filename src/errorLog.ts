// Errors nobody handled go into the local log (#39). An error message can
// quote what it was working on ("Unexpected token '你', "你好…" is not valid
// JSON"), so quoted text is taken out before it leaves the page.

const MAX_PER_RUN = 50;

/** One entry for the log: the kind of error, its message without quotes, where it happened. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return `not an Error: ${typeof error}`;
  const message = error.message.replace(/(["'`「“])[^]*(["'`」”])/, "$1…$2").slice(0, 300);
  // Stack lines hold code positions only; the first one repeats the message.
  const where = (error.stack ?? "")
    .split("\n")
    .filter((line) => /^\s*at |@/.test(line) && !line.includes(error.message))
    .slice(0, 5)
    .map((line) => line.trim());
  return [`${error.name}: ${message}`, ...where].join("\n");
}

/** Report every unhandled error and rejection of the window, a limited number of them. */
export function installErrorLog(win: Window, report: (text: string) => Promise<void>): void {
  let count = 0;
  const send = (error: unknown): void => {
    if (++count > MAX_PER_RUN) return;
    // Nothing useful to do when the log itself fails; it must not end up here again.
    report(describeError(error)).catch(() => {});
  };
  win.addEventListener("error", (e) => send(e.error));
  win.addEventListener("unhandledrejection", (e) => send(e.reason));
}
