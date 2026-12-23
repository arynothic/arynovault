"use client";

import type { SessionUser } from "@cloudvault/shared";
import { ChevronDown, LogOut, Search, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { defaultQuery, driveHref } from "../lib/drive-query";
import { initials } from "../lib/format";
import { browserApi } from "../lib/http";
import { Popover } from "./popover";

export function SearchBox() {
  const params = useSearchParams();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const q = params.get("q") ?? "";
  const layout = params.get("layout") === "grid" ? "grid" : "list";
  const href = (term: string) => driveHref(defaultQuery, { q: term, layout });

  useEffect(() => {
    function keyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        input.current?.focus();
      }
    }
    window.addEventListener("keydown", keyDown);
    return () => window.removeEventListener("keydown", keyDown);
  }, []);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = input.current?.value.trim() ?? "";
    router.push(href(term));
  }

  return <form className="global-search" role="search" action="/drive" onSubmit={search}>
    <button type="submit" className="search-submit" aria-label="Search files and folders"><Search size={19} aria-hidden="true" /></button>
    <label htmlFor="drive-search" className="sr-only">Search files and folders</label>
    <input ref={input} key={q} id="drive-search" name="q" type="search" placeholder="Search files and folders" defaultValue={q} maxLength={120} autoComplete="off" />
    {q ? <button type="button" className="search-clear" aria-label="Clear search" onClick={() => {
      if (input.current) input.current.value = "";
      router.push(href(""));
      input.current?.focus();
    }}><X size={16} aria-hidden="true" /></button> : <kbd className="search-key" aria-hidden="true">Ctrl K</kbd>}
  </form>;
}

export function DriveLocationFocus() {
  const params = useSearchParams();
  const locationKey = JSON.stringify([params.get("view"), params.get("folder"), params.get("q")]);
  const previous = useRef(locationKey);

  useEffect(() => {
    if (previous.current === locationKey) return;
    previous.current = locationKey;
    const frame = requestAnimationFrame(() => {
      if (document.querySelector("dialog[open]")) return;
      const main = document.getElementById("main-content");
      const heading = main?.querySelector<HTMLElement>("h1");
      if (heading) heading.tabIndex = -1;
      (heading ?? main)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [locationKey]);

  return null;
}

export function AccountMenu({ user }: { user: SessionUser }) {
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  return <Popover label={`Account for ${user.displayName}`} className="account-trigger" controls={() => <>
    <div className="account-detail"><strong><bdi>{user.displayName}</bdi></strong><span><bdi>{user.email}</bdi></span></div>
    {error && <p className="field-error account-error" role="alert">{error}</p>}
    <button type="button" className="menu-option" disabled={loading} onClick={async () => {
      setLoading(true);
      setError("");
      try {
        await browserApi("auth/logout", { method: "POST" });
        window.location.replace("/sign-in");
      } catch {
        setError("Unable to sign out. Try again.");
        setLoading(false);
      }
    }}><LogOut size={17} aria-hidden="true" />{loading ? "Signing out…" : "Sign out"}</button>
  </>}>
    <span className="avatar" aria-hidden="true">{initials(user.displayName)}</span>
    <span className="account-name"><bdi>{user.displayName}</bdi></span>
    <ChevronDown size={15} aria-hidden="true" />
  </Popover>;
}
