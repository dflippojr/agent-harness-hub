// Second UI testing pass (#280): keyboard-only navigation, short screens, 200% zoom, a very wide screen and phone
// rotation mid-flow. Defects the pass filed are not asserted here: focus hidden under the phone bars (#283), phone
// pages at 200% text (#284), the desktop tables that scroll inside their card (#281, #282) and the skip link (#287).
import { SECTIONS, expect, expectNoHorizontalOverflow, isPhone, openSection, settingsControls, test } from "./fixtures.mjs";

const desktopOnly = (testInfo) => test.skip(isPhone(testInfo), "resizes a desktop viewport; phones have a fixed device viewport");
const ROTATING_PHONES = ["phone-dark", "pixel-dark"];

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

test("keyboard only: the skip link, the rail and a page's controls, each with a visible focus", async ({ signedIn: page, errors }, testInfo) => {
  desktopOnly(testInfo);
  await openSection(page, "overview");
  // A route change puts focus on main, so the next Tab is the page's first control.
  await expect(page.locator("main")).toBeFocused();
  await page.keyboard.press("Tab");
  expect(await focused(page)).toMatchObject({ tag: "button", name: "Refresh", indicated: true });

  // From the top of the document: the skip link shows when focused, then Tab walks the brand and the rail in order.
  // Activating the skip link is not exercised: it opens Overview (#287).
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
  expect(errors).toEqual([]);
});

test("short screens: every section fits, and the Settings save bar stays on screen with its buttons", async ({ signedIn: page, errors }, testInfo) => {
  desktopOnly(testInfo);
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
  expect(errors).toEqual([]);
});

test("200% zoom at 1280 px and a 2560 px screen: nothing scrolls sideways and lines stay readable", async ({ signedIn: page, errors }, testInfo) => {
  desktopOnly(testInfo);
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
  expect(errors).toEqual([]);
});

test("phone rotation mid-flow keeps an unsaved edit and the More sheet usable", async ({ signedIn: page, errors }, testInfo) => {
  test.skip(!ROTATING_PHONES.includes(testInfo.project.name), "rotation: one WebKit and one Chromium phone");
  const portrait = page.viewportSize();
  const landscape = { width: portrait.height, height: portrait.width };
  await openSection(page, "settings");
  const { turns, saveBar } = settingsControls(page);
  const original = await turns.inputValue();
  const edited = String(Number(original) + 3);
  await turns.fill(edited);
  await expect(saveBar).toContainText("1 unsaved change");
  const more = page.getByRole("button", { name: "More", exact: true });
  const sheet = page.getByRole("navigation", { name: "More sections" });
  await more.click();
  await expect(sheet).toBeVisible();

  // Turn to landscape with the sheet open: it stays open, scrolls inside itself, and its last control is reachable.
  await page.setViewportSize(landscape);
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expectNoHorizontalOverflow(page);
  const signOut = sheet.getByRole("button", { name: "Sign out" });
  await signOut.scrollIntoViewIfNeeded();
  await expect(signOut).toBeInViewport();
  // Back to portrait: Escape closes the sheet, focus returns to More, and nothing covers the page.
  await page.setViewportSize(portrait);
  await page.keyboard.press("Escape");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(more).toBeFocused();
  await expect(sheet).toBeHidden();
  await expectNoHorizontalOverflow(page);
  await expect(turns).toHaveValue(edited);
  await expect(saveBar).toContainText(`sessions.max_turns ${original} → ${edited}`);

  // Rotate again with the sheet closed: the edit survives and the save bar still works.
  await page.setViewportSize(landscape);
  await expect(turns).toHaveValue(edited);
  await page.setViewportSize(portrait);
  await saveBar.getByRole("button", { name: "Discard" }).click();
  await expect(turns).toHaveValue(original);
  await expect(saveBar).toBeHidden();
  expect(errors).toEqual([]);
});
