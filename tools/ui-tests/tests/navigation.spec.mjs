// HUB-01 navigation and layout: every section loads and survives a reload, the theme follows the color scheme, the
// rail is grouped with its footer, phones get the bottom bar and its More sheet, and no page scrolls sideways at 320,
// 375, 768 or 1440 px.
import { SECTIONS, expect, expectNoHorizontalOverflow, hubApi, hubUrl, isPhone, openSection, scheme, settingsControls, test }
  from "./fixtures.mjs";

const BACKGROUND = { light: "#f3f4f6", dark: "#000000" };
const CLI_PARITY_SECTIONS = ["admin", "apps", "marketplace", "modules", "pairing", "settings"];
const TAILNET_BANNER = "Tailnet sign-in needs Owner API 1.26 or later.";

// The Owner API version the daemon reports, and whether it is below the 1.26 tailnet sign-in needs. The pinned daemon
// (3d3b806) reports 1.28; the nightly drift run (.github/workflows/drift.yml) runs these journeys at agent-harness main.
async function ownerApi(page) {
  const { json } = await hubApi(page, "overview");
  expect(["no_tailnet_signin", "supported"]).toContain(json.ownership.compatibility);
  return { version: json.ownership.api_version, belowTailnet: json.ownership.compatibility === "no_tailnet_signin" };
}

async function expectTapTargets(scope, context) {
  const targets = scope.locator("button:visible, a:visible, summary:visible, label:has([role=switch]):visible, .command:visible");
  for (const target of await targets.all()) {
    const { name, iconOnly } = await target.evaluate((el) => {
      const visibleLabel = el.cloneNode(true);
      visibleLabel.querySelectorAll("svg, .visually-hidden, [hidden]").forEach((child) => child.remove());
      return {
        name: `${el.tagName.toLowerCase()} ${el.getAttribute("aria-label") || el.textContent.trim() || el.title}`,
        iconOnly: el.matches("button") && !visibleLabel.textContent.trim(),
      };
    });
    const box = await target.boundingBox();
    expect(box.height, `${context}: ${name} height`).toBeGreaterThanOrEqual(44);
    if (iconOnly) expect(box.width, `${context}: ${name} width`).toBeGreaterThanOrEqual(44);
  }
}

test("each section loads, is marked current and survives a reload", async ({ signedIn: page, errors }, testInfo) => {
  await expect(page.getByRole("switch", { name: "Show host commands", includeHidden: true })).not.toBeChecked();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()))
    .toBe(BACKGROUND[scheme(testInfo)]);
  for (const section of SECTIONS) {
    await openSection(page, section.id);
    if (CLI_PARITY_SECTIONS.includes(section.id)) {
      await expect(page.getByRole("button", { name: /^Host commands?$/ }).first(),
        `${section.label} offers CLI parity with the switch off`).toBeVisible();
    }
    await expect(page).toHaveTitle(`${section.label} · Hub`);
    await expect(page.locator(`#nav a[data-section="${section.id}"]`)).toHaveAttribute("aria-current", "page");
    await page.reload();
    await expect(section.ready(page).first()).toBeVisible();
  }
  expect(errors).toEqual([]);
});

