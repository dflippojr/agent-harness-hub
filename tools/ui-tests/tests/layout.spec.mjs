// Layout over the real daemon's rows: 44 px targets and no sideways scroll on the pages with the densest cards, at a
// phone and a desktop width. One Chromium desktop project resizes; navigation.spec.mjs sweeps every section's overflow
// on every device. The second UI testing pass (#280) added keyboard-only use, short screens, 200% zoom and a very
// wide screen. Defects that pass filed are asserted with their fixes: the skip link (#287) here, focus kept above the
// phone bars (#283) in navigation.spec.mjs and the Spend tables (#282) in overview-spend.spec.mjs.
import {
  SECTIONS, appClaims, armSlot, expect, expectNoHorizontalOverflow, hubApi, openSection, pkce, settingsControls, test, unique,
} from "./fixtures.mjs";

const desktopLight = (testInfo) => test.skip(testInfo.project.name !== "desktop-light", "resizes one desktop project");
const WIDTHS = [390, 1280];

// Every rendered target in `scope` is at least 44 px each way, with Host commands shown and then hidden.
async function expectTargets(page, scope, selector = "button:visible, input:visible, summary:visible") {
  for (const shown of [true, false]) {
    await page.evaluate((on) => document.body.classList.toggle("show-host-commands", on), shown);
    for (const target of await scope.locator(selector).all()) {
      const box = await target.boundingBox();
      const label = await target.evaluate((el) => el.outerHTML.slice(0, 80));
      expect(box.height, label).toBeGreaterThanOrEqual(44);
      expect(box.width, label).toBeGreaterThanOrEqual(44);
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("Pairing requests and Marketplace keep 44 px targets and no sideways scroll", async ({ signedIn: page, request, errors }, testInfo) => {
  desktopLight(testInfo);
  // A claimed and an armed slot beside whatever the instance holds (the seeded requests, other journeys' History).
  const claimed = await armSlot(page);
  await armSlot(page);
  await appClaims(request, claimed.id, pkce().challenge);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await openSection(page, "pairing");
    await expectTargets(page, page.getByRole("main"), "main button:visible, main input:visible");
    await openSection(page, "marketplace");
    await page.getByRole("button", { name: "Set up financial-planner" }).click();
    await expect(page.locator(".market-consent")).toBeVisible();
    await expectTargets(page, page.getByRole("main"), "main button:visible, main input:visible, main summary:visible");
  }
  const { json } = await hubApi(page, "marketplace");
  for (const slot of json.entries.flatMap((e) => e.slots)) {
    await hubApi(page, `pairing/${slot.id}/deny`, { method: "POST", body: { confirm: true } });
  }
  expect(errors).toEqual([]);
});

test("Accounts keeps 44 px targets, and a long login at 320 px stays inside the members table", async ({ signedIn: page, errors }, testInfo) => {
  desktopLight(testInfo);
  const display = unique(testInfo, "Wide");
  await openSection(page, "admin");
  await page.locator("header").getByRole("button", { name: "Add member" }).click();
  const pane = page.locator(".admin-member");
  await pane.getByLabel(/Exact Tailscale login/).fill(`householdmemberwithalonglogin-${Date.now().toString(36)}@example.test`);
  await pane.getByLabel(/Display name/).fill(display);
  await pane.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByRole("heading", { name: display, level: 2 })).toBeVisible();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expect(pane).toContainText("of 20 GiB");
    await expectTargets(page, page.getByRole("main"), "main button:visible, main input:visible, main select:visible, main textarea:visible");
  }
  await page.setViewportSize({ width: 320, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const open = await page.getByRole("button", { name: `Open ${display}` }).boundingBox();
  expect(open.x + open.width).toBeLessThanOrEqual(320);
  expect(errors).toEqual([]);
});

test("Accounts at 1280, 1440 and 1920 px: the members table fits beside the detail, with every Open button inside it", async ({ signedIn: page, errors }, testInfo) => {
  desktopLight(testInfo);
  await openSection(page, "admin");
  const wrap = page.locator(".admin-table .table-wrap");
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const pane = await page.locator(".admin-member").boundingBox();
    const box = await wrap.boundingBox();
    expect(box.x + box.width, `${width}: the detail sits beside the list`).toBeLessThanOrEqual(pane.x);
    const { client, scroll } = await wrap.evaluate((el) => ({ client: el.clientWidth, scroll: el.scrollWidth }));
    expect(scroll, `${width}: the members table does not scroll sideways`).toBeLessThanOrEqual(client);
    const buttons = await wrap.getByRole("button", { name: /^Open / }).all();
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      const open = await button.boundingBox();
      const name = await button.textContent();
      expect(open.x, `${width}: ${name}`).toBeGreaterThanOrEqual(box.x);
      expect(open.x + open.width, `${width}: ${name}`).toBeLessThanOrEqual(box.x + box.width);
    }
  }
  expect(errors).toEqual([]);
});

