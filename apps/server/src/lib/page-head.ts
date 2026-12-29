import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { type Business, bookingLinks, businesses } from "../db/schema.ts";
import { imageUrls } from "./images.ts";
import { findSentSurvey } from "./surveys.ts";

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );

/** The business a customer's page belongs to, and the page's title and description. */
async function pageOf(
  db: Db,
  pathname: string,
): Promise<{ business: Business; title: string; description: string | null } | null> {
  const [first = "", second, ...rest] = pathname.split("/").filter(Boolean);
  if (rest.length > 0) return null;
  if (first === "e") {
    const found = second ? await findSentSurvey(db, second) : null;
    return found && { business: found.business, title: found.business.name, description: null };
  }
  const [business] = await db
    .select()
    .from(businesses)
    .where(eq(businesses.slug, first.toLowerCase()));
  if (!business) return null;
  const [link] = second
    ? await db
        .select({ name: bookingLinks.name, description: bookingLinks.description })
        .from(bookingLinks)
        .where(
          and(
            eq(bookingLinks.businessId, business.id),
            eq(bookingLinks.slug, second.toLowerCase()),
            eq(bookingLinks.active, true),
          ),
        )
    : [];
  return {
    business,
    title: link ? `${link.name} · ${business.name}` : business.name,
    description: link?.description ?? business.description,
  };
}

/**
 * A customer's page (booking, survey, a business's sign-in) goes out already in the
 * business's name, logo and colour. Chats and social networks read only this HTML to preview
 * a link, and the browser tab shows it while the app loads. Any other page goes out as built.
 */
export async function withBusinessHead(db: Db, html: string, pathname: string, origin: string) {
  const page = await pageOf(db, pathname);
  if (!page) return html;
  const { business } = page;
  const { logoUrl, coverUrl } = await imageUrls(db, business.id, business.slug);
  const image = coverUrl ?? logoUrl;
  const description = page.description?.replace(/\s+/g, " ").trim().slice(0, 200);
  const meta = (key: "name" | "property", name: string, value: string | null | undefined) =>
    value ? `<meta ${key}="${name}" content="${escapeHtml(value)}" />` : "";
  const tags = [
    meta("name", "description", description),
    meta("property", "og:type", "website"),
    meta("property", "og:site_name", business.name),
    meta("property", "og:title", page.title),
    meta("property", "og:description", description),
    meta("property", "og:image", image && `${origin}${image}`),
  ].join("");
  let result = html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(page.title)}</title>`)
    .replace("</head>", () => `${tags}</head>`);
  if (logoUrl) {
    result = result.replace(
      /<link rel="icon"[^>]*>/,
      () => `<link rel="icon" href="${escapeHtml(logoUrl)}" />`,
    );
  }
  if (business.brandColor) {
    result = result.replace(
      /<meta name="theme-color"[^>]*>/,
      () => `<meta name="theme-color" content="${escapeHtml(business.brandColor ?? "")}" />`,
    );
  }
  return result;
}
