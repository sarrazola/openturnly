import { useEffect } from "react";

/** Puts a new <link> in place of the old one: browsers don't always notice a changed href. */
function swapIcon(href: string) {
  const original = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!original) return () => {};
  const icon = document.createElement("link");
  icon.rel = "icon";
  icon.href = href;
  original.replaceWith(icon);
  // What a phone shows when the page is added to the home screen.
  const touch = document.createElement("link");
  touch.rel = "apple-touch-icon";
  touch.href = href;
  document.head.append(touch);
  return () => {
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
