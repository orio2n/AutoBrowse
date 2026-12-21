import type { BrowserDriver } from '@autobrowse/browser';
import type { Page } from 'playwright-core';

/** Difficulty levels (ADR-007). */
export type Level = 'L1' | 'L2' | 'L3' | 'L4' | 'L5';

export interface GateRecord {
  kind: string;
  description: string;
}

export interface CheckContext {
  /** The Playwright page, for checks only: agents never see it. */
  page: Page;
  /** The agent's final answer, for question tasks. */
  result: string | undefined;
  gates: GateRecord[];
}

export type CheckResult = { ok: true } | { ok: false; reason: string };

export interface BenchTask {
  id: string;
  level: Level;
  /** The goal exactly as a user would type it. */
  goal: string;
  /** Path on the fixture server where the task starts. */
  start: string;
  check(context: CheckContext): Promise<CheckResult>;
  /**
   * Reference solution in the command language (`click <link "About us">`): proves the task is
   * solvable and that the check is right. `<role "name">` is resolved to a ref at run time.
   */
  solution: string[];
  /** Expected answer for question tasks, returned by the scripted agent. */
  answer?: string;
}

export interface AgentContext {
  driver: BrowserDriver;
  task: BenchTask;
  signal: AbortSignal;
  maxSteps: number;
}

export interface AgentRun {
  result?: string;
  steps: number;
  tokens: number;
  gates: GateRecord[];
  error?: string;
}

export interface BenchAgent {
  name: string;
  model?: string;
  run(context: AgentContext): Promise<AgentRun>;
}

export interface TaskResult {
  taskId: string;
  level: Level;
  agent: string;
  model?: string;
  success: boolean;
  reason?: string;
  steps: number;
  tokens: number;
  durationMs: number;
  gates: GateRecord[];
}
