"use client";

import type { ComponentProps, ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, ChevronDown, LoaderCircle, X } from "lucide-react";
import controlStyles from "./controls.module.css";

export type ButtonVariant = "primary" | "secondary" | "danger";
export type ControlSize = "sm" | "md";
type ButtonProps = ComponentProps<"button"> & { variant?: ButtonVariant; size?: ControlSize; busy?: boolean; busyLabel?: string; wrap?: boolean };

export function Button({ variant = "secondary", size = "md", busy = false, busyLabel = "Working…", disabled, className = "", children, type = "button", wrap = false, ...props }: ButtonProps) {
  return <button {...props} type={type} disabled={disabled || busy} aria-busy={busy || undefined} className={`${controlStyles.button} ${controlStyles[variant]} ${controlStyles[size]} ${wrap ? controlStyles.wrap : ""} ${className}`}>
    {busy && <LoaderCircle className={controlStyles.spinner} aria-hidden="true" />}{busy ? busyLabel : children}
  </button>;
}

export function LinkButton({ href, children, className = "", size = "md", external = false, wrap = false, ...props }: Omit<ComponentProps<"a">, "href"> & { href: string; size?: ControlSize; external?: boolean; wrap?: boolean }) {
  const classes = `${controlStyles.button} ${controlStyles.secondary} ${controlStyles[size]} ${wrap ? controlStyles.wrap : ""} ${className}`;
  const content = <><span>{children}</span>{external ? <ArrowUpRight aria-hidden="true" /> : <ArrowRight aria-hidden="true" />}</>;
  // Native hash navigation emits hashchange for existing tab controllers.
  return href.startsWith("#")
    ? <a {...props} href={href} className={classes}>{content}</a>
    : <Link {...props} href={href} className={classes}>{content}</Link>;
}

export function TextLink({ className = "", ...props }: ComponentProps<"a">) {
  return <a {...props} className={`${controlStyles.textLink} ${className}`} />;
}

export function IconButton({ children, className = "", ...props }: ButtonProps & { "aria-label": string }) {
  return <Button {...props} className={`${controlStyles.iconButton} ${className}`}>{children}</Button>;
}

export function Input({ className = "", appearance = "default", ...props }: ComponentProps<"input"> & { appearance?: "default" | "embedded" }) {
  return <input {...props} className={`${controlStyles.input} ${appearance === "embedded" ? controlStyles.embedded : ""} ${className}`} />;
}
export function Select({ className = "", ...props }: ComponentProps<"select">) {
  return <select {...props} className={`${controlStyles.input} ${controlStyles.select} ${className}`} />;
}
export function Textarea({ className = "", appearance = "default", ...props }: ComponentProps<"textarea"> & { appearance?: "default" | "embedded" }) {
  return <textarea {...props} className={`${controlStyles.input} ${controlStyles.textarea} ${appearance === "embedded" ? controlStyles.embedded : ""} ${className}`} />;
}
export function FilterBar({ className = "", children, ...props }: ComponentProps<"section">) {
  return <section {...props} className={`${controlStyles.filterBar} ${className}`}>{children}</section>;
}
export function DateRange({ startLabel = "Start Date", endLabel = "End Date", start, end, onStartChange, onEndChange, invalid = false }: { startLabel?: string; endLabel?: string; start: string; end: string; onStartChange: (value: string) => void; onEndChange: (value: string) => void; invalid?: boolean }) {
  return <><label className={controlStyles.field}><span><b className="required-mark" aria-hidden="true">*</b>{startLabel}</span><Input type="date" required value={start} aria-invalid={invalid} onChange={(e) => onStartChange(e.target.value)} /></label><label className={controlStyles.field}><span><b className="required-mark" aria-hidden="true">*</b>{endLabel}</span><Input type="date" required value={end} aria-invalid={invalid} onChange={(e) => onEndChange(e.target.value)} /></label></>;
}
export function SelectableRow({ selected, className = "", type = "button", ...props }: ComponentProps<"button"> & { selected?: boolean }) {
  return <button {...props} type={type} className={`${controlStyles.row} ${selected ? controlStyles.selected : ""} ${className}`} />;
}
/** Full-surface reader trigger. Expanded content remains a sibling, never nested controls. */
export function CardTrigger({ children, className = "", type = "button", readingRow = false, ...props }: ComponentProps<"button"> & { readingRow?: boolean }) {
  return <button {...props} type={type} className={`${controlStyles.cardTrigger} ${readingRow ? controlStyles.readingRow : ""} ${className}`}>
    <span className={controlStyles.cardTriggerContent}>{children}</span>
    {props["aria-expanded"] != null ? <ChevronDown className={controlStyles.cardChevron} aria-hidden="true" /> : <ArrowRight aria-hidden="true" />}
  </button>;
}

export function CardLink({ children, className = "", ...props }: ComponentProps<typeof Link>) {
  return <Link {...props} className={`${controlStyles.cardTrigger} ${controlStyles.cardLink} ${className}`}>
    <span className={controlStyles.cardTriggerContent}>{children}</span><ArrowRight aria-hidden="true" />
  </Link>;
}

export function Tag({ children }: { children: ReactNode }) { return <span className={controlStyles.tag}>{children}</span>; }
export function FilterChip({ children, onRemove, label, title }: { children: ReactNode; onRemove: () => void; label: string; title?: string }) {
  return <span className={controlStyles.chip} title={title}><span>{children}</span><IconButton size="sm" aria-label={`Remove ${label}`} onClick={(event) => { event.stopPropagation(); onRemove(); }}><X aria-hidden="true" /></IconButton></span>;
}
export function Table({ className = "", ...props }: ComponentProps<"table">) { return <table {...props} className={`${controlStyles.table} ${className}`} />; }

/** Dismiss-only backdrop: never styled or announced as a primary action. */
export function DismissLayer({ className = "", type = "button", ...props }: ComponentProps<"button"> & { "aria-label": string }) {
  return <button {...props} type={type} className={`${controlStyles.dismissLayer} ${className}`} />;
}

export function MenuItem({ className = "", type = "button", ...props }: ComponentProps<"button">) {
  return <button {...props} type={type} role="menuitem" className={`${controlStyles.menuItem} ${className}`} />;
}
export function SortButton({ className = "", active = false, type = "button", ...props }: ComponentProps<"button"> & { active?: boolean }) {
  return <button {...props} type={type} className={`${controlStyles.sortButton} ${active ? controlStyles.sortActive : ""} ${className}`} />;
}

/** Focusable separator with pointer/keyboard resizing supplied by its owner. */
export function ResizeHandle({ className = "", type = "button", ...props }: ComponentProps<"button"> & { "aria-label": string }) {
  return <button {...props} type={type} role="separator" className={`${controlStyles.resizeHandle} ${className}`} />;
}
