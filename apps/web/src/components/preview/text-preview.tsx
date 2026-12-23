"use client";

import type { ObjectAccess } from "@cloudvault/shared";
import { useEffect, useState, type ReactNode } from "react";
import { readPreviewText, safeObjectUrl } from "../../lib/object-access";

const lexemes = /(?:\/\/[^\n]*|#[^\n]*|"[^"\n]*"|'[^'\n]*'|\b(?:true|false|null|let|const|function|return|class|import|export|module|def|if|else|for|while|async|await|from)\b|\b\d+(?:\.\d+)?\b)/g;
const codeTypes = /\.(?:json|js|jsx|ts|tsx|py|rb|rs|go|java|kt|css|xml|html|sql|sh|c|cpp|yaml|yml|toml|md|tsx?)$/i;

export function highlightSource(text: string, name: string): ReactNode {
  if (!codeTypes.test(name) || text.length > 65_536) return text;
  const pieces: ReactNode[] = [];
  let offset = 0;
  for (const match of text.matchAll(lexemes)) {
    const start = match.index;
    const token = match[0];
    if (pieces.length >= 2800) break;
    pieces.push(text.slice(offset, start));
    const role = token.startsWith("//") || token.startsWith("#") ? "comment"
      : token.startsWith('"') || token.startsWith("'") ? "string" : /^\d/.test(token) ? "number" : "keyword";
    pieces.push(<span key={start} className={`syntax-${role}`}>{token}</span>);
    offset = start + token.length;
  }
  pieces.push(text.slice(offset));
  return pieces;
}

export default function TextPreview({ access, name, truncated, retry }: { access: ObjectAccess; name: string; truncated: boolean; retry(): void }) {
  const [content, setContent] = useState<{ text: string; clipped: boolean } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setContent(null);
    setError("");
    async function load() {
      try {
        const response = await fetch(safeObjectUrl(access.url, true), {
          headers: access.headers, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        const content = await readPreviewText(response);
        if (!controller.signal.aborted) setContent(content);
      } catch {
        if (!controller.signal.aborted) setError("Unable to load this text preview. Refresh the preview and try again.");
      }
    }
    void load();
    return () => controller.abort();
  }, [access]);

  if (error) return <div className="preview-fallback" role="status"><p>{error}</p><button className="button" onClick={retry}>Refresh preview</button></div>;
  if (!content) return <p className="preview-fallback" role="status">Loading text preview…</p>;
  return <div className="text-preview">
    {truncated || content.clipped ? <p className="preview-caption">Showing the first 256 KiB.</p> : null}
    {content.text ? <pre aria-label="File contents" tabIndex={0}><code>{highlightSource(content.text, name)}</code></pre> : <p className="preview-fallback">This file is empty.</p>}
  </div>;
}
