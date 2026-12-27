import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { videoModelSchema } from "@shared/videoGeneration";
import { z } from "zod";

/**
 * The clip requests this computer sent, kept in its data folder so a clip
 * already being paid for outlives the call, the app and a restart
 * (docs/video-generation.md). A note is written before its request leaves:
 * what it holds is the only thing that stops a second clip on the same
 * account, and the only way back to a clip nobody collected. It never holds
 * the prompt.
 */

const videoRequestSchema = z.object({
  /** This computer's own name for the note; xAI's id is not known until it answers. */
  note: z.string(),
  requestId: z.string().optional(),
  taskId: z.string(),
  accountId: z.string(),
  model: videoModelSchema,
  seconds: z.number(),
  startedAt: z.number(),
  /** xAI said it is no longer making it, or never took it. */
  ended: z.literal(true).optional(),
  /** What it cost is in the usage record. */
  booked: z.literal(true).optional(),
});
export type VideoRequestNote = z.infer<typeof videoRequestSchema>;

/** Under the computer's data folder. */
export const VIDEO_REQUESTS_FILE = "video-requests.json";

/** xAI's clip addresses do not outlast this, so neither does a note. */
const KEEP_MS = 7 * 24 * 60 * 60_000;

/**
 * How long a request whose answer never arrived holds its account: xAI may
 * be making its clip, and nothing can ask it.
 */
export const UNANSWERED_HOLD_MS = 10 * 60_000;

export class VideoRequests {
  /** The accounts a call here is sending or waiting on now, and the requests being collected. */
  readonly claimed = new Set<string>();

  /** This process is the file's only writer, so what it holds stands even when a later write fails. */
  private notes: VideoRequestNote[] | undefined;

  constructor(
    private readonly dataDir: string,
    readonly now: () => number = Date.now,
  ) {}

  private get file(): string {
    return join(this.dataDir, VIDEO_REQUESTS_FILE);
  }

  list(): VideoRequestNote[] {
    this.notes ??= this.read();
    const oldest = this.now() - KEEP_MS;
    return this.notes.filter((each) => each.startedAt >= oldest);
  }

  private read(): VideoRequestNote[] {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      // A note that cannot be read may name a clip being made: the caller sends nothing.
      throw error;
    }
    let saved: unknown;
    try {
      saved = JSON.parse(text);
    } catch {
      saved = undefined;
    }
    // Each write replaces the file whole, so text that is no list is damage
    // from outside; refusing on it would end videos here for good.
    const parsed = z.array(videoRequestSchema).safeParse(saved);
    return parsed.success ? parsed.data : [];
  }

  /** The requests that may still be running on an account. */
  open(accountId: string): VideoRequestNote[] {
    return this.list().filter(
      (each) =>
        each.accountId === accountId &&
        !each.ended &&
        (each.requestId !== undefined || this.now() - each.startedAt < UNANSWERED_HOLD_MS),
    );
  }

  /** Notes a request about to leave; throws when it cannot be kept, and then it must not leave. */
  add(note: VideoRequestNote): void {
    const next = [...this.list(), note];
    this.write(next);
    this.notes = next;
  }

  /** Never throws: the request has left, and its clip matters more than the file. */
  change(note: string, facts: Partial<VideoRequestNote>): void {
    this.keep(this.list().map((each) => (each.note === note ? { ...each, ...facts } : each)));
  }

  drop(note: string): void {
    this.keep(this.list().filter((each) => each.note !== note));
  }

  private keep(notes: VideoRequestNote[]): void {
    this.notes = notes;
    try {
      this.write(notes);
    } catch {
      // The next write carries these notes too.
    }
  }

  private write(notes: VideoRequestNote[]): void {
    mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const next = `${this.file}.next`;
    writeFileSync(next, `${JSON.stringify(notes)}\n`, { mode: 0o600 });
    renameSync(next, this.file);
  }
}
