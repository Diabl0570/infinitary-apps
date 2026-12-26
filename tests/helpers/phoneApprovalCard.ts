import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Core } from "@core/index";
import * as m from "@shared/i18n/messages.generated";
import { CLUB_DESK_NAME, CLUB_DESK_NINE, CLUB_DESK_TOOLS } from "../e2e/scenarios/clubDesk";
import type { StandInCall } from "../e2e/scenarios/mcpNotes";
import { type NotesBook, toolCallNote } from "./mcpStandIn";
import { clearPhoneCards } from "./phoneCrewCards";

/**
 * INF-18817's approved plan: the first mate's waiting calls to one
 * connection on one approval card, eight at first; a ninth joins while the
 * card is read. The calls are the desktop journey's own
 * (`integration-joined-asks.spec.ts`) and nothing answers a press on them.
 */
function ask(core: Core, call: StandInCall, n: number): string {
  return core.services.supervisor.integrationAsks.askIntegrationForFirstmate({
    id: `ia-phone-desk-${n}`,
    kind: "integration",
    by: "firstmate",
    integration: "mcp-club-desk",
    connection: "mcp-club-desk#1",
    place: CLUB_DESK_NAME,
    action: call.action,
    effect: "changes",
    signature: `${call.action}:changes`,
    reason: call.reason,
    input: JSON.stringify(call.input),
    at: Date.now(),
  });
}

/** Answers the card's title and the reason of a row well below its first screen. */
export async function raiseApprovalCard(core: Core): Promise<{ title: string; reading: string }> {
  await clearPhoneCards(core);
  const first = CLUB_DESK_NINE.slice(0, 8);
  const ids = first.map((call, n) => ask(core, call, n + 1));
  const { cards } = core.services.supervisor;
  cards.flushBroadcast();
  return { title: cards.get(ids[0] ?? "")?.title ?? "", reading: first[5]?.reason ?? "" };
}

/** The ninth call joins; answers the card's new title and the tag on the joined row. */
export function joinApprovalCard(core: Core): { title: string; joined: string } {
  const id = ask(core, CLUB_DESK_NINE[8] as StandInCall, 9);
  const { cards } = core.services.supervisor;
  cards.flushBroadcast();
  return { title: cards.get(id)?.title ?? "", joined: m.secretsRowsJoined() };
}

let desk = "";
const callDesk = async (core: Core, call: StandInCall) => {
  const answer = await core.services.integrations.call(
    { kind: "firstmate" },
    CLUB_DESK_NAME,
    call.action,
    call.input,
    call.reason,
  );
  core.services.supervisor.cards.flushBroadcast();
  return answer.text;
};
/** Putting a card away only puts it aside, so the earlier part's card stays listed beside this one. */
let earlier = new Set<string>();
const approvalCards = async (core: Core) =>
  (await core.dispatch("inf:cards:list", [])).filter((card) =>
    card.id.startsWith("integration-ask-"),
  );
const deskCard = async (core: Core) => {
  const mine = (await approvalCards(core)).filter((card) => !earlier.has(card.id));
  if (mine.length > 1) throw new Error(`One card expected: ${mine.map((card) => card.title)}`);
  return mine[0]?.title;
};

/** Eight real calls held for the stand-in desk, a program on the test home that writes down each call it gets. */
export async function raisePressedCard(core: Core): Promise<Record<string, unknown>> {
  await clearPhoneCards(core);
  earlier = new Set((await approvalCards(core)).map((card) => card.id));
  desk = join(mkdtempSync(join(tmpdir(), "infinitary-phone-desk-")), "desk.json");
  writeFileSync(desk, JSON.stringify({ notes: [], tools: [...CLUB_DESK_TOOLS] }));
  await core.services.integrations.add("mcp", {
    name: CLUB_DESK_NAME,
    runs: `'${process.execPath}' '${join(process.cwd(), "tests/helpers/mcpStandIn.ts")}' stdio modern '${desk}'`,
  });
  const answers: string[] = [];
  for (const call of CLUB_DESK_NINE.slice(0, 8)) answers.push(await callDesk(core, call));
  const [ana, bram] = CLUB_DESK_NINE as readonly [StandInCall, StandInCall];
  const title = await deskCard(core);
  if (!title?.includes("8")) throw new Error(`No card of eight calls: ${title} ${answers}`);
  return {
    title,
    opener: m.cardAskShowAll({ count: [...(ana.input.body as string)].length }),
    opened: "Your table is number four, beside the lemon trees.",
    above: ana.reason,
    left: bram.reason,
    answers,
  };
}

export async function joinPressedCard(core: Core): Promise<Record<string, unknown>> {
  const answer = await callDesk(core, CLUB_DESK_NINE[8] as StandInCall);
  return { title: await deskCard(core), answer };
}

/** What the desk was asked, oldest first, beside the eight calls that stayed ticked. */
export async function pressedCardRan(core: Core): Promise<Record<string, unknown>> {
  const ran = (JSON.parse(readFileSync(desk, "utf8")) as NotesBook).notes;
  const ticked = CLUB_DESK_NINE.filter((_, row) => row !== 1).map(({ action, input }) =>
    toolCallNote(action, input),
  );
  const card = await deskCard(core);
  return {
    done: ran.length >= ticked.length && card === undefined,
    asTicked: JSON.stringify(ran) === JSON.stringify(ticked),
    count: ran.length,
    calls: ran.map((note) => note.slice(0, 60)),
    card: card ?? null,
  };
}
