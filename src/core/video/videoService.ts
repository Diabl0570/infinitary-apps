import { randomUUID } from "node:crypto";
import type { FmUsage } from "@shared/events";
import { GROK_PROVIDER_ID } from "@shared/providers";
import {
  VIDEO_LEAST_PERCENT,
  VIDEO_SECONDS,
  type VideoAccount,
  type VideoGenerationChoice,
  type VideoQuality,
  type VideoRefusal,
  type VideoShape,
  videoAllowed,
  videoModelOf,
  videoRefusal,
} from "@shared/videoGeneration";
import { PATH_WORDS, readReference, videoTarget, writeNewFile } from "../image/pictureFiles";
import type { MediaProbe } from "../pi/cardImages";
import type { ModelRuntime } from "../pi/types";
import { createQuotaHttp } from "../quota/http";
import { fetchGrokQuota, GROK_CREDITS_WINDOW } from "../quota/providers/grok";
import type { SessionBinding } from "../session/session";
import type { ToolOutput } from "../session/tools";
import {
  collectGrokVideo,
  GROK_VIDEO_MODELS,
  type GrokVideoInput,
  type GrokVideoOutcome,
  grokSignIn,
  readGrokVideo,
  runGrokVideo,
  type VideoFailure,
} from "./grokVideo";
import type { VideoRequestNote, VideoRequests } from "./videoRequests";

/**
 * A crewmate's `generate_video` call (docs/video-generation.md), run on the
 * crewmate's own computer. A new clip's request leaves only past
 * `videoRefusal`, read again right before it does, and one clip at a time
 * per account; a clip whose wait ran out is collected later by its
 * request's name, which starts nothing.
 */

export type GenerateVideoInput = {
  path: string;
  prompt?: string;
  still?: string;
  seconds?: number;
  shape?: VideoShape;
  quality?: VideoQuality;
  sound?: boolean;
  /** An earlier call's request, to collect its clip instead of making one. */
  request?: string;
};

export type VideoCaller = {
  taskId: string;
  cwd: string;
  /** The folders a clip may be written to and a still read from: its working copy and task folder. */
  roots: readonly string[];
  /** Its own Grok account, tried first. */
  own?: string;
};

export type VideoSpent = {
  taskId: string;
  accountId: string;
  model: { provider: string; id: string };
  usage: FmUsage;
};

export type VideoServiceOptions = {
  /**
   * The home's switch and model, read at each call (here, or
   * `inf:work:video-choice` there); it throws when the home cannot be
   * asked, and then nothing is sent.
   */
  choice(): VideoGenerationChoice | Promise<VideoGenerationChoice>;
  /** This computer's Grok subscription sign-ins as they stand, with any plan refusal. */
  accounts(): readonly VideoAccount[] | Promise<readonly VideoAccount[]>;
  bind(accountId: string): Promise<SessionBinding | undefined>;
  requests: VideoRequests;
  recordUsage(spent: VideoSpent): void;
  onPlanRefused(account: VideoAccount): void;
  /** This computer's decoder; absent, no clip can be checked, so none is asked for. */
  probe: MediaProbe | undefined;
  /** xAI's API and Grok's meter, or a stand-in's. */
  grokUrl?: string;
  meterUrl?: string;
  fetch?: typeof fetch;
  sleep?: GrokVideoInput["sleep"];
};

type GrokRuntime = Pick<ModelRuntime, "getAuth" | "isUsingOAuth">;
type VideoAnswer = ToolOutput & { isError?: true };

/** The fixed words for why no request left. */
// i18n-exempt: served to a crewmate model
const REFUSAL_WORDS: Record<VideoRefusal, string> = {
  off: "Grok is off under Video generation in Settings > Intelligence",
  none: "no Grok subscription is connected and on on this computer",
  plan: "xAI refused videos for the Grok subscription here",
  unread:
    "the Grok allowance could not be read, and a video is made only while it shows enough credits left",
  low: `less than ${VIDEO_LEAST_PERCENT}% of the Grok allowance is left`,
  busy: "another video is being made on the Grok subscription here, which makes one at a time; try again once it is done",
};

