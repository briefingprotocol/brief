import { claudeCodeHooks, claudeSession } from "./claude-code.ts";

export interface HookInput {
  session_id: string;
  [key: string]: unknown;
}

export interface HookWake {
  input: HookInput;
  message: string;
  // Recheck the wait after any async preparation, immediately before delivery.
  claim: () => boolean;
}

export interface HookHarness {
  defaultStopTimeout: number;
  hasBackgroundTask(input: HookInput, kind: "brief" | "delay"): boolean;
  nonUserPrompt(prompt: unknown): "task-notification" | "agent-message" | undefined;
  wake(request: HookWake): number | Promise<number>;
}

// Leave time for startup and delivery before the harness kills the hook.
export function longestSleep(timeout: number): number {
  return Math.max(0, timeout - 20);
}

export function agentSession(): string | undefined {
  return claudeSession();
}

export function hookHarness(_input: HookInput): HookHarness | undefined {
  // Existing Claude Code installs don't pass a harness flag.
  return claudeCodeHooks;
}