// Every project at the iPhone SE's 375 px: WebKit on the phone projects, Chromium on the others.
test("200% text at 375 px: every section, its title included, stays within the screen", async ({ signedIn: page, errors }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const overflow = [];
  for (const section of SECTIONS) {
    await openSection(page, section.id);
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    if (section.id === "settings") {
      // A long-lived install's revision, whatever the earlier journeys' saves left (#291 overflowed at "Revision 12").
      await page.locator(".revision-chip").evaluate((el) => { el.textContent = el.textContent.replace(/\d+/, "12345"); });
    }
    const title = await page.getByRole("heading", { name: section.label, level: 1 }).boundingBox();
    expect(title.x + title.width, `${section.label} title`).toBeLessThanOrEqual(375);
    // Every section is swept, and each one that scrolls sideways is named with the elements past the right edge.
    const found = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      past: [...document.querySelectorAll("main *")].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5)
        .filter((el) => { // Not inside a box that scrolls or clips on its own.
          for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
            if (getComputedStyle(up).overflowX !== "visible") return false;
          }
          return true;
        })
        .map((el) => el.outerHTML.slice(0, 80)).slice(0, 3),
    }));
    if (found.scroll > 375) overflow.push(`${section.label}: scrollWidth ${found.scroll}, ${found.past.join(" | ")}`);
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  }
  expect(overflow).toEqual([]);
  expect(errors).toEqual([]);
});

test("Apps puts the detail beside the list from 1200 px, in its place below, with 44 px targets", async ({ signedIn: page, errors }, testInfo) => {
  desktopLight(testInfo);
  await openSection(page, "apps");
  const row = page.locator("tr[data-app-id]").filter({ hasText: "Synthetic App" });
  const id = await row.getAttribute("data-app-id");
  await row.getByRole("button", { name: "Open Synthetic App" }).click();
  const detail = page.locator(`[data-detail-id="${id}"]`);
  await expect(detail.getByRole("heading", { level: 2, name: "Synthetic App" })).toBeFocused();
  await expect(row).toHaveClass(/selected/);
  // Once the caps have loaded (a redraw), the heading keeps focus and the list sits beside the detail.
  await expect(detail.getByLabel(/^Maximum running/)).toBeVisible();
  await expect(detail.getByRole("heading", { level: 2, name: "Synthetic App" })).toBeFocused();
  const [list, pane] = [await page.locator(".apps-keys").boundingBox(), await detail.boundingBox()];
  expect(list.x + list.width).toBeLessThanOrEqual(pane.x);
  await expect(detail.getByLabel("Retention days")).toHaveAttribute("placeholder", "Keep until deleted");

  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(page.locator(".apps-keys")).toBeHidden();
  await detail.getByRole("button", { name: "Back to all apps" }).click();
  await expect(detail).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Open Synthetic App" })).toBeFocused();
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 390) await row.getByRole("button", { name: "Open Synthetic App" }).click();
    await expectTargets(page, page.getByRole("main"), "main button:visible, main input:visible, main a:visible");
  }
  expect(errors).toEqual([]);
});

// The Hub follows prefers-color-scheme (docs/ui-testing.md, "Theme and layout"). These tests run in desktop-light and
// emulate each scheme in turn, checking the effective theme, so dark is exercised without another project gate.
const BACKGROUND = { light: "#f3f4f6", dark: "#000000" };
async function useScheme(page, colorScheme) {
  await page.emulateMedia({ colorScheme });
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()))
    .toBe(BACKGROUND[colorScheme]);
}