/** The fixed words for a failure a request met. */
// i18n-exempt: served to a crewmate model
const FAILURE_WORDS: Record<VideoFailure, string> = {
  refused: "xAI declined this prompt or its starting picture; change them and try again",
  plan: "xAI refused videos for this Grok subscription",
  retention:
    "this Grok team keeps no data at xAI (zero data retention), and xAI makes videos only for teams that let it keep them",
  limited: "the Grok subscription is limited for now; try again later",
  unsupported:
    "xAI did not accept the request; change the prompt, the starting picture or the settings and try again",
  "sign-in": "the Grok subscription here could not be signed in",
  unknown: "xAI no longer has this video",
  unclear:
    "xAI did not say whether it took the request, so it may have made a video nobody can collect; wait 10 minutes before trying again",
  stopped: "the call was stopped before anything was sent",
  undelivered: "xAI made the video but gave no address of its own to fetch it from",
  failed: "the video request failed",
};

// i18n-exempt: served to a crewmate model
const UNREACHABLE_WORDS =
  "the computer that holds the Video generation switch could not be asked, so nothing was sent";
// i18n-exempt: served to a crewmate model
const NO_PROBE_WORDS = "this computer cannot check that a video plays, so nothing was sent";
// i18n-exempt: served to a crewmate model
const UNNOTED_WORDS =
  "this computer's record of video requests could not be read or written, so nothing was sent";

const named = (path: string) => JSON.stringify(path.replace(/\s+/g, " ").trim());

function failed(text: string): VideoAnswer {
  // i18n-exempt: served to a crewmate model
  return { text: `generate_video made nothing: ${text}.`, isError: true };
}

/** The shared credits left, read from Grok's own meter with the account's sign-in. */
async function meteredPercent(
  options: VideoServiceOptions,
  runtime: GrokRuntime,
): Promise<number | undefined> {
  const auth = await grokSignIn(runtime);
  if (!auth) return undefined;
  const read = await fetchGrokQuota(
    createQuotaHttp(options.fetch ?? fetch),
    auth,
    options.requests.now(),
    options.meterUrl,
  );
  return read.status === "ok"
    ? read.windows.find((window) => window.id === GROK_CREDITS_WINDOW)?.percentRemaining
    : undefined;
}

