import { readFileSync } from "node:fs";
import { loadavg } from "node:os";
import { sessionCopyThread } from "../../src/core/storage/sessionCopyThread";
import { sqliteThread } from "../../src/core/storage/sqliteThread";

/** Names what a case waits for: each request in progress between its computers and threads, and their log lines. */
const pending = new Map<number, { what: string; since: number }>();
const lines: string[] = [];
const states: (() => unknown)[] = [];
let count = 0;
let varied = false;
/** When each source's newest answer goes on, so answers of one source keep their order. */
const tails = new Map<string, number>();

export function startTrace(vary: boolean): void {
  pending.clear();
  lines.length = 0;
  states.length = 0;
  tails.clear();
  varied = vary;
}

export function noteLine(line: string): void {
  lines.push(line);
}

export function noteState(read: () => unknown): void {
  states.push(read);
}

export async function traced<T>(source: string, what: string, asked: Promise<T>): Promise<T> {
  const id = ++count;
  const since = performance.now();
  pending.set(id, { what: `${source}: ${what}`, since });
  try {
    return await asked;
  } finally {
    if (varied) {
      const wait = Math.random() < 0.3 ? Math.random() * 40 : 0;
      const at = Math.max(tails.get(source) ?? 0, performance.now() + wait);
      tails.set(source, at);
      const left = at - performance.now();
      if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
    }
    pending.delete(id);
    const took = performance.now() - since;
    if (took > 1_000) lines.push(`${source}: ${what} took ${Math.round(took)} ms`);
  }
}

function wrap(owner: object, name: string, source: string, what: (args: unknown[]) => string) {
  const held = owner as Record<string, unknown> & { tracedHere?: true };
  if (held.tracedHere) return;
  held.tracedHere = true;
  const own = (held[name] as (...args: unknown[]) => Promise<unknown>).bind(owner);
  held[name] = (...args: unknown[]) => traced(source, what(args), own(...args));
}

export function traceThreads(): void {
  wrap(sqliteThread(), "ask", "database thread", ([ask]) => (ask as { kind: string }).kind);
  wrap(sessionCopyThread(), "pass", "copy thread", () => "pass");
}

export function pressure(): string {
  try {
    return `disk ${readFileSync("/proc/pressure/io", "utf8").split("\n")[0]}`;
  } catch (error) {
    return `disk counter absent (${(error as { code?: string }).code})`;
  }
}

export function traceReport(step: string): string {
  const now = performance.now();
  return [
    `waiting at ${step}; load ${loadavg()[0]?.toFixed(2)}; ${pressure()}`,
    ...[...pending.values()].map(({ what, since }) => `in progress ${Math.round(now - since)} ms: ${what}`),
    ...states.map((read) => `state ${JSON.stringify(read())}`),
    ...lines.slice(-20).map((line) => `said: ${line}`),
  ].join("\n");
}
