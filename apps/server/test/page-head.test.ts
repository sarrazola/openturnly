import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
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
  // No logo yet: the icon it was built with, and no picture.
  expect(plain).toContain('href="/favicon.svg"');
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
  for (const url of ["/admin", "/login", "/nadie", "/e/NOEXISTE", "/a/b/c"]) {
    expect(await page(url), url).toBe(BUILT);
  }
});
