import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { projectPanelItemId, projectPanelShownId } from "../../src/shared/projectPanels";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { cardBody, observeBody, panelBody } from "./frames";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
import { seedClockPanels } from "./personalFixtures";
import { regionShot, windowShot } from "./pictures";
import { promptInput } from "./prompt";
import { ADD_PANEL_PROMPT_MARKER, installPanel } from "./scenarios/installPanel";
import { personalPanels } from "./scenarios/personalPanels";
import { settingRow } from "./settings";
import { pressKey, runFromSearch } from "./windowKeys";

const STATE = "before" as "before" | "after";
const out = () => test.info().outputPath("evidence");
const to = (name: string) => join(out(), `${name}-${STATE}.png`);

test("Observe and project panel pictures", async () => {
  test.setTimeout(600_000);
  mkdirSync(out(), { recursive: true });
  const userDataDir = scratchDir("infinitary-shots-");
  seedClockPanels(userDataDir, [{ title: "Berlin", zone: "Europe/Berlin" }]);
  const folder = join(scratchDir("infinitary-shots-panels-"), "my-clock");
  cpSync("tests/fixtures/personal-skills/tokyo-clock", folder, { recursive: true });
  const file = join(folder, "manifest.json");
  const base = { ...JSON.parse(readFileSync(file, "utf8")), placement: { x: "left", y: "top" }, order: 5, reads: ["tasks.board"] };
  // Before, a folder add with no maker is refused, so the person had to write one.
  writeFileSync(file, JSON.stringify(STATE === "before" ? { ...base, name: "Ana Ruiz", version: "1.0.0" } : base));
  const { app, page, close } = await launchApp({ scenarios: [installPanel, personalPanels], withMockProvider: true, userDataDir, deviceScaleFactor: 2 });
  const addIt = page.getByRole("button", { name: "Add it", exact: true });
  try {
    await resizeWindow(app, page, { width: 1440, height: 900 });
    await waitForFirstmateIdle(page);
    const input = promptInput(page);
    await input.click();
    await input.fill(`${ADD_PANEL_PROMPT_MARKER}${folder}`);
    await input.press("Enter");
    await expect(addIt).toBeVisible({ timeout: 60_000 });
    await waitForFirstmateIdle(page);
    await addIt.click();
    await expect(panelBody(page, "my-clock").locator("body")).toContainText(/\d{1,2}:\d{2}/, { timeout: 60_000 });
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Observe" }).click();
    const row = observeBody(page).locator('[data-observe-mount="my-clock"]');
    await expect(row.locator(".row-badges")).toContainText(STATE === "before" ? "added · Ana Ruiz" : /added$/, { timeout: 30_000 });
    const list = observeBody(page).locator('[data-observe-group="personal"]');
    await list.scrollIntoViewIfNeeded();
    await regionShot(list, to("observe"));
    await windowShot(page, to("observe-window"));
    await page.keyboard.press("Escape");

    const repoDir = scratchDir("infinitary-shots-harbour-");
    const panel = join(repoDir, ".infinitary/panels/deploys");
    mkdirSync(panel, { recursive: true });
    writeFileSync(join(panel, "manifest.json"), JSON.stringify({ title: "Deploys", placement: { x: "left", y: "top" }, reads: ["tasks.board"] }));
    writeFileSync(join(panel, "panel.tsx"), "export default function Panel() {\n  return <p>3 deploys today</p>;\n}\n");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", repoDir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
    git("init", "-q", "-b", "main");
    git("add", "-A");
    git("commit", "-q", "-m", "Start");
    const { repo } = await page.evaluate(
      (path) => window.infinitary.repos.setup({ kind: "adopt", path, name: "harbour" }),
      repoDir,
    );
    const id = projectPanelItemId(repo.id, "deploys");
    await expect
      .poll(() => page.evaluate(async (id) => (await window.infinitary.settings.getProjectPanels()).some((one) => one.id === id), id), { timeout: 90_000 })
      .toBe(true);
    await runFromSearch(app, page, "settings.panels");
    await pressKey(settingRow(page, `project-panel-${id}`).getByRole("switch", { name: "Deploys" }), "Space");
    await expect(addIt).toBeVisible({ timeout: 30_000 });
    await expect(cardBody(page, `Add the Deploys panel ${STATE === "before" ? "by" : "from"} harbour?`).locator("dl").first()).toContainText("Your tasks");
    await addIt.click();
    await expect(addIt).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(panelBody(page, projectPanelShownId(repo.id, "deploys")).locator("body")).toContainText("3 deploys today", { timeout: 60_000 });
    await windowShot(page, to("project-feed"));
  } finally {
    await close();
  }
});
