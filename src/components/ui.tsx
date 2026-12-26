import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function IconButton({ label, onClick, children, disabled }: { label: string; onClick: (e: React.MouseEvent<HTMLElement>) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button className="icon-btn" title={label} aria-label={label} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

export type MenuItem = { label: string; onClick: () => void; className?: string; checked?: boolean; icon?: ReactNode; hint?: ReactNode } | "-";

/** Opens with its left edge at `x`, or its right edge if `end` is set. */
export function Menu({ at, items, onClose }: { at: { x: number; y: number; end?: boolean }; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number }>(at);
  useLayoutEffect(() => {
    const el = ref.current!;
    const b = el.getBoundingClientRect();
    setPos({ x: Math.min(at.end ? at.x - b.width : at.x, innerWidth - b.width - 8), y: Math.min(at.y, innerHeight - b.height - 8) });
    const back = document.activeElement as HTMLElement | null;
    (el.querySelector<HTMLElement>('[aria-checked="true"]') ?? el.querySelector<HTMLElement>("button"))?.focus();
    return () => back?.focus?.();
  }, [at.x, at.y, at.end]);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      onClose();
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const all = [...ref.current!.querySelectorAll("button")];
      const i = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length].focus();
    }
    e.stopPropagation();
  };
  return createPortal(
    <div className="menu-backdrop" onMouseDown={onClose} onContextMenu={(e) => (e.preventDefault(), onClose())}>
      <div className="menu" role="menu" ref={ref} style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.stopPropagation()} onKeyDown={key}>
        {items.map((it, i) =>
          it === "-" ? (
            <hr key={i} />
          ) : (
            <button
              key={i}
              role={it.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={it.checked}
              className={it.className}
              onMouseEnter={(e) => e.currentTarget.focus()}
              onClick={() => (onClose(), it.onClick())}
            >
              {it.icon}
              {it.label}
              {it.hint && <span className="hint">{it.hint}</span>}
            </button>
          ),
        )}
      </div>
    </div>,
    document.body,
  );
}

export const Chevron = () => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 9 6 6 6-6" /></svg>
);

/** A button that shows its current value and opens a menu of choices. */
export function Picker<T extends string>({ value, options, onChange, label, className }: {
  value: T; options: { value: T; label: string; className?: string }[]; onChange: (v: T) => void; label: string; className?: string;
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        className={`picker ${className ?? ""}`}
        aria-label={label}
        aria-haspopup="menu"
        onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect();
          setAt({ x: b.left, y: b.bottom + 4 });
        }}
      >
        {options.find((o) => o.value === value)?.label ?? value}
        <Chevron />
      </button>
      {at && <Menu at={at} onClose={() => setAt(null)} items={options.map((o) => ({ label: o.label, className: o.className, checked: o.value === value, onClick: () => onChange(o.value) }))} />}
    </>
  );
}

export function Tabs<T extends string>({ value, items, onChange }: { value: T; items: { value: T; label: string; count?: number; dot?: boolean }[]; onChange: (v: T) => void }) {
  return (
    <div className="section-tabs" role="tablist">
      {items.map((i) => (
        <button key={i.value} role="tab" aria-selected={i.value === value} onClick={() => onChange(i.value)}>
          {i.label}
          {!!i.count && <span className="count">{i.count}</span>}
          {i.dot && <span className="has" aria-label="set" />}
        </button>
      ))}
    </div>
  );
}

export function Modal({ children, onClose, className, label }: { children: ReactNode; onClose: () => void; className?: string; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    const el = ref.current!;
    if (!el.contains(document.activeElement)) (el.querySelector<HTMLElement>("[data-autofocus]") ?? el).focus();
    return () => back?.focus?.();
  }, []);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
    if (e.key === "Tab") {
      const f = [...ref.current!.querySelectorAll<HTMLElement>("button:not(:disabled),input,textarea,select")];
      const edge = e.shiftKey ? f[0] : f[f.length - 1];
      if (document.activeElement === edge || document.activeElement === ref.current) {
        e.preventDefault();
        (e.shiftKey ? f[f.length - 1] : f[0])?.focus();
      }
    }
  };
  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${className ?? ""}`} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={ref} onKeyDown={key}>
        {children}
      </div>
    </div>
  );
}
