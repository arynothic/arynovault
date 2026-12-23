"use client";

import type { Collaborator, CollaboratorRole, DriveItem, ShareLink } from "@cloudvault/shared";
import { Copy, Link2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { formatDate } from "../../lib/format";
import { browserApi } from "../../lib/http";
import { sharePath } from "../../lib/share-link";
import { useResource } from "../../lib/use-resource";
import { Modal } from "../dialog";

type ShareSettings = { collaborators: Collaborator[]; links: ShareLink[] };
type Revocation = { resource: string; title: string; message: string };

export default function ShareDialog({ item, close }: { item: DriveItem; close(): void }) {
  const router = useRouter();
  const resource = `drive/items/${item.id}/shares`;
  const [revision, setRevision] = useState(0);
  const entries = useResource<ShareSettings>(resource, revision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [newLink, setNewLink] = useState<{ id: string; url: string } | null>(null);
  const [audience, setAudience] = useState("public");
  const [revoke, setRevoke] = useState<Revocation | null>(null);
  const urlInput = useRef<HTMLInputElement>(null);

  async function save(work: () => Promise<string>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setNotice(await work());
      setRevision((value) => value + 1);
      router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Unable to save sharing settings. Try again.");
    } finally { setBusy(false); }
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const email = String(values.get("email") ?? "").trim();
    const role = values.get("role");
    void save(async () => {
      await browserApi(`${resource}/collaborators`, { method: "POST", body: { email, role } });
      form.reset();
      return `Access saved for ${email}.`;
    });
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const end = String(values.get("expires") ?? "");
    const date = end ? new Date(end) : null;
    const password = String(values.get("password") ?? "");
    if (date && (!Number.isFinite(date.getTime()) || date.getTime() <= Date.now())) {
      setError("Choose an expiration time in the future.");
      (form.elements.namedItem("expires") as HTMLInputElement | null)?.focus();
      return;
    }
    void save(async () => {
      const result = await browserApi<{ link: ShareLink; token: string }>(`${resource}/links`, {
        method: "POST", body: {
          audience, scope: values.get("scope"),
          ...(date ? { expiresAt: date.toISOString() } : {}), ...(password ? { password } : {}),
        },
      });
      setNewLink({ id: result.link.id, url: new URL(sharePath(result.token), window.location.origin).href });
      form.reset();
      setAudience("public");
      return "Share link created. Copy the address before closing.";
    });
  }

  async function copy() {
    if (!newLink) return;
    try {
      await navigator.clipboard.writeText(newLink.url);
      setNotice("Link copied.");
    } catch {
      urlInput.current?.focus();
      urlInput.current?.select();
      setNotice("The link is selected. Copy it using your browser.");
    }
  }

  return <Modal title={`Share ${item.name}`} close={close} busy={busy}>
    <div className="share-dialog">
      {entries.error && <div className="notice notice-error"><p>{entries.error}</p><button type="button" className="button" onClick={() => setRevision(revision + 1)}>Retry</button></div>}
      <section className="share-section">
        <h3>People with access</h3>
        <p className="subtle-copy">{item.kind === "folder" ? "Folder access applies to its contents, including new files." : "Add a registered CloudVault account by email."}</p>
        <form className="inline-form" onSubmit={add}>
          <label className="field">Email address <input name="email" type="email" autoComplete="off" required maxLength={254} placeholder="name@example.com" data-dialog-focus /></label>
          <div className="share-fields">
            <label className="field">Role <select name="role"><option value="viewer">Viewer</option><option value="editor">Editor</option></select></label>
            <button className="button button-primary" type="submit" disabled={busy}>Add access</button>
          </div>
        </form>
        {entries.loading && !entries.data && <p role="status">Loading access…</p>}
        {entries.data && !entries.data.collaborators.length && <p className="subtle-copy">No direct collaborators.</p>}
        {entries.data && <ul className="share-list">{entries.data.collaborators.map((collaborator) => {
          const path = `${resource}/collaborators/${collaborator.userId}`;
          return <li key={collaborator.userId}><div><strong><bdi>{collaborator.displayName}</bdi></strong><p><bdi>{collaborator.email}</bdi></p></div>
            <div className="inline-actions">
              <select className="share-role" value={collaborator.role} aria-label={`Role for ${collaborator.email}`} disabled={busy}
                onChange={(event) => {
                  const role = event.currentTarget.value as CollaboratorRole;
                  void save(async () => { await browserApi(path, { method: "PATCH", body: { role } }); return "Access updated."; });
                }}><option value="viewer">Viewer</option><option value="editor">Editor</option></select>
              <button className="button" type="button" disabled={busy} onClick={() => setRevoke({
                resource: path, title: "Remove access", message: `Remove direct access for ${collaborator.email}? Access inherited from a parent folder still applies.`,
              })}>Remove</button>
            </div>
          </li>;
        })}</ul>}
      </section>
      <section className="share-section">
        <h3>Share links</h3>
        <form className="inline-form" onSubmit={create}>
          <div className="share-fields">
            <label className="field">Audience <select value={audience} onChange={(event) => setAudience(event.currentTarget.value)}>
              <option value="public">Anyone with the link</option><option value="private">People with access</option>
            </select></label>
            <label className="field">Permissions <select name="scope"><option value="view">Preview only</option><option value="download">Allow downloads</option></select></label>
          </div>
          {audience === "private" && <p className="subtle-copy">Recipients must sign in to an account that already has access.</p>}
          <div className="share-fields">
            <label className="field">Expires <input name="expires" type="datetime-local" /></label>
            <label className="field">Password <input name="password" type="password" autoComplete="new-password" minLength={8} maxLength={128} placeholder="Optional, 8+ characters" /></label>
          </div>
          <button className="button button-primary" type="submit" disabled={busy}><Link2 size={16} aria-hidden="true" /> Create link</button>
        </form>
        {newLink && <div className="inline-form notice"><label className="field">New share link <input ref={urlInput} readOnly value={newLink.url} /></label>
          <button className="button" type="button" onClick={() => void copy()}><Copy size={16} aria-hidden="true" /> Copy link</button></div>}
        {entries.data && !entries.data.links.length && <p className="subtle-copy">No links created.</p>}
        {entries.data && <ul className="share-list">{entries.data.links.map((link) => {
          const expired = link.expiresAt !== null && new Date(link.expiresAt).getTime() <= Date.now();
          return <li key={link.id}><div><strong>{link.audience === "public" ? "Anyone with the link" : "People with access"}</strong>
            <p>{link.scope === "view" ? "Preview only" : "Downloads allowed"}{link.passwordProtected ? " · Password protected" : ""}</p>
            <p>{link.revokedAt ? "Revoked" : expired ? "Expired" : link.expiresAt ? `Expires ${formatDate(link.expiresAt)}` : "No expiration"}</p></div>
            {!link.revokedAt && !expired && <button className="button" type="button" disabled={busy} onClick={() => setRevoke({
              resource: `${resource}/links/${link.id}`, title: "Revoke link", message: "Revoke this link? Recipients will lose access through it.",
            })}>Revoke</button>}
          </li>;
        })}</ul>}
      </section>
      {notice && <p role="status" className="notice">{notice}</p>}
      {error && <p role="alert" className="notice notice-error">{error}</p>}
    </div>
    {revoke && <Modal title={revoke.title} close={() => setRevoke(null)}>
      <p className="dialog-copy">{revoke.message}</p>
      <div className="modal-actions">
        <button className="button" type="button" data-dialog-focus onClick={() => setRevoke(null)}>Cancel</button>
        <button className="button button-danger" type="button" onClick={() => {
          setRevoke(null);
          void save(async () => {
            await browserApi(revoke.resource, { method: "DELETE" });
            if (newLink && revoke.resource.endsWith(`/links/${newLink.id}`)) setNewLink(null);
            return "Access removed.";
          });
        }}>{revoke.title}</button>
      </div>
    </Modal>}
  </Modal>;
}
