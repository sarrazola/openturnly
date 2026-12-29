import { useEffect } from "react";

const ICON_SIZE = 128;

/** The logo as a tab icon, with rounded corners. Any trouble drawing it: the logo as it is. */
async function roundedIcon(logoUrl: string): Promise<string> {
  try {
    const logo = new Image();
    logo.src = logoUrl;
    await logo.decode();
    const canvas = document.createElement("canvas");
    canvas.width = ICON_SIZE;
    canvas.height = ICON_SIZE;
    const context = canvas.getContext("2d");
    if (!context) return logoUrl;
    context.beginPath();
    context.roundRect(0, 0, ICON_SIZE, ICON_SIZE, ICON_SIZE * 0.24);
    context.clip();
    // Fills the square, like everywhere else the logo shows.
    const scale = ICON_SIZE / Math.min(logo.naturalWidth, logo.naturalHeight);
    const width = logo.naturalWidth * scale;
    const height = logo.naturalHeight * scale;
    context.drawImage(logo, (ICON_SIZE - width) / 2, (ICON_SIZE - height) / 2, width, height);
    return canvas.toDataURL("image/png");
  } catch {
    return logoUrl;
  }
}

/** Puts a new <link> in place of the old one: browsers don't always notice a changed href. */
function swapIcon(logoUrl: string) {
  const original = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!original) return;
  const icon = document.createElement("link");
  icon.rel = "icon";
  // What a phone shows when the page is added to the home screen; it rounds the corners itself.
  const touch = document.createElement("link");
  touch.rel = "apple-touch-icon";
  touch.href = logoUrl;
  document.head.append(touch);
  let left = false;
  void roundedIcon(logoUrl).then((href) => {
    if (left) return;
    icon.href = href;
    original.replaceWith(icon);
  });
  return () => {
    left = true;
    icon.replaceWith(original);
    touch.remove();
  };
}

/**
 * The browser tab carries the business's name and logo while one of its pages is open. Without
 * a logo, or once the page is left, the ones the page came with are back.
 */
export function useTabBrand(title: string | undefined, logoUrl: string | null | undefined) {
  useEffect(() => {
    if (!title) return;
    const original = document.title;
    document.title = title;
    return () => {
      document.title = original;
    };
  }, [title]);
  useEffect(() => (logoUrl ? swapIcon(logoUrl) : undefined), [logoUrl]);
}
