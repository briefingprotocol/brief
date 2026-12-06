// `waitForAnswer` (wait.ts) as the commands run it, in a process that signals can end.
import type { Api } from "./api.ts";
import type { Brief } from "./brief.ts";
import { log } from "./log.ts";
import { waitForAnswer } from "./wait.ts";

const SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

// A wait killed by a signal says so in the log, then dies of that signal as it
// would have without the handler. Returns the function that removes it.
function logSignals(id: string): () => void {
  const onSignal = (signal: NodeJS.Signals) => {
    log("wait stopped", { id, signal });
    remove();
    process.kill(process.pid, signal);
  };
  const remove = () => SIGNALS.forEach((signal) => process.off(signal, onSignal));
  SIGNALS.forEach((signal) => process.once(signal, onSignal));
  return remove;
}

export async function waitInTerminal(api: Api, id: string, options: { timeoutSeconds?: number; opened?: () => void } = {}): Promise<Brief> {
  const removeSignalLog = logSignals(id);
  try {
    return await waitForAnswer(api, id, options);
  } finally {
    removeSignalLog();
  }
}
