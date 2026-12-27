import { ALLOW_VALUE, allowFieldOf } from "@shared/integrations";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { channelFixture, shell } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { fakeCrewmate, setup } from "../../../tests/helpers/crewHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationBinding } from "../integrations/binding";
import { IntegrationsService } from "../integrations/service";
import { IntegrationSettingsStore } from "../integrations/store";
import { seedTask } from "../tasks/seedTask";

const { openChannel } = channelFixture(bundleAxiProcess);

it.each([true, false])(
  "a crewmate changes its waiting call by its own command (ticked: %s)",
  async (ticked) => {
    const sent: string[] = [];
    const binding = {
      kind: "mcp",
      connections: () => [
        {
          id: "mcp-mail",
          name: "Studio mail",
          account: "sam",
          health: "ok",
          actions: [
            {
              name: "send_email",
              label: "Send an email",
              effect: "sends",
              description: "Sends.",
              input: z.strictObject({ to: z.string(), body: z.string() }),
            },
          ],
        },
      ],
      check: async () => {},
      remove: () => {},
      call: async (_id: string, _action: string, input: unknown) => {
        sent.push(JSON.stringify(input));
        return { text: "Sent." };
      },
    } as unknown as IntegrationBinding;
    let service!: IntegrationsService;
    const h = setup(fakeCrewmate(), {
      sendTakenIntegrationAsk: (...given: Parameters<IntegrationsService["sendTaken"]>) =>
        service.sendTaken(...given),
    } as never);
    service = new IntegrationsService({
      bindings: [binding],
      store: new IntegrationSettingsStore(scratchDir("infinitary-proof-")),
      asks: {
        keep: (task, ask, replaces) => h.tasks.delivery.keepWriteAsk(task, ask, replaces),
        present: (task, ask) => h.supervisor.integrationAsks.askIntegration(task, ask),
        take: (task, id) => h.tasks.delivery.takeWriteAsk(task, id),
        record: (task, id, outcome) => h.tasks.delivery.recordWriteAskOutcome(task, id, outcome),
      },
    });
    seedTask(h.tasks, { id: "t-mail", title: "Invite the guests", status: "running" });
    seedTask(h.tasks, { id: "t-other", title: "Book the hall", status: "running" });
    vi.spyOn(h.supervisor.steer, "steerCrewmate").mockResolvedValue("steered" as never);
    const channel = await openChannel();
    const mine = channel.grant("t-mail", { integrations: service.forTask("t-mail") });
    const other = channel.grant("t-other", { integrations: service.forTask("t-other") });
    const call = async (granted: typeof mine, to: string, body: string, replaces?: string) => {
      const args = [
        "call",
        "Studio mail",
        "send_email",
        JSON.stringify({ to, body }),
        "--reason",
        `Tell ${to} about the party.`,
        ...(replaces ? ["--replaces", replaces] : []),
      ];
      const got = await shell(granted, args, {}, "infinitary-integrations-axi");
      console.log(
        `$ infinitary-integrations-axi ${args.join(" ")}\nexit ${got.exitCode}\n${got.stdout}`,
      );
      return got;
    };
    const card = () => {
      const [one, ...more] = h.supervisor.cards
        .snapshot()
        .filter((c) => c.id.startsWith("integration-ask-"));
      expect(more).toEqual([]);
      if (!one) throw new Error("no approval card is up");
      return one;
    };
    const rows = () =>
      [...card().body.matchAll(/data-inf-ask-row="([^"#]+)/g)].map((m) => m[1] ?? "");

    await call(mine, "ana", "Friday");
    await call(mine, "bram", "Friday");
    const before = rows();
    expect(before).toHaveLength(2);
    const older = card().offerId;
    await call(mine, "ana", "Saturday", before[0]);
    expect(rows()).toEqual(before);
    expect(card().body).toContain("Saturday");
    const refused = await call(other, "ana", "Sunday", before[0]);
    expect(refused.stdout).toContain(`replaces names ask ${before[0]}`);
    expect(rows()).toEqual(before);
    expect(card().body).not.toContain("Sunday");
    const press = (offerId: string | undefined) =>
      h.supervisor.cardActions.act(
        card().id,
        "once",
        "chrome",
        {
          answers: rows().map((id, i) => ({
            name: allowFieldOf(id),
            values: i === 0 && !ticked ? [] : [ALLOW_VALUE],
            changed: i === 0 && !ticked,
          })),
        },
        { id: "gesture-0001", offerId },
      );
    expect(() => press(older)).toThrow();
    expect(sent).toEqual([]);
    press(card().offerId);
    await vi.waitFor(() => expect(sent).toHaveLength(ticked ? 2 : 1), { timeout: 5000 });
    console.log(`ticked ${ticked}; sent: ${sent.join(" ")}`);
    expect(sent).toEqual([
      ...(ticked ? ['{"to":"ana","body":"Saturday"}'] : []),
      '{"to":"bram","body":"Friday"}',
    ]);
  },
);
