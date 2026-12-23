import type { QuotaBreakdown } from "@cloudvault/shared";
import { ArrowUpRight, Database, HardDrive } from "lucide-react";
import Link from "next/link";
import type { CSSProperties } from "react";
import { categoryNames } from "../lib/drive-query";
import { exactBytes, formatBytes, percent } from "../lib/format";

function categories(quota: QuotaBreakdown) {
  return [
    ...Object.entries(quota.categories).map(([key, bytes]) => ({ key, bytes, label: categoryNames[key as keyof QuotaBreakdown["categories"]] })),
    { key: "history", bytes: quota.historyBytes, label: "Version history" },
    { key: "reserved", bytes: quota.reservedBytes, label: "Reserved for uploads" },
  ];
}

function StorageMeter({ quota }: { quota: QuotaBreakdown }) {
  const used = percent(quota.usedBytes, quota.quotaBytes);
  return <div className="storage-meter" role="meter" aria-label="Storage used" aria-valuemin={0} aria-valuemax={100}
    aria-valuenow={Math.min(100, Math.max(0, used))} aria-valuetext={`${formatBytes(quota.usedBytes)} used of ${formatBytes(quota.quotaBytes)}`}>
    {categories(quota).filter(({ bytes }) => BigInt(bytes) > 0n).map(({ bytes, key }) => <span key={key}
      className="storage-segment" data-kind={key} aria-hidden="true"
      style={{ "--portion": `${Math.min(percent(bytes, quota.quotaBytes), 100)}%` } as CSSProperties} />)}
  </div>;
}

export function StorageSummary({ quota, onNavigate }: { quota: QuotaBreakdown | null; onNavigate?: () => void }) {
  const nearlyFull = quota && percent((BigInt(quota.usedBytes) + BigInt(quota.reservedBytes)).toString(), quota.quotaBytes) >= 90;
  return <Link className="storage-widget" href="/drive?view=storage" {...(onNavigate ? { onNavigate } : {})}>
    <span className="storage-widget-heading"><span><Database size={17} aria-hidden="true" /> Storage</span><ArrowUpRight size={15} aria-hidden="true" /></span>
    {quota ? <>
      <StorageMeter quota={quota} />
      <span className="storage-widget-caption"><strong>{formatBytes(quota.usedBytes)}</strong> of {formatBytes(quota.quotaBytes)} used</span>
      {nearlyFull && <span className="storage-widget-caption">Storage nearly full</span>}
    </> : <span className="storage-widget-caption">Usage unavailable</span>}
  </Link>;
}

export function StorageDetails({ quota }: { quota: QuotaBreakdown }) {
  return <section className="storage-detail" aria-labelledby="usage-heading">
    <header className="storage-detail-header">
      <div className="empty-icon"><HardDrive size={24} aria-hidden="true" /></div>
      <div><h2 id="usage-heading">Drive usage</h2><p>Versions and files in Trash count toward your storage limit.</p></div>
    </header>
    <div className="storage-total">
      <strong title={exactBytes(quota.usedBytes)}>{formatBytes(quota.usedBytes)} used</strong>
      <span>{formatBytes(quota.quotaBytes)} total</span>
    </div>
    <StorageMeter quota={quota} />
    <dl className="storage-breakdown">
      {categories(quota).map(({ key, bytes, label }) => <div key={key}>
        <dt><span className="storage-swatch" data-kind={key} aria-hidden="true" />{label}</dt>
        <dd title={exactBytes(bytes)}>{formatBytes(bytes)}</dd>
      </div>)}
      <div><dt>Available</dt><dd title={exactBytes(quota.availableBytes)}>{formatBytes(quota.availableBytes)}</dd></div>
      <div><dt>In Trash <small>Included in usage</small></dt><dd title={exactBytes(quota.trashBytes)}>{formatBytes(quota.trashBytes)}</dd></div>
    </dl>
  </section>;
}
