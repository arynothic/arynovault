"use client";

import { Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";

export function ThemeToggle({ initial }: { initial: "light" | "dark" | null }) {
  const [dark, setDark] = useState(initial === "dark");
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => {
      const explicit = document.documentElement.dataset.theme;
      setDark(explicit ? explicit === "dark" : media.matches);
    };
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  function toggle() {
    const theme = dark ? "light" : "dark";
    const root = document.documentElement;
    root.classList.add("theme-switching");
    root.dataset.theme = theme;
    root.getBoundingClientRect();
    root.classList.remove("theme-switching");
    document.cookie = `cloudvault_theme=${theme}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    setDark(!dark);
  }

  return (
    <button className="icon-button theme-button" type="button" onClick={toggle} aria-label="Dark theme" aria-pressed={dark}>
      <Sun className="show-dark" size={19} aria-hidden="true" />
      <Moon className="show-light" size={19} aria-hidden="true" />
    </button>
  );
}
