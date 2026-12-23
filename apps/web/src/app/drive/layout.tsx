import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { Brand } from "../../components/brand";
import { MobileNavigation, Navigation } from "../../components/navigation";
import { StorageSummary } from "../../components/storage";
import { ThemeToggle } from "../../components/theme-toggle";
import { AccountMenu, DriveLocationFocus, SearchBox } from "../../components/topbar";
import { RecoveryBanner, UploadProvider, UploadsShortcut } from "../../components/uploads/upload-provider";
import { getQuota } from "../../lib/drive-data";
import { requireUser } from "../../lib/server-api";
import { appearance } from "../../lib/theme";

async function SideStorage({ mobile = false }: { mobile?: boolean }) {
  const quota = await getQuota().catch(() => null);
  return mobile ? <MobileNavigation quota={quota} /> : <StorageSummary quota={quota} />;
}

export default async function DriveLayout({ children }: { children: ReactNode }) {
  const [user, theme] = await Promise.all([requireUser(), appearance()]);
  return <UploadProvider key={user.id} actorId={user.id}><div className="app-shell">
    <a href="#main-content" className="skip-link">Skip to content</a>
    <aside className="app-sidebar" aria-label="Workspace">
      <Link href="/drive" className="brand-link" aria-label="CloudVault home"><Brand /></Link>
      <Suspense><Navigation /></Suspense>
      <div className="sidebar-footer">
        <Suspense fallback={<StorageSummary quota={null} />}><SideStorage /></Suspense>
      </div>
    </aside>
    <div className="app-main">
      <header className="app-header">
        <Suspense fallback={<MobileNavigation quota={null} />}><SideStorage mobile /></Suspense>
        <Suspense fallback={<div className="search-skeleton" aria-hidden="true" />}><SearchBox /></Suspense>
        <Suspense><DriveLocationFocus /></Suspense>
        <div className="header-actions"><UploadsShortcut /><ThemeToggle initial={theme} /><AccountMenu user={user} /></div>
      </header>
      <main id="main-content" className="drive-main" tabIndex={-1}><RecoveryBanner />{children}</main>
    </div>
  </div></UploadProvider>;
}
