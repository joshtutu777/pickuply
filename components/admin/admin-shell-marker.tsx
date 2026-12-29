"use client";

/**
 * Turns on the admin header and scroll rules in app/globals.css.
 * Next.js keeps a visited admin page hidden in the document after navigating away,
 * so the marker is removed while hidden and restored when the page is shown again.
 */
export function AdminShellMarker() {
  return (
    <span
      hidden
      data-admin-shell=""
      ref={(node) => {
        node?.setAttribute("data-admin-shell", "");
        return () => node?.removeAttribute("data-admin-shell");
      }}
    />
  );
}