function grokInput(options: VideoServiceOptions, runtime: GrokRuntime): GrokVideoInput {
  return {
    runtime,
    now: options.requests.now,
    ...(options.grokUrl ? { url: options.grokUrl } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
  };
}

/** Books what a request cost, once, and only under the task that sent it. */
async function book(
  options: VideoServiceOptions,
  caller: VideoCaller,
  note: VideoRequestNote,
  usage: FmUsage | undefined,
): Promise<void> {
  // Read again and marked with no wait between: another call may have booked it while this one asked xAI.
  const kept = options.requests.list().find((each) => each.note === note.note) ?? note;
  if (!usage || kept.booked || note.taskId !== caller.taskId) return;
  const marked = options.requests.change(note.note, { booked: true });
  options.recordUsage({
    taskId: note.taskId,
    accountId: note.accountId,
    model: { provider: GROK_PROVIDER_ID, id: GROK_VIDEO_MODELS[note.model] },
    usage,
  });
  await marked;
}

/** The request that still holds an account, asking xAI about each earlier one it may be making. */
async function holding(
  options: VideoServiceOptions,
  caller: VideoCaller,
  accountId: string,
  runtime: GrokRuntime,
): Promise<VideoRequestNote | undefined> {
  for (const note of options.requests.open(accountId)) {
    if (note.requestId === undefined) return note;
    const reading = await readGrokVideo(grokInput(options, runtime), note.requestId);
    if (!reading || reading.state === "making") return note;
    await options.requests.change(note.note, { ended: true });
    await book(options, caller, note, reading.usage);
  }
  return undefined;
}

/** The answer for a clip in hand: checked, written, and told with its stills. */
async function delivered(
  options: VideoServiceOptions,
  input: GenerateVideoInput,
  target: string,
  outcome: GrokVideoOutcome & { clip: Buffer },
): Promise<VideoAnswer> {
  // i18n-exempt: served to a crewmate model
  const again = `call again with request ${JSON.stringify(outcome.requestId)} and a new path to fetch it again, which costs nothing`;
  const played = await options
    .probe?.({ bytes: outcome.clip, contentType: "video/mp4", stills: true })
    .catch(() => undefined);
  if (!played?.ok)
    // i18n-exempt: served to a crewmate model
    return failed(
      `the video came back but does not play (${played?.reason ?? "no player"}); ${again}`,
    );
  const written = await writeNewFile(target, outcome.clip).catch(() => undefined);
  // i18n-exempt: served to a crewmate model
  if (written === undefined) return failed(`${named(input.path)} could not be written; ${again}`);
  if (!written) return failed(`${named(input.path)} ${PATH_WORDS.exists}; ${again}`);
  const cost = outcome.usage?.cost;
  // i18n-exempt: served to a crewmate model
  const spent = cost === undefined ? "xAI named no cost" : `it cost $${cost.toFixed(2)}`;
  return {
    // i18n-exempt: served to a crewmate model
    text: `generate_video made ${named(input.path)} with Grok: ${(played.durationMs / 1000).toFixed(1)} seconds, ${played.width} x ${played.height} MP4; ${spent}. The pictures are its start, middle and end: look at them before you use it.`,
    images: (played.stills ?? []).map((data) => ({ mimeType: "image/jpeg", data })),
  };
}

async function finished(
  options: VideoServiceOptions,
  caller: VideoCaller,
  input: GenerateVideoInput,
  target: string,
  note: VideoRequestNote,
  outcome: GrokVideoOutcome,
): Promise<VideoAnswer> {
  if (!outcome.waiting) await options.requests.change(note.note, { ended: true });
  await book(options, caller, note, outcome.usage);
  if (outcome.clip) return delivered(options, input, target, { ...outcome, clip: outcome.clip });
  if (outcome.waiting)
    return {
      // i18n-exempt: served to a crewmate model
      text: `generate_video has no video yet: xAI is still making it. Nothing is lost: call again with request ${JSON.stringify(outcome.requestId)} and a path to collect the same video, which starts no new one.`,
    };
  return failed(FAILURE_WORDS[outcome.failure ?? "failed"]);
}

async function collect(
  options: VideoServiceOptions,
  caller: VideoCaller,
  input: GenerateVideoInput & { request: string },
  target: string,
  signal: AbortSignal | undefined,
): Promise<VideoAnswer> {
  const { requests } = options;
  const note = requests
    .list()
    .find((each) => each.requestId === input.request.trim() && each.taskId === caller.taskId);
  // i18n-exempt: served to a crewmate model
  if (!note?.requestId) return failed("this task sent no request by that name from this computer");
  const claim = `request:${note.requestId}`;
  // i18n-exempt: served to a crewmate model
  if (requests.claimed.has(claim)) return failed("another call is collecting this video now");
  requests.claimed.add(claim);
  try {
    const account = (await options.accounts()).find((each) => each.id === note.accountId);
    const binding = account?.enabled
      ? await options.bind(note.accountId).catch(() => undefined)
      : undefined;
    if (binding?.backend !== "pi")
      // i18n-exempt: served to a crewmate model
      return failed("the Grok subscription this video was made on is off or signed out");
    const outcome = await collectGrokVideo(
      grokInput(options, binding.runtime),
      note.requestId,
      signal,
    );
    return await finished(options, caller, input, target, note, outcome);
  } finally {
    requests.claimed.delete(claim);
  }
}

/** One call; nothing is sent when it is refused. */
export async function generateVideo(
  options: VideoServiceOptions,
  caller: VideoCaller,
  input: GenerateVideoInput,
  signal?: AbortSignal,
): Promise<VideoAnswer> {
  if (!options.probe) return failed(NO_PROBE_WORDS);
  const target = await videoTarget(input.path, caller.cwd, caller.roots);
  if ("problem" in target) return failed(`${named(input.path)} ${PATH_WORDS[target.problem]}`);
  try {
    await options.requests.load();
  } catch {
    return failed(UNNOTED_WORDS);
  }
  return input.request?.trim()
    ? collect(options, caller, { ...input, request: input.request }, target.path, signal)
    : make(options, caller, input, target.path, signal);
}

async function make(
  options: VideoServiceOptions,
  caller: VideoCaller,
  input: GenerateVideoInput,
  target: string,
  signal: AbortSignal | undefined,
): Promise<VideoAnswer> {
  const { requests } = options;
  const prompt = input.prompt?.trim();
  // i18n-exempt: served to a crewmate model
  if (!prompt) return failed("the prompt is empty");
  const seconds = input.seconds ?? VIDEO_SECONDS.standard;
  if (!Number.isInteger(seconds) || seconds < VIDEO_SECONDS.least || seconds > VIDEO_SECONDS.most)
    // i18n-exempt: served to a crewmate model
    return failed(
      `seconds must be a whole number from ${VIDEO_SECONDS.least} to ${VIDEO_SECONDS.most}`,
    );
  if (input.still && input.shape)
    // i18n-exempt: served to a crewmate model
    return failed("a video from a starting picture takes that picture's shape; leave shape out");
  const still = input.still
    ? await readReference(input.still, caller.cwd, caller.roots)
    : undefined;
  if (still && "problem" in still)
    return failed(`${named(input.still ?? "")} ${PATH_WORDS[still.problem]}`);

  const readChoice = async () => {
    try {
      return await options.choice();
    } catch {
      return undefined;
    }
  };
  const first = await readChoice();
  if (!first) return failed(UNREACHABLE_WORDS);
  if (!videoAllowed(first)) return failed(REFUSAL_WORDS.off);
  const known = await options.accounts();
  const order = [...known].sort(
    (a, b) => Number(b.id === caller.own) - Number(a.id === caller.own),
  );
  // The reason nearest to a clip is the one worth reading, so a later account's never hides it.
  const nearest: VideoRefusal[] = ["off", "none", "plan", "unread", "low", "busy"];
  // Kept whole: TypeScript would hold a plain variable to "none", blind to `refuse` below.
  const met: { refusal: VideoRefusal } = { refusal: "none" };
  let ownWaiting: string | undefined;
  let last: VideoFailure | undefined;
  const refuse = (reason: VideoRefusal) => {
    if (nearest.indexOf(reason) > nearest.indexOf(met.refusal)) met.refusal = reason;
  };
  for (const candidate of order) {
    if (signal?.aborted) return failed(FAILURE_WORDS.stopped);
    if (!candidate.enabled || candidate.planRefused) {
      refuse(candidate.enabled ? "plan" : "none");
      continue;
    }
    const binding = await options.bind(candidate.id).catch(() => undefined);
    if (binding?.backend !== "pi") {
      last ??= "sign-in";
      continue;
    }
    const runtime = binding.runtime;
    const percentLeft = await meteredPercent(options, runtime).catch(() => undefined);
    const held = requests.claimed.has(candidate.id)
      ? undefined
      : await holding(options, caller, candidate.id, runtime);
    if (held?.requestId && held.taskId === caller.taskId) ownWaiting = held.requestId;
    const choice = await readChoice();
    if (!choice) return failed(UNREACHABLE_WORDS);
    const now = (await options.accounts()).find((each) => each.id === candidate.id);
    // From here to the note nothing awaits, so no other call can pass the
    // same gate on this account in between.
    const reason = now
      ? videoRefusal(choice, {
          ...now,
          ...(percentLeft === undefined ? {} : { percentLeft }),
          // Read from the notes again: a call that passed meanwhile may have left one.
          busy: requests.claimed.has(candidate.id) || requests.open(candidate.id).length > 0,
        })
      : "none";
    if (reason) {
      if (reason === "off") return failed(REFUSAL_WORDS.off);
      refuse(reason);
      continue;
    }
    if (signal?.aborted) return failed(FAILURE_WORDS.stopped);
    const note: VideoRequestNote = {
      note: randomUUID(),
      taskId: caller.taskId,
      accountId: candidate.id,
      model: videoModelOf(choice),
      seconds,
      startedAt: requests.now(),
    };
    requests.claimed.add(candidate.id);
    try {
      try {
        await requests.add(note);
      } catch {
        return failed(UNNOTED_WORDS);
      }
      const outcome = await runGrokVideo(
        grokInput(options, runtime),
        {
          model: note.model,
          prompt,
          seconds,
          quality: input.quality ?? "720p",
          sound: input.sound === true,
          ...(input.shape ? { shape: input.shape } : {}),
          ...(still ? { still: still.image } : {}),
        },
        {
          ...(signal ? { signal } : {}),
          onStarted: (requestId) => requests.change(note.note, { requestId }),
        },
      );
      if (outcome.requestId) return await finished(options, caller, input, target, note, outcome);
      // xAI took nothing, unless its answer never came: then the note holds the account a while.
      if (outcome.failure !== "unclear") await requests.drop(note.note);
      last = outcome.failure ?? "failed";
      if (last === "plan" && now) options.onPlanRefused(now);
      if (last !== "limited") return failed(FAILURE_WORDS[last]);
    } finally {
      requests.claimed.delete(candidate.id);
    }
  }
  if (last === "limited") return failed(FAILURE_WORDS.limited);
  if (met.refusal === "busy" && ownWaiting)
    return failed(
      // i18n-exempt: served to a crewmate model
      `this task's earlier video is still being made; call again with request ${JSON.stringify(ownWaiting)} to collect it`,
    );
  return failed(met.refusal === "none" && last ? FAILURE_WORDS[last] : REFUSAL_WORDS[met.refusal]);
}
