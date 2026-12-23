"use client";

import { Activity, Clock3, HardDrive, Menu, Star, Trash2, UsersRound } from "lucide-react";
import type { QuotaBreakdown } from "@cloudvault/shared";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { defaultQuery, driveHref, locations } from "../lib/drive-query";
import { Modal } from "./dialog";
import { StorageSummary } from "./storage";

const destinations = [
  ["folder", HardDrive], ["recent", Clock3], ["starred", Star], ["shared", UsersRound], ["trash", Trash2], ["activity", Activity],
] as const;

export function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const params = useSearchParams();
  const view = params.has("q") ? null : (params.get("view") ?? "folder");
  const layout = params.get("layout") === "grid" ? "grid" : "list";

  return <nav aria-label="Drive navigation" className="drive-nav">
    {destinations.map(([destination, Icon]) => <Link key={destination}
      href={driveHref(defaultQuery, { view: destination, layout })}
      aria-current={view === destination ? "page" : undefined}
      {...(onNavigate ? { onNavigate } : {})}>
      <Icon size={19} strokeWidth={1.75} aria-hidden="true" /> {locations[destination]}
    </Link>)}
  </nav>;
}

export function MobileNavigation({ quota }: { quota: QuotaBreakdown | null }) {
  const [open, setOpen] = useState(false);
  return <div className="mobile-nav">
    <button className="icon-button" type="button" aria-label="Open navigation" onClick={() => setOpen(true)}>
      <Menu size={22} aria-hidden="true" />
    </button>
    {open && <Modal drawer title="CloudVault" close={() => setOpen(false)}>
      <Navigation onNavigate={() => setOpen(false)} />
      <div className="mobile-storage"><StorageSummary quota={quota} onNavigate={() => setOpen(false)} /></div>
    </Modal>}
  </div>;
}