// The focused element and whether it shows a focus indicator (an outline or a ring).
const focused = (page) => page.evaluate(() => {
  const el = document.activeElement;
  const style = getComputedStyle(el);
  return {
    tag: el.tagName.toLowerCase(),
    name: (el.getAttribute("aria-label") || el.textContent || "").trim(),
    section: el.dataset.section || null,
    indicated: (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== "none",
  };
});

test("keyboard only, light and dark: the skip link, the rail and a page's controls, each with a visible focus", async ({ signedIn: page, errors }, testInfo) => {
  desktopLight(testInfo);
  for (const colorScheme of ["light", "dark"]) {
    await useScheme(page, colorScheme);
    await openSection(page, "overview");
    // A route change puts focus on main, so the next Tab is the page's first control.
    await expect(page.locator("main")).toBeFocused();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toMatchObject({ tag: "button", name: "Refresh", indicated: true });

    // From the top of the document: the skip link shows when focused, then Tab walks the brand and the rail in order.
    // Activating it is the next test's (#287).
    const skip = page.getByRole("link", { name: "Skip to content" });
    await skip.focus();
    await expect(skip).toBeInViewport();
    expect(await focused(page)).toMatchObject({ tag: "a", name: "Skip to content", indicated: true });
    await page.keyboard.press("Tab");
    expect(await focused(page)).toMatchObject({ tag: "a", name: "Hub" });
    const order = [];
    for (let i = 0; i < SECTIONS.length; i++) {
      await page.keyboard.press("Tab");
      const stop = await focused(page);
      expect(stop.indicated, `${stop.name} shows focus`).toBe(true);
      order.push(stop.section);
    }
    expect(order).toEqual(["overview", "pairing", "apps", "spend", "marketplace", "settings", "modules", "admin"]);

    // Enter on a rail link opens the section and puts focus on main; Tab reaches its controls.
    await page.locator('#nav a[data-section="settings"]').focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
    await expect(page.locator('#nav a[data-section="settings"]')).toHaveAttribute("aria-current", "page");
    await expect(page.locator("main")).toBeFocused();

    // A setting edited by keyboard alone: arrows change it, the save bar's Discard is reachable and restores it.
    const { turns, saveBar } = settingsControls(page);
    const original = await turns.inputValue();
    await turns.focus();
    await page.keyboard.press("ArrowUp");
    await expect(turns).toHaveValue(String(Number(original) + 1));
    await expect(saveBar).toContainText("1 unsaved change");
    const discard = saveBar.getByRole("button", { name: "Discard" });
    for (let i = 0; i < 80 && !(await discard.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(discard).toBeFocused();
    expect((await focused(page)).indicated).toBe(true);
    await page.keyboard.press("Enter");
    await expect(turns).toHaveValue(original);
    await expect(saveBar).toBeHidden();
  }
  expect(errors).toEqual([]);
});

test("the skip link moves focus to the page and keeps the section, its URL and an unsaved Settings edit", async ({ signedIn: page, errors }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-light", "a keyboard journey: one desktop project");
  await openSection(page, "settings");
  const { turns, saveBar } = settingsControls(page);
  const original = await turns.inputValue();
  const edited = String(Number(original) + 4);
  await turns.fill(edited);
  await expect(saveBar).toContainText("1 unsaved change");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await skip.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
  await expect(page).toHaveTitle("Settings · Hub");
  await expect(turns).toHaveValue(edited);
  // The next Tab is the page's first control, not the rail.
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.querySelector("main").contains(document.activeElement))).toBe(true);
  await saveBar.getByRole("button", { name: "Discard" }).click();
  await expect(turns).toHaveValue(original);
  expect(errors).toEqual([]);
});

test("short screens, light and dark: every section fits, and the Settings save bar stays on screen with its buttons", async ({ signedIn: page, errors }, testInfo) => {
  desktopLight(testInfo);
  for (const colorScheme of ["light", "dark"]) {
    await useScheme(page, colorScheme);
    for (const [width, height] of [[1280, 600], [1024, 500], [667, 375]]) {
      await page.setViewportSize({ width, height });
      for (const section of SECTIONS) {
        await openSection(page, section.id);
        await expectNoHorizontalOverflow(page);
      }
      await openSection(page, "settings");
      const { turns, saveBar } = settingsControls(page);
      const original = await turns.inputValue();
      await turns.fill(String(Number(original) + 2));
      await expect(saveBar).toBeVisible();
      const bar = await saveBar.boundingBox();
      expect(bar.y + bar.height, `${width}x${height}: save bar inside the viewport`).toBeLessThanOrEqual(height);
      // Below 900 px the bar sits above the bottom bar, not under it.
      if (width < 900) expect(bar.y + bar.height).toBeLessThanOrEqual((await page.locator("#tabbar").boundingBox()).y);
      for (const name of ["Discard", "Validate", "Save"]) await expect(saveBar.getByRole("button", { name, exact: true })).toBeInViewport();
      // At least half the screen is left for the page above the docked bars.
      expect(bar.y, `${width}x${height}: room above the save bar`).toBeGreaterThanOrEqual(height * 0.5 - 1);
      await saveBar.getByRole("button", { name: "Discard" }).click();
      await expect(turns).toHaveValue(original);
    }
  }
  expect(errors).toEqual([]);
});

test("200% zoom at 1280 px and a 2560 px screen, light and dark: nothing scrolls sideways and lines stay readable", async ({ signedIn: page, errors }, testInfo) => {
  desktopLight(testInfo);
  for (const colorScheme of ["light", "dark"]) {
    await useScheme(page, colorScheme);
    // Root text at 200% (text-size approximation), then 1280 px at 200% browser zoom, which lays out as 640 CSS px.
    await page.setViewportSize({ width: 1280, height: 800 });
    for (const section of SECTIONS) {
      await openSection(page, section.id);
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      await expectNoHorizontalOverflow(page);
      await expect(page.getByRole("heading", { name: section.label, level: 1 })).toBeInViewport();
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    }
    await page.setViewportSize({ width: 640, height: 400 });
    for (const section of SECTIONS) {
      await openSection(page, section.id);
      await expectNoHorizontalOverflow(page);
      await expect(page.locator("#tabbar")).toBeVisible();
    }
    // Very wide: the content keeps a readable maximum width instead of stretching across the screen.
    await page.setViewportSize({ width: 2560, height: 1000 });
    for (const section of SECTIONS) {
      await openSection(page, section.id);
      await expectNoHorizontalOverflow(page);
      const main = await page.locator("main").evaluate((el) => {
        const style = getComputedStyle(el);
        return el.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      });
      expect(main, `${section.label} content width`).toBeLessThanOrEqual(1100);
    }
  }
  expect(errors).toEqual([]);
});
