"use client";

import type { CursorPage, DriveItem } from "@cloudvault/shared";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, FolderOpen, LayoutGrid, List, SearchX, Star } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { categoryNames, defaultQuery, driveHref, effectiveSort, sortOptions, type BrowserQuery } from "../lib/drive-query";
import { exactBytes, formatBytes, formatDate } from "../lib/format";
import { describeFile, FileVisual, PermissionBadge } from "./file-visual";
import { ItemActions, type ItemAction } from "./item-actions";

type ItemProps = {
  query: BrowserQuery;
  open(item: DriveItem): void;
  run(action: ItemAction, item: DriveItem): void;
  disabled: boolean;
};

function ItemName({ item, query, open }: Pick<ItemProps, "query" | "open"> & { item: DriveItem }) {
  const text = <bdi className="item-name">{item.name}</bdi>;
  return item.kind === "folder" && !item.trashedAt
    ? <Link className="file-name-link" href={driveHref(defaultQuery, { folder: item.id, layout: query.layout })} title={item.name}>{text}</Link>
    : <button className="file-name-link" type="button" onClick={() => open(item)} title={item.name}>{text}</button>;
}

export function QuickAccess({ items, query, open }: Pick<ItemProps, "query" | "open"> & { items: DriveItem[] }) {
  if (!items.length) return null;
  return <section className="quick-section" aria-labelledby="quick-heading">
    <div className="section-heading"><h2 id="quick-heading">Quick access</h2>
      <Link className="text-action" href={driveHref(defaultQuery, { view: "recent", layout: query.layout })}>View recent <ChevronRight size={16} aria-hidden="true" /></Link>
    </div>
    <ul className="quick-grid" role="list">
      {items.map((item) => <li key={item.id} className="quick-card" data-kind={item.type}>
        <FileVisual item={item} large />
        <div className="quick-card-data"><ItemName item={item} query={query} open={open} />
          <span>{describeFile(item)}{item.sizeBytes !== null && <><span aria-hidden="true"> · </span>{formatBytes(item.sizeBytes)}</>}</span>
        </div>
        <ChevronRight size={16} className="quick-chevron" aria-hidden="true" />
      </li>)}
    </ul>
  </section>;
}

