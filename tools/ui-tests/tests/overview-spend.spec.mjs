// Overview (Hub design 4) and Spend, the two sections no journey drove before the second UI testing pass (#280):
// Overview's status tiles, capabilities and details over the real daemon, its Refresh and Manage modules link; Spend's
// sortable App usage table by mouse and keyboard, its Backends table and Refresh. Both are read-only.
import { expect, functionalProject, hubApi, openSection, test } from "./fixtures.mjs";

test("Overview shows this Hub, the daemon and its settings, and links to Modules", async ({ signedIn: page, errors }, testInfo) => {
  functionalProject(testInfo);
  await openSection(page, "overview");
  const { json } = await hubApi(page, "overview");
  const tiles = page.getByRole("group", { name: "Status" });
  const hub = tiles.getByRole("region", { name: "This Hub" });
  await expect(hub).toContainText("Claimed");
  await expect(hub).toContainText("UI test Hub");
  await expect(hub).toContainText(`Key ${json.claim.key_id}`);
  const daemon = tiles.getByRole("region", { name: "Daemon" });
  await expect(daemon).toContainText("Healthy");
  await expect(daemon).toContainText(`Owner API ${json.ownership.api_version}`);
  // Other journeys save settings revisions on the shared instance, so only the shape is fixed.
  await expect(tiles.getByRole("region", { name: "Settings" })).toContainText(/Revision \d+/);
  await expect(tiles.getByRole("region", { name: "Settings" })).toContainText("Restart is manual here");

  // Capabilities: the module chips count what the daemon reports, and the core line opens to list each one.
  const caps = page.getByRole("region", { name: "Capabilities" });
  const modules = Object.values(json.capabilities.modules);
  await expect(caps).toContainText(`Modules · ${modules.filter(Boolean).length} of ${modules.length} on`);
  const required = Object.keys(json.capabilities.required);
  const core = caps.locator("details.core");
  await expect(core.locator("summary")).toHaveText(`All ${required.length} core capabilities present`);
  await expect(core).not.toHaveAttribute("open");
  await core.locator("summary").click();
  await expect(core.getByRole("listitem")).toHaveCount(required.length);
  await expect(caps).toContainText("None configured.");

  // Details: the loopback daemon address and the name it records for this Hub.
  const details = page.getByRole("region", { name: "Details" });
  await expect(details).toContainText(process.env.HUB_UI_DAEMON_URL);
  await expect(details).toContainText("Yes, as “UI test Hub”");

  // Refresh reads again and stamps the time; Manage modules opens Modules.
  const status = page.locator("main > .page-head .refreshed");
  await expect(status).toContainText(/^Updated .+ · every 30 s$/);
  const reread = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/overview" && r.ok());
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await reread;
  await expect(status).toContainText(/^Updated /);
  await caps.getByRole("link", { name: "Manage modules" }).click();
  await expect(page).toHaveURL(/#\/modules$/);
  await expect(page.getByRole("heading", { name: /^Installed/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("Spend sorts App usage by any column, by mouse and keyboard, and refreshes", async ({ signedIn: page, errors }, testInfo) => {
  functionalProject(testInfo);
  await openSection(page, "spend");
  const usage = page.getByRole("table", { name: "App usage, sortable by any column" });
  const header = (name) => usage.getByRole("columnheader").filter({ has: page.getByRole("button", { name, exact: false }) });
  const app = usage.getByRole("button", { name: /^App/ });
  const requests = usage.getByRole("button", { name: /^Requests/ });

  // Cost descending by default; the seeded Synthetic App is listed with its session caps.
  await expect(header(/^Cost \(USD\)/)).toHaveAttribute("aria-sort", "descending");
  await expect(header(/^App/)).toHaveAttribute("aria-sort", "none");
  const synthetic = usage.locator("tr[data-app-id]").filter({ hasText: "Synthetic App" });
  await expect(synthetic).toContainText(/Running \d+\/\d+ · queued \d+\/\d+/);

  // A click sorts a text column ascending; a second click reverses it.
  await app.click();
  await expect(header(/^App/)).toHaveAttribute("aria-sort", "ascending");
  await expect(header(/^Cost \(USD\)/)).toHaveAttribute("aria-sort", "none");
  const names = () => usage.locator("tbody tr > th").evaluateAll((cells) => cells.map((c) => c.firstChild.textContent.toLowerCase()));
  const ascending = await names();
  expect(ascending).toEqual([...ascending].sort((a, b) => a.localeCompare(b)));
  await app.click();
  await expect(header(/^App/)).toHaveAttribute("aria-sort", "descending");

  // Keyboard: Enter and Space sort, and focus stays on the redrawn button.
  await requests.focus();
  await page.keyboard.press("Enter");
  await expect(header(/^Requests/)).toHaveAttribute("aria-sort", "descending");
  await expect(usage.getByRole("button", { name: /^Requests/ })).toBeFocused();
  await page.keyboard.press(" ");
  await expect(header(/^Requests/)).toHaveAttribute("aria-sort", "ascending");
  await expect(usage.getByRole("button", { name: /^Requests/ })).toBeFocused();

  // Backends: today and 7 days per backend; a local model shows no cost.
  const backends = page.getByRole("table", { name: "Backend usage today and over the last 7 days" });
  await expect(backends.getByRole("columnheader")).toHaveText(["Backend", "Today requests", "Today tokens", "Today cost",
    "7 days requests", "7 days tokens", "7 days cost"]);
  await expect(backends.locator("tr[data-backend]").first()).toBeVisible();

  // Refresh spend reads again and keeps the chosen sort.
  const reread = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/spend" && r.ok());
  await page.getByRole("button", { name: "Refresh spend" }).click();
  await reread;
  await expect(page.getByRole("button", { name: "Refresh spend" })).toBeEnabled();
  await expect(header(/^Requests/)).toHaveAttribute("aria-sort", "ascending");
  await expect(page.locator("main .refreshed")).toContainText("Refreshes every minute while this tab is visible.");
  expect(errors).toEqual([]);
});

// #282: at desktop widths both Spend tables fit the content column, so the Backends table's "7 days cost" column is
// not clipped behind a sideways scroll. Below 700 px the tables may still scroll inside their own box.
test("Spend tables fit the content column at 1280 and 1440 px wide", async ({ signedIn: page, errors }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-light" && testInfo.project.name !== "desktop-dark", "desktop widths only");
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await openSection(page, "spend");
    await expect(page.getByRole("table", { name: "Backend usage today and over the last 7 days" })
      .locator("tr[data-backend]").first()).toBeVisible();
    const boxes = page.locator(".spend-table");
    await expect(boxes).toHaveCount(2);
    const sizes = await boxes.evaluateAll((els) => els.map((el) => ({ scroll: el.scrollWidth, client: el.clientWidth })));
    for (const { scroll, client } of sizes) expect(scroll, `a .spend-table at ${width} px`).toBeLessThanOrEqual(client);
  }
  expect(errors).toEqual([]);
});

// #285: every sort button in the App usage table is a full 44x44 px target (--tap), the short "App" one too.
test("Spend sort buttons are at least 44 px in each direction", async ({ signedIn: page, errors }) => {
  await openSection(page, "spend");
  const buttons = page.getByRole("table", { name: "App usage, sortable by any column" }).locator("button.sort");
  await expect(buttons).toHaveCount(5);
  for (const button of await buttons.all()) {
    const box = await button.boundingBox();
    const name = (await button.textContent()).trim();
    expect(box.width, `width of the ${name} sort button`).toBeGreaterThanOrEqual(44);
    expect(box.height, `height of the ${name} sort button`).toBeGreaterThanOrEqual(44);
  }
  expect(errors).toEqual([]);
});
