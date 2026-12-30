import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { Db } from "../src/db/client.ts";
import { withBusinessHead } from "../src/lib/page-head.ts";
import { createBusiness, createTestApp, setUpOwner } from "./helpers.ts";

const BUILT =
  '<!doctype html><html><head><meta name="theme-color" content="#0f766e" /><link rel="icon" type="image/svg+xml" href="/favicon.svg" /><title>OpenTurnly</title></head><body></body></html>';

it("sends a customer's page already in the business's name, logo and colour", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "openturnly-web-"));
  writeFileSync(path.join(dir, "index.html"), BUILT);
  const app = await createTestApp({ webDistDir: dir });
  const owner = await setUpOwner(app);
  const business = await createBusiness(owner, { name: 'Tijeras & "Co" <b>', slug: "tijeras" });
  const base = `/api/businesses/${business.id}`;
  await owner.patch(base, { description: "Cortes\n con cita", brandColor: "#123456" });
  await owner.post(`${base}/booking-links`, { name: "Novias", slug: "novias" });
  const page = async (url: string) => (await app.app.request(`http://localhost:3000${url}`)).text();

  const plain = await page("/tijeras");
  expect(plain).toContain("<title>Tijeras &amp; &quot;Co&quot; &lt;b&gt;</title>");
  expect(plain).toContain('property="og:title" content="Tijeras &amp; &quot;Co&quot; &lt;b&gt;"');
  expect(plain).toContain('property="og:description" content="Cortes con cita"');
  expect(plain).toContain('<meta name="theme-color" content="#123456" />');
  expect(plain).not.toContain("OpenTurnly");
  // A business without a logo still gets an unbranded public tab.
  expect(plain).toContain('href="data:,"');
  expect(plain).not.toContain('href="/favicon.svg"');
  expect(plain).not.toContain("og:image");

  const logo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const saved = await owner.raw("PUT", `${base}/images/logo`, logo, "image/png");
  expect(saved.status).toBe(200);
  const branded = await page("/tijeras");
  expect(branded).toMatch(
    /<link rel="icon" href="\/api\/public\/businesses\/tijeras\/images\/logo/,
  );
  expect(branded).toMatch(/og:image" content="http:\/\/localhost:3000\/api\/public\/businesses/);

  expect(await page("/tijeras/login")).toContain("<title>Tijeras");
  // The app's own pages, and addresses that aren't anyone's, go out as built.
  for (const url of ["/admin", "/login", "/nadie", "/a/b/c", "/tijeras/menu/other"]) {
    expect(await page(url), url).toBe(BUILT);
  }

  const menu = "/tijeras/menu/view";
  await owner.patch(base, { menuEnabled: true });
  expect(await page(menu)).toBe(BUILT);
  const settings = { reservations: false, durationMin: 90 };
  await owner.patch(`${base}/menu`, { ...settings, published: true });
  const carta = await page(menu);
  const title = "Carta · Tijeras &amp; &quot;Co&quot; &lt;b&gt;";
  expect(carta).toContain(`<title>${title}</title>`);
  expect(carta).toContain(`property="og:title" content="${title}"`);
  await owner.patch(base, { locale: "en" });
  expect(await page(menu)).toContain("<title>Menu · Tijeras");
  expect(carta).toContain(
    'property="og:site_name" content="Tijeras &amp; &quot;Co&quot; &lt;b&gt;"',
  );
  expect(carta).toContain('property="og:description" content="Cortes con cita"');
  expect(carta).toContain('name="theme-color" content="#123456"');
  expect(carta).toContain('rel="icon" href="/api/public/businesses/tijeras/images/logo');
  expect(carta).toContain(
    'og:image" content="http://localhost:3000/api/public/businesses/tijeras/',
  );
  expect(await page("/nadie/menu/view")).toBe(BUILT);
  expect(await page(`${menu}/extra`)).toBe(BUILT);
  await owner.patch(base, { menuEnabled: false });
  expect(await page(menu)).toBe(BUILT);
  await owner.patch(base, { menuEnabled: true });
  await owner.patch(`${base}/menu`, { ...settings, published: false });
  expect(await page(menu)).toBe(BUILT);
});

it("keeps private form and survey previews anonymous without resolving their codes", async () => {
  const template = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const select = vi.fn();
  const db = { select } as unknown as Db;
  for (const [route, title] of [
    ["/e/NOEXISTE", "Encuesta"],
    ["/f/private-token/", "Formulario"],
  ] as const) {
    const html = await withBusinessHead(db, template, route, "https://example.test");
    expect(html).toContain(`<title>${title}</title>`);
    expect(html).toContain('name="robots" content="noindex, nofollow, noarchive"');
    expect(html).toContain('name="referrer" content="no-referrer"');
    expect(html).not.toMatch(/openturnly|favicon\.svg|og:|NOEXISTE|private-token|theme-color/i);
    expect(html).toContain('type="module"');
  }
  expect(select).not.toHaveBeenCalled();
});