test("the rail groups the sections, shows the daemon chip and banner, and remembers the host-commands switch", async ({ signedIn: page, errors }, testInfo) => {
  test.skip(isPhone(testInfo), "phones have the bottom bar instead of the rail; the phone test covers it");
  const nav = page.getByRole("navigation", { name: "Sections" });
  await expect(page.locator("#tabbar")).toBeHidden();
  await expect(nav.getByRole("list", { name: "Access" }).getByRole("link"))
    .toHaveText([/^Pairing requests/, "Apps", "Spend", "Marketplace"]);
  await expect(nav.getByRole("list", { name: "Daemon" }).getByRole("link"))
    .toHaveText(["Settings", "Modules", "Accounts and maintenance"]);
  // Live, with the daemon's Owner API version; below 1.26 a banner says tailnet sign-in needs a newer daemon.
  const api = await ownerApi(page);
  await expect(nav.getByRole("status")).toHaveText(`Daemon live · API ${api.version}`);
  const slot = page.locator("main > .page-head + #banner-slot");
  const tailnet = slot.getByRole("status").filter({ hasText: TAILNET_BANNER });
  await expect(tailnet).toHaveCount(api.belowTailnet ? 1 : 0);
  // Overview's answer is held in memory: the banner stays under every page head without new reads.
  await nav.getByRole("link", { name: "Apps", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  await expect(tailnet).toHaveCount(api.belowTailnet ? 1 : 0);

  // Host commands (#70): off by default, each action's CLI equivalent waits behind its Host command button.
  const host = nav.getByRole("switch", { name: "Show host commands" });
  const keysList = page.getByText("harness keys list", { exact: true });
  const reveal = page.getByRole("main").getByRole("button", { name: "Host commands", exact: true }).first();
  await expect(host).not.toBeChecked();
  await expect(keysList).toBeHidden();
  await expect(reveal).toHaveAttribute("aria-expanded", "false");
  await reveal.click();
  await expect(reveal).toHaveAttribute("aria-expanded", "true");
  await expect(keysList).toBeVisible();
  await reveal.click();
  await expect(keysList).toBeHidden();
  // The switch shows every command in place of the buttons, and the browser remembers it.
  await host.check();
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(["hub.hostCommands"]);
  await expect(page.locator("body")).toHaveClass(/show-host-commands/);
  await expect(keysList).toBeVisible();
  await expect(reveal).toBeHidden();
  await page.reload();
  await expect(host).toBeChecked();
  await expect(keysList).toBeVisible();
  await host.uncheck();
  // Turning the switch off removes its key; no other browser preferences or credentials are stored here.
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  await page.reload();
  await expect(host).not.toBeChecked();
  await expect(keysList).toBeHidden();
  expect(await nav.getByRole("button", { name: "Sign out" }).boundingBox()).toBeTruthy();
  expect(errors).toEqual([]);
});

test("no horizontal overflow at 320, 375, 768 and 1440 px", async ({ signedIn: page, errors }, testInfo) => {
  test.skip(isPhone(testInfo), "breakpoints are swept from the desktop projects; phones check their own width");
  for (const section of SECTIONS) {
    await openSection(page, section.id);
    for (const width of [320, 375, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => window.innerWidth)).toBe(width);
      await expectNoHorizontalOverflow(page);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  expect(errors).toEqual([]);
});

test("phone: pages fit the device width and the bottom bar navigates", async ({ signedIn: page, errors }, testInfo) => {
  test.skip(!isPhone(testInfo), "phone projects only");
  for (const section of SECTIONS) {
    await openSection(page, section.id);
    await expectNoHorizontalOverflow(page);
    await expectTapTargets(page.getByRole("main"), section.label);
    await page.getByRole("button", { name: "More", exact: true }).click();
    const drawer = page.getByRole("navigation", { name: "More sections" });
    await expect(drawer).toBeVisible();
    // Measure the open sheet after its slide transition, avoiding fractional transformed boxes in WebKit.
    await drawer.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
    await expectTapTargets(drawer, `${section.label} drawer`);
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
  }
  const bar = page.getByRole("navigation", { name: "Sections" });
  const more = bar.getByRole("button", { name: "More" });
  const sheet = page.getByRole("navigation", { name: "More sections" });
  await page.goto(`${hubUrl()}/#/overview`);
  await expect(bar.getByRole("link")).toHaveText(["Overview", /^Pairing/, "Apps"]);
  await expect(bar.getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
  // No rail and no drawer: the daemon chip sits beside the page title, and the sheet is closed.
  const { version } = await ownerApi(page);
  await expect(page.locator("main > .page-head").getByRole("status")).toHaveText(`Daemon live · API ${version}`);
  await expect(page.locator("#nav")).toBeHidden();
  await bar.getByRole("link", { name: "Apps" }).click();
  await expect(page.getByRole("heading", { name: "Apps", level: 1 })).toBeVisible();
  await expect(bar.getByRole("link", { name: "Apps" })).toHaveAttribute("aria-current", "page");

  // More opens the rest of the sections as a sheet, with the footer's switch and Sign out.
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(sheet.getByRole("link"))
    .toHaveText(["Spend", "Marketplace", "Settings", "Modules", "Accounts and maintenance"]);
  await expect(sheet.getByRole("switch", { name: "Show host commands" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Sign out" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(more).toBeFocused();
  await expect(sheet).toBeHidden();
  // A section from the sheet closes it and lights up More.
  await more.click();
  await sheet.getByRole("link", { name: "Modules" }).click();
  await expect(page.getByRole("heading", { name: "Modules", level: 1 })).toBeVisible();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(more).toHaveClass(/current/);
  await expect(page.locator('#nav a[data-section="modules"]')).toHaveAttribute("aria-current", "page");
  expect(errors).toEqual([]);
});

// Where Tab put focus, against the fixed bottom bar (phones) and the Settings save bar (WCAG 2.2 SC 2.4.11, #283). A
// control in one of those bars, or in the rail, is the bar itself, not something under it.
async function focusAboveBars(page) {
  return page.evaluate(async () => {
    // WebKit scrolls a focused text field into view a frame or so after the Tab: measure where it settles.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const el = document.activeElement;
    const dock = document.querySelector(".settings-dock");
    const label = el.getAttribute("aria-label") || el.labels?.[0]?.textContent || el.textContent || "";
    const name = `${el.tagName.toLowerCase()} ${label.trim().replace(/\s+/g, " ").slice(0, 40)}`;
    if (el === document.body || el.matches("main") || el.closest("#tabbar, #nav, .settings-dock")) return { name, inBar: true };
    const box = el.getBoundingClientRect();
    const tabbar = document.getElementById("tabbar");
    // Fixed, so it has no offsetParent even when shown: below 900 px it is laid out, on a desktop it is display: none.
    const bar = tabbar.getClientRects().length ? tabbar.getBoundingClientRect().top : window.innerHeight;
    const save = dock && !dock.hidden ? dock.getBoundingClientRect().top : Infinity;
    return { name, inBar: false, bottom: Math.round(box.bottom), limit: Math.round(Math.min(bar, save)) };
  });
}

test("keyboard focus stays above the bottom bar and the Settings save bar: phones upright and sideways, a short desktop",
  async ({ signedIn: page, errors }, testInfo) => {
    // The iPhone projects also turn sideways (667x375); the desktop ones use a short window (1024x500), where only the
    // save bar can cover a control.
    const portrait = page.viewportSize();
    const sizes = !isPhone(testInfo) ? [{ width: 1024, height: 500 }]
      : testInfo.project.name.startsWith("phone") ? [portrait, { width: portrait.height, height: portrait.width }]
        : [portrait];
    const { turns, saveBar } = settingsControls(page);
    const hidden = [];
    for (const size of sizes) {
      await page.setViewportSize(size);
      for (const id of ["settings", "apps"]) {
        if (id === "settings") await openSection(page, id);
        else {
          // From Settings by the bottom bar or the rail, without a reload: the room kept for the save bar goes with the
          // page.
          await page.locator('#tabbar a[data-section="apps"]:visible, #nav a[data-section="apps"]:visible').click();
          await expect(page.getByRole("heading", { name: "Paired apps and keys" })).toBeVisible();
          expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--savebar-reserve"))).toBe("");
          await page.locator("main").focus();
        }
        if (id === "settings") {
          // An unsaved edit shows the save bar, which sticks above the bottom bar; focus starts back at main.
          await turns.fill(String(Number(await turns.inputValue()) + 1));
          await expect(saveBar).toBeVisible();
          await page.locator("main").focus();
        }
        for (let i = 0; i < 35; i++) {
          await page.keyboard.press("Tab");
          const stop = await focusAboveBars(page);
          if (!stop.inBar && stop.bottom > stop.limit) {
            hidden.push(`${id} ${size.width}x${size.height} ${stop.name}: bottom ${stop.bottom} > ${stop.limit}`);
          }
        }
      }
    }
    expect(hidden).toEqual([]);
    expect(errors).toEqual([]);
  });

test("phone: a tap on the backdrop closes More and returns focus; taps inside the sheet leave it open",
  async ({ signedIn: page, errors }, testInfo) => {
    test.skip(!["phone-dark", "pixel-dark"].includes(testInfo.project.name), "touch: one WebKit and one Chromium phone");
    await openSection(page, "modules");
    const more = page.getByRole("button", { name: "More" });
    const sheet = page.getByRole("navigation", { name: "More sections" });
    await more.tap();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    // Above the sheet, on the dimmed page. Chromium only: WebKit's touch emulation sends no click for a tap on the
    // backdrop, which the shell's document click handler needs (to check on a real iPhone).
    if (testInfo.project.name === "pixel-dark") {
      await page.touchscreen.tap(Math.round(page.viewportSize().width / 2), 60);
      await expect(more).toHaveAttribute("aria-expanded", "false");
      await expect(more).toBeFocused();
    } else await page.keyboard.press("Escape");
    // A group label is inside the sheet but is neither a link nor a footer control.
    await more.tap();
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
    await page.locator("#nav .nav-group").first().tap();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await sheet.getByRole("link", { name: "Settings" }).tap();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(page).toHaveURL(/#\/settings$/);
    // A tab in the bar closes the sheet too.
    await more.tap();
    await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Apps" }).tap();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(page).toHaveURL(/#\/apps$/);

    // Rotation mid-flow (second UI testing pass, #280): an unsaved Settings edit and the open sheet survive turning
    // the phone to landscape and back, the sheet's last control stays reachable, and Escape still closes it.
    const portrait = page.viewportSize();
    const landscape = { width: portrait.height, height: portrait.width };
    await openSection(page, "settings");
    const { turns, saveBar } = settingsControls(page);
    const original = await turns.inputValue();
    const edited = String(Number(original) + 3);
    await turns.fill(edited);
    await expect(saveBar).toContainText("1 unsaved change");
    await more.tap();
    await expect(sheet).toBeVisible();
    await page.setViewportSize(landscape);
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expectNoHorizontalOverflow(page);
    const signOut = sheet.getByRole("button", { name: "Sign out" });
    await signOut.scrollIntoViewIfNeeded();
    await expect(signOut).toBeInViewport();
    await page.setViewportSize(portrait);
    await page.keyboard.press("Escape");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(more).toBeFocused();
    await expect(sheet).toBeHidden();
    await expectNoHorizontalOverflow(page);
    await expect(turns).toHaveValue(edited);
    await expect(saveBar).toContainText(`sessions.max_turns ${original} → ${edited}`);
    // Again with the sheet closed; then Discard puts the setting back.
    await page.setViewportSize(landscape);
    await expect(turns).toHaveValue(edited);
    await page.setViewportSize(portrait);
    // The skip link with the sheet open (#287): the sheet closes and focus lands on the page, not back on More; the
    // section and its unsaved edit stay.
    await turns.fill(edited);
    await more.tap();
    await expect(sheet).toBeVisible();
    await page.getByRole("link", { name: "Skip to content" }).focus();
    await page.keyboard.press("Enter");
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator("main")).toBeFocused();
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(turns).toHaveValue(edited);
    await saveBar.getByRole("button", { name: "Discard" }).click();
    await expect(turns).toHaveValue(original);
    await expect(saveBar).toBeHidden();
    expect(errors).toEqual([]);
  });

test("live resize keeps a partly filled form and a working bottom bar", async ({ signedIn: page, errors }, testInfo) => {
  test.skip(isPhone(testInfo), "desktop projects resize; phones have a fixed device viewport");
  await openSection(page, "settings");
  const turns = page.getByRole("spinbutton", { name: "Maximum turns" });
  const original = await turns.inputValue();
  await turns.fill(String(Number(original) + 7));
  const more = page.getByRole("button", { name: "More" });
  for (const width of [1280, 1024, 768, 414, 375]) await page.setViewportSize({ width, height: 900 });
  await expect(more).toBeVisible();
  await expect(page.locator("main > .page-head > #daemon-chip")).toBeVisible();
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("link", { name: "Modules" })).toBeVisible();
  for (const width of [768, 1024, 1440]) await page.setViewportSize({ width, height: 900 });
  await expect(more).toBeHidden();
  await expect(turns).toHaveValue(String(Number(original) + 7));
  await expectNoHorizontalOverflow(page);
  // The rail works, the daemon chip is back in its footer, and nothing left from the sheet covers the page.
  await expect(page.getByRole("navigation", { name: "Sections" }).getByRole("status")).toBeVisible();
  await turns.click();
  await expect(turns).toBeFocused();
  await page.getByRole("link", { name: "Modules" }).click();
  await expect(page.getByRole("heading", { name: "Modules", level: 1 })).toBeVisible();
  expect(errors).toEqual([]);
});
