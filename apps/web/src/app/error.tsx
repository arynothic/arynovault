"use client";

import { CloudOff } from "lucide-react";
import Link from "next/link";
import { Brand } from "../components/brand";

export default function WebError({ reset }: { reset(): void }) {
  return <main className="drive-main">
    <Link href="/" className="brand-link" aria-label="CloudVault home"><Brand /></Link>
    <section className="empty-state">
      <div className="empty-icon"><CloudOff size={25} aria-hidden="true" /></div>
      <h1>CloudVault is unavailable</h1>
      <p>Try again, or sign in to start a new session.</p>
      <div className="empty-actions">
        <button type="button" className="button button-primary" onClick={reset}>Try again</button>
        <Link className="button" href="/sign-in">Sign in</Link>
      </div>
    </section>
  </main>;
}
