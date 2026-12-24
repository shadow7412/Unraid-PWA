import { expect, test } from "@playwright/test";

const container = (id: string, name: string, image: string, status = "running") => ({
  id, name, image, status, stateLabel: status.toUpperCase(), iconUrl: "", network: "bridge",
  endpoint: "-", ports: "-", createdAt: "-", autoStart: true,
});
const containers = [
  container("a", "Alpha", "example/alpha"),
  container("b", "Beta", "example/beta", "stopped"),
  container("c", "Gamma", "example/gamma"),
];
const organizer = [
  { type: "folder", id: "services", name: "Services", children: [
    { type: "folder", id: "media", name: "Media", children: [{ type: "container", containerId: "a" }] },
    { type: "container", containerId: "b" },
  ] },
  { type: "folder", id: "empty", name: "Empty", children: [] },
  { type: "container", containerId: "c" },
];

async function mockApi(page: import("@playwright/test").Page, layout: unknown) {
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const payloads: Record<string, unknown> = {
      "/api/servers/status": { configured: true, id: "demo", name: "Demo", baseUrl: "http://example.test", scopes: ["read:docker"], canWrite: false },
      "/api/servers": { activeServerId: "demo", servers: [{ id: "demo", name: "Demo", baseUrl: "http://example.test", accentColor: "orange" }] },
      "/api/settings/app": { themeMode: "dark", accentColor: "orange" },
      "/api/overview": { cpuPercent: 0, memoryPercent: 0, parity: { status: "unknown" }, lastParityCheck: {}, ups: { devices: [] }, unreadNotifications: { total: 0 }, notifications: [], accessUrls: [] },
      "/api/array": { devices: [] },
      "/api/shares": { shares: [] },
      "/api/vms": { vms: [] },
      "/api/docker": { summary: { running: 2, stopped: 1 }, containers, organizer: layout },
    };
    if (pathname.startsWith("/api/docker/")) {
      await route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(payloads[pathname] ?? {}) });
  });
  await page.goto("/");
  await page.getByRole("button", { name: /docker/i }).first().click();
  await expect(page.getByText("Docker Overview")).toBeVisible();
}

test("native nested folders collapse, search automatically opens matches, and retain details at mobile width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, organizer);
  const services = page.getByRole("button", { name: /Services 2/ });
  await expect(services).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("heading", { name: "Gamma" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Alpha" })).toHaveCount(0);
  await services.click();
  const media = page.getByRole("button", { name: /Media 1/ });
  await expect(media).toHaveAttribute("aria-expanded", "false");
  await media.click();
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await page.getByRole("button", { name: "Open info for Alpha" }).click();
  await expect(page.getByRole("dialog", { name: "Docker details" })).toBeVisible();
  await page.getByRole("button", { name: "Close docker details dialog" }).click();
  await services.click();
  const search = page.getByRole("textbox", { name: "Search containers or folders" });
  await search.fill("alpha");
  await expect(page.getByRole("button", { name: /Services 1/ })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Beta" })).toHaveCount(0);
  await search.fill("services");
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();
  await search.fill("missing");
  await expect(page.getByText("No matching containers or folders")).toBeVisible();
  await search.clear();
  await expect(services).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("heading", { name: "Gamma" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Empty 0/ })).toBeVisible();
  const body = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: window.innerWidth }));
  expect(body.width).toBeLessThanOrEqual(body.viewport);
});

test("legacy API with no organizer remains a searchable flat list; desktop width is not mobile capped", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockApi(page, null);
  await expect(page.getByRole("heading", { name: "Alpha" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Gamma" })).toBeVisible();
  await page.getByRole("textbox", { name: "Search containers or folders" }).fill("beta");
  await expect(page.getByRole("heading", { name: "Beta" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Gamma" })).toHaveCount(0);
  const panel = await page.locator(".panel").boundingBox();
  expect(panel?.width ?? 0).toBeGreaterThan(900);
});
