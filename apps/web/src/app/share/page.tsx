import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "../../components/brand";
import { SharedView } from "../../components/sharing/shared-view";
import { ThemeToggle } from "../../components/theme-toggle";
import { appearance } from "../../lib/theme";

export const metadata: Metadata = {
  title: "Shared files",
  robots: { index: false, follow: false },
};

export default async function SharePage() {
  const theme = await appearance();
  return <div className="share-shell">
    <header className="share-header">
      <Link href="/drive" className="brand-link" aria-label="CloudVault home"><Brand /></Link>
      <ThemeToggle initial={theme} />
    </header>
    <SharedView />
  </div>;
}
