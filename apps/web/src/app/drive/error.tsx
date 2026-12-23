"use client";

import { CloudOff, RefreshCw } from "lucide-react";
import Link from "next/link";

export default function DriveError({ reset }: { reset(): void }) {
  return <section className="empty-state" aria-labelledby="load-error-title">
    <div className="empty-icon"><CloudOff size={27} aria-hidden="true" /></div>
    <h1 id="load-error-title">Unable to load your drive</h1>
    <p>Check your connection and try again.</p>
    <div className="empty-actions">
      <button className="button button-primary" type="button" onClick={reset}><RefreshCw size={16} aria-hidden="true" /> Try again</button>
      <Link href="/drive" className="button">Open My Drive</Link>
    </div>
  </section>;
}