export function BrowserToolbar({ query, count }: { query: BrowserQuery; count: number }) {
  const router = useRouter();
  const { sort, order } = effectiveSort(query);
  const Direction = order === "asc" ? ArrowUp : ArrowDown;
  return <>
    <div className="section-heading browser-heading">
      <div className="section-title"><h2 id="items-heading">{query.q ? "Matches" : "Files and folders"}</h2><span className="item-count" aria-label={`${count} items on this page`}>{count}</span></div>
      <div className="browser-tools">
        <label className="sort-tool button"><span className="sort-prefix" aria-hidden="true">Sort by</span>
          <select aria-label="Sort by" value={sort} onChange={(event) => router.push(driveHref(query, { sort: event.target.value as keyof typeof sortOptions, order: null }))}>
            {Object.entries(sortOptions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <Link className="icon-button button sort-direction" aria-label={order === "asc" ? "Sort descending" : "Sort ascending"}
          href={driveHref(query, { sort, order: order === "asc" ? "desc" : "asc" })}><Direction size={18} aria-hidden="true" /></Link>
        <div className="view-switch" role="group" aria-label="File layout">
          <Link className="icon-button" href={driveHref(query, { layout: "list", cursor: query.cursor })} aria-current={query.layout === "list" ? "true" : undefined}
            aria-label="List view"><List size={19} aria-hidden="true" /></Link>
          <Link className="icon-button" href={driveHref(query, { layout: "grid", cursor: query.cursor })} aria-current={query.layout === "grid" ? "true" : undefined}
            aria-label="Grid view"><LayoutGrid size={17} aria-hidden="true" /></Link>
        </div>
      </div>
    </div>
    <nav className="filter-bar" aria-label="Filter by file type">
      <Link className="filter-chip" href={driveHref(query, { type: null })} aria-current={query.type === null ? "true" : undefined}>All items</Link>
      {Object.entries(categoryNames).map(([key, value]) => <Link key={key} className="filter-chip"
        href={driveHref(query, { type: key as DriveItem["type"] })} aria-current={query.type === key ? "true" : undefined}>{value}</Link>)}
    </nav>
  </>;
}

export function PageLinks({ query, next }: { query: BrowserQuery; next: string | null }) {
  return next || query.cursor ? <nav className="page-links" aria-label="Page navigation">
    {query.cursor && <Link className="button" href={driveHref(query, { cursor: null })}><ChevronLeft size={16} aria-hidden="true" /> First page</Link>}
    {next && <Link className="button" href={driveHref(query, { cursor: next })}>Next page <ChevronRight size={16} aria-hidden="true" /></Link>}
  </nav> : null;
}

export function BrowserEmpty({ query }: { query: BrowserQuery }) {
  const searching = Boolean(query.q || query.type);
  const message = query.q ? "No matches found" : query.type ? "No items match this filter" : {
    folder: "This folder is empty", recent: "No recent items", starred: "No starred items", shared: "Nothing shared with you",
    trash: "Trash is empty", activity: "No activity yet", storage: "No files yet",
  }[query.view];
  const detail = query.q ? "Try a different search term or clear the current filters." : query.type ? "Choose another file type or show all items." : {
    folder: "New files and subfolders will appear here.", recent: "Files you add or update will appear here.",
    starred: "Add a star to keep a file or folder close at hand.", shared: "Files and folders shared with your account will appear here.",
    trash: "Files you move to Trash will appear here until they’re restored or purged.", activity: "Changes in your drive will appear here.",
    storage: "Storage usage updates when files are added.",
  }[query.view];
  const Icon = searching ? SearchX : FolderOpen;
  return <div className="empty-state browser-empty">
    <div className="empty-icon"><Icon size={27} strokeWidth={1.6} aria-hidden="true" /></div>
    <h3>{message}</h3><p>{detail}</p>
    {searching && <Link className="button" href={driveHref(query, { q: "", type: null })}>Clear filters</Link>}
    {!searching && query.view !== "folder" && <Link className="button" href="/drive">Open My Drive</Link>}
  </div>;
}

export function FileBrowser({ page, selection, toggle, selectPage, ...props }: ItemProps & {
  page: CursorPage<DriveItem>;
  selection: Set<string>;
  toggle(id: string): void;
  selectPage(): void;
}) {
  const { query, run, disabled } = props;
  const { sort, order } = effectiveSort(query);
  const active = page.items.every(({ id }) => selection.has(id));

  function column(key: "name" | "updated" | "size" | "type", label: string, className?: string) {
    return <th scope="col" className={className} aria-sort={sort === key ? (order === "asc" ? "ascending" : "descending") : undefined}>
      <Link href={driveHref(query, { sort: key, order: sort === key ? (order === "asc" ? "desc" : "asc") : null })}>
        {label}{sort === key && (order === "asc" ? <ArrowUp size={14} aria-hidden="true" /> : <ArrowDown size={14} aria-hidden="true" />)}
      </Link>
    </th>;
  }

  if (!page.items.length) return <BrowserEmpty query={query} />;
  if (query.layout === "grid") return <>
    <ul className="file-grid" role="list" aria-label="Files and folders">
      {page.items.map((item) => <li key={item.id} className="file-card" data-selected={selection.has(item.id) || undefined}>
        <div className="file-card-top"><FileVisual item={item} large />
          <div className="file-card-controls">
            <label className="checkbox-hit"><input type="checkbox" checked={selection.has(item.id)} onChange={() => toggle(item.id)} aria-label={`Select ${item.name}`} /></label>
            <ItemActions item={item} run={run} disabled={disabled} />
          </div>
        </div>
        <ItemName item={item} query={query} open={props.open} />
        <div className="file-card-meta"><span>{describeFile(item)}{item.sizeBytes !== null && <> · {formatBytes(item.sizeBytes)}</>}</span><PermissionBadge item={item} /></div>
      </li>)}
    </ul>
    <PageLinks query={query} next={page.nextCursor} />
  </>;

  return <>
    <div className="files-table-frame"><table className="files-table" aria-labelledby="items-heading">
      <thead><tr>
        <th scope="col" className="col-select"><label className="checkbox-hit"><input type="checkbox" checked={active} ref={(input) => {
          if (input) input.indeterminate = !active && selection.size > 0;
        }} onChange={selectPage} aria-label="Select all displayed items" /></label></th>
        {column("name", "Name", "col-name")}{column("type", "Type", "col-type")}{column("updated", "Modified", "col-date")}{column("size", "Size", "col-size")}
        <th scope="col" className="col-menu"><span className="sr-only">Actions</span></th>
      </tr></thead>
      <tbody>{page.items.map((item) => <tr key={item.id} data-selected={selection.has(item.id) || undefined}>
        <td><label className="checkbox-hit"><input type="checkbox" checked={selection.has(item.id)} onChange={() => toggle(item.id)} aria-label={`Select ${item.name}`} /></label></td>
        <td><div className="file-line"><FileVisual item={item} /><div className="file-line-name">
          <ItemName item={item} query={query} open={props.open} />
          <div className="mobile-file-meta">{describeFile(item)}{item.sizeBytes !== null && <> · {formatBytes(item.sizeBytes)}</>}</div>
        </div><PermissionBadge item={item} />{item.starred && <Star size={15} className="starred-mark" role="img" aria-label="Starred" />}</div></td>
        <td className="col-type">{describeFile(item)}</td>
        <td className="col-date"><time dateTime={item.updatedAt}>{formatDate(item.updatedAt)}</time></td>
        <td className="col-size">{item.sizeBytes === null ? <span aria-label="No file size">—</span> : <span title={exactBytes(item.sizeBytes)}>{formatBytes(item.sizeBytes)}</span>}</td>
        <td className="col-menu"><ItemActions item={item} run={run} disabled={disabled} /></td>
      </tr>)}</tbody>
    </table></div>
    <PageLinks query={query} next={page.nextCursor} />
  </>;
}
