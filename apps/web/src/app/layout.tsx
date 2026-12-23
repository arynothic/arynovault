import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { appearance } from "../lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "CloudVault", template: "%s | CloudVault" },
  description: "Browse, organize, and share files in CloudVault.",
  referrer: "no-referrer",
};

export const viewport: Viewport = { viewportFit: "cover" };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = await appearance();
  return (
    <html lang="en" dir="ltr" data-theme={theme ?? undefined}>
      <body>{children}</body>
    </html>
  );
}
