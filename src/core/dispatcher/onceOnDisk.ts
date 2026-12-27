import * as m from "@shared/i18n/messages.generated";
import { invokeContract } from "@shared/ipc";
import type { CoreDispatch } from "../dispatcher";

/**
 * `answer`, with each change answered only once what it saved is on the disk
 * (`OnDisk`; docs/architecture.md, "An answer waits for the disk"). A read
 * answers at once, and so does a refusal.
 *
 * A work computer's events promise nothing about the disk but what they say is
 * kept, which `PlacedRequests` syncs itself: waiting here too would have every
 * batch of a running turn's words sync the record.
 */
export function onceOnDisk(answer: CoreDispatch, onDisk: () => Promise<void>): CoreDispatch {
  return ((channel, rawArgs, actor, viewer) => {
    const answered = answer(channel, rawArgs, actor, viewer);
    if (invokeContract[channel]?.effect !== "change" || channel === "inf:work:events")
      return answered;
    return answered.then(async (value) => {
      try {
        await onDisk();
      } catch (cause) {
        throw new Error(m.recordNotOnDisk(), { cause });
      }
      return value;
    });
  }) as CoreDispatch;
}
