import type { HookWake } from "./index.ts";

export function claudeSession(): string | undefined {
  return process.env.CLAUDE_CODE_SESSION_ID || undefined;
}

const LEGACY_STOP_TIMEOUT = 210;

// exec preserves the exit code and stderr that asyncRewake uses to resume Claude Code.
const GUARD = "command -v brief >/dev/null 2>&1 || exit 0; exec ";
export function claudeHookEntries(maxDelay: number) {
  const timeout = maxDelay + 30;
  return {
    Stop: { type: "command", command: `${GUARD}brief hook stop --limit ${timeout}`, asyncRewake: true, timeout },
    UserPromptSubmit: { type: "command", command: `${GUARD}brief hook prompt`, timeout: 10 },
  };
}

const BRIEF_COMMANDS = {
  brief: /(^|[\s;&|(])brief\s+(post|wait)\b/,
  delay: /(^|[\s;&|(])brief\s+delay\b/,
};

function hasBackgroundTask(input: Record<string, unknown>, kind: keyof typeof BRIEF_COMMANDS): boolean {
  const tasks = input.background_tasks;
  return Array.isArray(tasks) &&
    tasks.some((task) => typeof task?.command === "string" && BRIEF_COMMANDS[kind].test(task.command));
}

// Treating a task notification or an agent report as a reply would cancel an unanswered wait.
function nonUserPrompt(prompt: unknown): "task-notification" | "agent-message" | undefined {
  if (typeof prompt !== "string") return undefined;
  const start = prompt.trimStart();
  if (start.startsWith("<task-notification>")) return "task-notification";
  if (start.startsWith("Another Claude session sent a message") || start.startsWith("<agent-message")) return "agent-message";
  return undefined;
}

function wake({ message, claim }: HookWake): number {
  if (!claim()) return 0;
  process.stderr.write(message + "\n");
  return 2;
}

export const claudeCodeHooks = {
  defaultStopTimeout: LEGACY_STOP_TIMEOUT,
  hasBackgroundTask,
  nonUserPrompt,
  wake,
} as const;
