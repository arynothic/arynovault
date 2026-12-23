import type { ActivityEvent, CursorPage } from "@cloudvault/shared";
import type { Metadata } from "next";
import { Activity, FolderOpen } from "lucide-react";
import Link from "next/link";
import { DriveWorkspace } from "../../components/drive-workspace";
import { PageLinks } from "../../components/file-browser";
import { StorageDetails } from "../../components/storage";
import { browseResource, getQuota, loadBrowser, readDriveQuery } from "../../lib/drive-data";
import { driveHref, locations } from "../../lib/drive-query";
import { formatDate } from "../../lib/format";
import { RequestError } from "../../lib/http";
import { requireUser, serverApi } from "../../lib/server-api";

type PageProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  const query = readDriveQuery(await searchParams);
  return { title: query.q ? "Search results" : locations[query.view] };
}

const activityLabels: Record<ActivityEvent["action"], string> = {
  folder_created: "Created folder", item_renamed: "Renamed item", item_moved: "Moved item", item_starred: "Starred item",
  item_unstarred: "Removed star", item_trashed: "Moved to Trash", item_restored: "Restored item", item_purged: "Permanently deleted item",
  folder_copied: "Copied folder", folder_purged: "Permanently deleted folder", file_uploaded: "Uploaded file",
  version_uploaded: "Uploaded new version", version_restored: "Restored version", version_deleted: "Deleted version",
  collaborator_added: "Added collaborator", collaborator_changed: "Changed collaborator access", collaborator_removed: "Removed collaborator",
  share_link_created: "Created share link", share_link_revoked: "Revoked share link",
};

export default async function DrivePage({ searchParams }: PageProps) {
  const [user, input] = await Promise.all([requireUser(), searchParams]);
  const query = readDriveQuery(input);
  if (query.view === "storage") {
    return <><header className="workspace-heading"><h1>Storage</h1></header><StorageDetails quota={await getQuota()} /></>;
  }
  if (query.view === "activity") {
    const { items, nextCursor } = await serverApi<CursorPage<ActivityEvent>>(browseResource(query));
    return <>
      <header className="workspace-heading"><h1>Activity</h1></header>
      {items.length ? <ol className="activity-list" aria-label="Recent drive activity">
        {items.map((event) => <li key={event.id} className="activity-entry">
          <span className="file-glyph" aria-hidden="true"><Activity size={19} strokeWidth={1.7} /></span>
          <div><strong>{activityLabels[event.action]}</strong><span><bdi>{event.itemName}</bdi></span></div>
          <span>{event.actorId === user.id ? "You" : event.actorId === null ? "CloudVault" : "Collaborator"}</span>
          <time dateTime={event.occurredAt}>{formatDate(event.occurredAt)}</time>
        </li>)}
      </ol> : <section className="empty-state"><div className="empty-icon"><Activity size={25} aria-hidden="true" /></div><h2>No activity yet</h2>
        <p>Changes in your drive will appear here.</p><Link className="button" href="/drive">Open My Drive</Link></section>}
      <PageLinks query={query} next={nextCursor} />
    </>;
  }

  try {
    const content = await loadBrowser(query);
    return <DriveWorkspace key={driveHref(query)} query={query} {...content} />;
  } catch (error) {
    if (error instanceof RequestError && (error.status === 404 || error.detail?.code === "INVALID_CURSOR")) {
      const expired = error.detail?.code === "INVALID_CURSOR";
      return <section className="empty-state"><div className="empty-icon"><FolderOpen size={25} aria-hidden="true" /></div>
        <h1>{expired ? "This page has expired" : "Folder unavailable"}</h1>
        <p>{expired ? "Start from the first page to see the current files." : "The folder may have moved or your access may have changed."}</p>
        <Link className="button" href={expired ? driveHref(query, { cursor: null }) : "/drive"}>{expired ? "Open first page" : "Open My Drive"}</Link>
      </section>;
    }
    throw error;
  }
}
