import { formatUsd } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  VIDEO_MODELS,
  VIDEO_PRICES,
  type VideoGenerationChoice,
  type VideoModel,
  videoModelSchema,
} from "@shared/videoGeneration";
import { useEffect } from "react";
import { Switch } from "../design";
import { FIRSTMATE_SELECT_STYLE } from "./GeneralTab";
import { InfoMark } from "./InfoMark";
import { ROW_GAP, SECTION_GAP, SETTINGS_QUIET_TEXT, SectionLabel, SettingRow } from "./settingRows";
import { useDeviceSignIns } from "./useDeviceSignIns";
import { useSettingSave } from "./useSettingSave";

// i18n-exempt: a product's own name
const GROK = "Grok";

// i18n-exempt: xAI's own names for its models
const MODEL_NAMES: Record<VideoModel, string> = {
  full: "Grok Imagine Video 1.5",
  lite: "Grok Imagine Video 1.5 Lite",
};

/** A model as the chooser lists it, with what a second costs at the quality a video has unless asked otherwise. */
function modelLabel(model: VideoModel): string {
  const name = MODEL_NAMES[model];
  return m.settingsVideoGenerationModelPrice({
    name: model === "full" ? m.settingsVideoGenerationModelStandard({ name }) : name,
    price: formatUsd(VIDEO_PRICES[model]["720p"], 2),
  });
}

/**
 * The Video generation list (docs/video-generation.md): Grok's one row with
 * its switch and, under it while it is on, the model every video uses, laid
 * out as the Live voice settings lay out a picked model's. It shows only
 * while a Grok subscription that is on is connected here or on a computer
 * that runs work, so it is read again whenever those accounts change
 * (`accountsKey` here, `thereKey` on the computers).
 */
export function VideoGenerationSection({ accountsKey }: { accountsKey: string }) {
  const save = useSettingSave(() => window.infinitary.settings.getVideoGeneration());
  const thereKey = useDeviceSignIns()
    .flatMap((device) =>
      (device.signIns?.accounts ?? []).map(
        (account) => `${account.providerId}:${account.id}:${account.enabled ? 1 : 0}`,
      ),
    )
    .join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the keys are the reason to read again
  useEffect(() => {
    void save.refresh();
  }, [save.refresh, accountsKey, thereKey]);
  if (!save.value) return null;
  const { shown, allowed, model } = save.value;
  // Read, with no row to show: a hidden block takes no room on the board.
  if (!shown) return <section data-intelligence-block="video-generation" hidden />;
  const set = (change: VideoGenerationChoice) =>
    void save.save(() =>
      window.infinitary.settings.setVideoGeneration(change).catch(() => {
        throw new Error(m.settingsVideoGenerationSaveFailed());
      }),
    );
  return (
    // A section of its own under Image generation: the board spaces its
    // blocks by a row's gap, so the rest of a section's gap is added here.
    <section
      data-intelligence-block="video-generation"
      style={{
        display: "flex",
        flexDirection: "column",
        marginBlockEnd: `calc(${SECTION_GAP} - ${ROW_GAP})`,
      }}
    >
      <SectionLabel>{m.settingsVideoGenerationHeading()}</SectionLabel>
      <p
        style={{
          margin: 0,
          marginBottom: ROW_GAP,
          fontSize: "var(--text-sm)",
          color: SETTINGS_QUIET_TEXT,
        }}
      >
        {m.settingsVideoGenerationIntro()}
      </p>
      <SettingRow
        id="video-generation-grok"
        error={save.error}
        title={GROK}
        description={`${m.settingsImageGenerationGrokUses()} · ${m.settingsVideoGenerationGrokWhere()}`}
        control={
          <Switch
            aria-label={m.settingsVideoGenerationAllow({ source: GROK })}
            checked={allowed}
            onChange={(grok) => set({ grok })}
          />
        }
        detail={
          allowed ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "var(--space-2)",
                flexWrap: "wrap",
                minWidth: 0,
                paddingBlockStart: "var(--space-2)",
              }}
            >
              <span
                id="video-generation-model"
                style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}
              >
                {m.settingsVideoGenerationModel()}
              </span>
              <select
                aria-labelledby="video-generation-model"
                data-video-generation-model=""
                value={model}
                onChange={(event) => set({ model: videoModelSchema.parse(event.target.value) })}
                style={{ ...FIRSTMATE_SELECT_STYLE, fontFamily: "var(--font-ui)" }}
              >
                {VIDEO_MODELS.map((each) => (
                  <option key={each} value={each}>
                    {modelLabel(each)}
                  </option>
                ))}
              </select>
              <InfoMark words={m.settingsVideoGenerationModelNote()} />
            </div>
          ) : null
        }
      />
    </section>
  );
}
