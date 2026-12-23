import type { ReactNode } from "react";
import { Archive, Cloud, FileText, Folder } from "lucide-react";
import { Brand } from "../../components/brand";
import { ThemeToggle } from "../../components/theme-toggle";
import { appearance } from "../../lib/theme";

export default async function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-layout">
      <div className="auth-art" aria-hidden="true">
        <div className="archive-art">
          <div className="archive-ring archive-ring-outer" />
          <div className="archive-ring archive-ring-inner" />
          <div className="archive-card archive-card-back"><Archive size={26} strokeWidth={1.5} /></div>
          <div className="archive-card archive-card-mid"><FileText size={30} strokeWidth={1.5} /></div>
          <div className="archive-card archive-card-front"><Cloud size={59} strokeWidth={1.25} /></div>
          <div className="archive-satellite"><Folder size={24} strokeWidth={1.5} /></div>
        </div>
      </div>
      <div className="auth-area">
        <header className="auth-header"><Brand /><ThemeToggle initial={await appearance()} /></header>
        <main className="auth-content">{children}</main>
      </div>
    </div>
  );
}
