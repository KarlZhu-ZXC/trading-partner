"use client";

import { useEffect, useRef, useState } from "react";
import { Moon, SlidersHorizontal, Sun } from "lucide-react";
import { Button, IconButton } from "./ui/controls";
import styles from "./ui/theme-switch.module.css";

const densities = [["compact", "紧凑"], ["standard", "标准"], ["relaxed", "舒适"]] as const;

function save(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Appearance still works without storage. */ }
}

export function ThemeSwitch() {
  const [theme, setTheme] = useState("light");
  const [density, setDensity] = useState("standard");
  const [reduced, setReduced] = useState(false);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const { dataset } = document.documentElement;
    setTheme(dataset.theme ?? "light");
    setDensity(dataset.density ?? "standard");
    setReduced(dataset.motion === "reduced");
  }, []);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  function selectTheme(value: "light" | "dark") {
    document.documentElement.dataset.theme = value;
    save("trading-partner-theme", value);
    setTheme(value);
  }

  const themes = <div className={styles.themes} role="group" aria-label="主题">
    <IconButton size="sm" aria-label="Light Theme" title="浅色" aria-pressed={theme === "light"} onClick={() => selectTheme("light")}><Sun aria-hidden="true" /></IconButton>
    <IconButton size="sm" aria-label="Dark Theme" title="深色" aria-pressed={theme === "dark"} onClick={() => selectTheme("dark")}><Moon aria-hidden="true" /></IconButton>
  </div>;
  return <div ref={root} className={styles.root} onKeyDown={e => {
    if (e.key === "Escape" && open) {
      e.stopPropagation(); setOpen(false); toggle.current?.focus();
    }
  }}>
    {themes}
    <IconButton ref={toggle} className="appearance-toggle" title="显示与动效" aria-label="显示与动效" aria-expanded={open}
      onClick={() => setOpen(v => !v)}><SlidersHorizontal aria-hidden="true" /></IconButton>
    {open && <section className={styles.popover} aria-label="显示偏好">
      {themes}
      <strong>信息密度</strong>
      <div className={styles.choices}>
        {densities.map(([id, label]) => <Button key={id} size="sm" aria-pressed={density === id}
          onClick={() => { document.documentElement.dataset.density = id; setDensity(id); save("tp-density", id); }}>{label}</Button>)}
      </div>
      <Button aria-pressed={reduced} onClick={() => {
        const next = reduced ? "system" : "reduced";
        document.documentElement.dataset.motion = next;
        save("tp-motion", next); setReduced(!reduced);
      }}>减少动态效果 · {reduced ? "已开启" : "跟随系统"}</Button>
    </section>}
  </div>;
}
