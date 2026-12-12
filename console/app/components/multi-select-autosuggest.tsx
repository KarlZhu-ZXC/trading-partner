"use client";

import { Input, Button, FilterChip } from "./ui/controls";
import multiStyles from "./ui/multi-select.module.css";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Plus, Search } from "lucide-react";

export type AutosuggestOption = {
  value: string;
  label: string;
  description?: string;
};

export function MultiSelectAutosuggest({
  label,
  placeholder,
  options,
  value,
  onChange,
  maxSuggestions = 10,
  closeOnSelect = false,
  required = false,
}: {
  label: string;
  placeholder: string;
  options: ReadonlyArray<AutosuggestOption>;
  value: ReadonlyArray<string>;
  onChange: (value: string[]) => void;
  maxSuggestions?: number;
  closeOnSelect?: boolean;
  required?: boolean;
}) {
  const generatedId = useId().replaceAll(":", "");
  const listboxId = `autosuggest-${generatedId}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [above, setAbove] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const chinese = /[\u3400-\u9fff]/u.test(label);
  const selected = useMemo(
    () => value.flatMap((selectedValue) => {
      const option = options.find((candidate) => candidate.value === selectedValue);
      return option ? [option] : [];
    }),
    [options, value],
  );
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const suggestions = useMemo(
    () => options
      .filter((option) => !value.includes(option.value))
      .filter((option) => {
        if (!normalizedQuery) return true;
        return [option.label, option.value, option.description ?? ""]
          .some((candidate) => candidate.toLocaleLowerCase().includes(normalizedQuery));
      })
      .slice(0, maxSuggestions),
    [maxSuggestions, normalizedQuery, options, value],
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    const menu = menuRef.current;
    if (!open || !root || !menu) return;
    const measure = () => {
      const bounds = root.getBoundingClientRect();
      const frame = root.closest(".dialog-scroll")?.getBoundingClientRect();
      const top = Math.max(frame?.top ?? 0, 0);
      const bottom = Math.min(frame?.bottom ?? innerHeight, window.visualViewport?.height ?? innerHeight);
      const roomBelow = bottom - bounds.bottom;
      const roomAbove = bounds.top - top;
      const flip = roomBelow < Math.min(menu.scrollHeight + 16, 280) && roomAbove > roomBelow;
      setAbove(flip);
      menu.style.maxHeight = Math.max(80, Math.min(300, (flip ? roomAbove : roomBelow) - 14)) + "px";
    };
    measure();
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, suggestions.length, value.length, query]);

  useLayoutEffect(() => {
    if (!open) return;
    const list = menuRef.current;
    const current = document.getElementById(listboxId + "-" + activeIndex);
    if (!list || !current) return;
    const top = current.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    if (top + current.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top + current.offsetHeight - list.clientHeight;
    }
  }, [open, listboxId, activeIndex, normalizedQuery]);

  useEffect(() => {
    if (!open) return;
    function closeOnOutsidePointer(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    window.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => {
      window.removeEventListener("pointerdown", closeOnOutsidePointer);
    };
  }, [open]);

  useEffect(() => {
    if (activeIndex >= suggestions.length) setActiveIndex(0);
  }, [activeIndex, suggestions.length]);

  function select(option: AutosuggestOption) {
    onChange([...value, option.value]);
    setQuery("");
    setActiveIndex(0);
    setOpen(!closeOnSelect);
    if (!closeOnSelect) inputRef.current?.focus();
  }

  function remove(selectedValue: string) {
    onChange(value.filter((item) => item !== selectedValue));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      event.preventDefault();
      setOpen(false);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => open && suggestions.length ? (index + 1) % suggestions.length : 0);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => suggestions.length ? (open ? (index - 1 + suggestions.length) % suggestions.length : suggestions.length - 1) : 0);
      return;
    }
    if (event.key === "Enter" && open && suggestions[activeIndex]) {
      event.preventDefault();
      select(suggestions[activeIndex]);
      return;
    }
    if (event.key === "Backspace" && !query && value.length > 0) {
      remove(value[value.length - 1]);
    }
  }

  return <div className={`${multiStyles.root} multi-autosuggest`} ref={rootRef} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <span className="multi-autosuggest-label">{required && <b className="required-mark" aria-hidden="true">*</b>} {label}</span>
    <div className={`multi-autosuggest-control${open ? " open" : ""}`} onClick={() => inputRef.current?.focus()}>
      {selected.map((option) => <FilterChip key={option.value} label={option.label} title={option.description} onRemove={() => remove(option.value)}>{option.label}</FilterChip>)}
      <span className="multi-autosuggest-input-wrap"><Search aria-hidden="true" /><Input appearance="embedded" ref={inputRef} role="combobox" aria-label={label} aria-required={required || undefined} aria-autocomplete="list" aria-expanded={open} aria-controls={listboxId} aria-activedescendant={open && suggestions[activeIndex] ? `${listboxId}-${activeIndex}` : undefined} autoComplete="off" value={query} placeholder={selected.length ? chinese ? "继续添加…" : "Add…" : placeholder} onFocus={() => setOpen(true)} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); setOpen(true); }} onKeyDown={handleKeyDown} /></span>
    </div>
    {open ? <div ref={menuRef} data-above={above} className="multi-autosuggest-menu" id={listboxId} role="listbox" aria-label={chinese ? `${label}候选项` : `${label} Suggestions`}>
      {suggestions.length ? suggestions.map((option, index) => <Button id={`${listboxId}-${index}`} type="button" role="option" tabIndex={-1} aria-selected={index === activeIndex} className={index === activeIndex ? "active" : ""} key={option.value} onPointerDown={(event) => event.preventDefault()} onClick={() => select(option)}><span><strong>{option.label}</strong>{option.description ? <small>{option.description}</small> : null}</span><Plus aria-hidden="true" /></Button>) : <p>{chinese ? "没有匹配项" : "No matching suggestions."}</p>}
      {query.trim() ? <small className="multi-autosuggest-hint">{chinese ? "选择一项后生效" : "Typed text is not applied until a suggestion is selected."}</small> : null}
    </div> : null}
  </div>;
}
