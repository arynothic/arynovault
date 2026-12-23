"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

export function Popover({ label, className, children, controls }: {
  label: string;
  className: string;
  children: ReactNode;
  controls(close: () => void): ReactNode;
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const viewportEvents = useRef<AbortController | null>(null);

  useEffect(() => () => viewportEvents.current?.abort(), []);

  function place() {
    viewportEvents.current?.abort();
    const trigger = anchor.current;
    const panel = popup.current;
    if (!trigger || !panel || !panel.matches(":popover-open")) return;
    const { width, height } = panel.getBoundingClientRect();
    const { top, bottom, right, left } = trigger.getBoundingClientRect();
    const edge = document.documentElement.dir === "rtl" ? left : right - width;
    const x = Math.min(Math.max(8, edge), innerWidth - width - 8);
    const y = bottom + height + 12 <= innerHeight ? bottom + 5 : Math.max(8, top - height - 5);
    panel.style.setProperty("--popup-x", `${x}px`);
    panel.style.setProperty("--popup-y", `${y}px`);
    panel.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });

    const listener = new AbortController();
    viewportEvents.current = listener;
    window.addEventListener("scroll", (event) => {
      if (event.target instanceof Node && panel.contains(event.target)) return;
      if (panel.matches(":popover-open")) panel.hidePopover();
    }, { capture: true, signal: listener.signal });
    window.addEventListener("resize", () => {
      if (panel.matches(":popover-open")) panel.hidePopover();
    }, { signal: listener.signal });
  }

  function close() {
    popup.current?.hidePopover();
    anchor.current?.focus();
  }

  return <>
    <button ref={anchor} type="button" className={className} aria-label={label} popoverTarget={id}>{children}</button>
    <div ref={popup} id={id} className="action-popover" popover="auto" onToggle={place} aria-label={label} role="group">
      {controls(close)}
    </div>
  </>;
}
