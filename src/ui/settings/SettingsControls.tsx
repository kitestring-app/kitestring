import { useState, type KeyboardEvent } from "react";
import type { SettingsTab } from "../../state/settings";

/** One name per settings section, for the sidebar and the "Default settings tab" list. */
export const TAB_LABELS: Record<SettingsTab, string> = {
  themes: "Themes", clock: "Clock", timer: "Focus Timer", stats: "Stats", quotes: "Quotes", extras: "Extras", connections: "Connections", data: "Your data", about: "About",
};

/** Shared switch, also re-exported by SettingsDrawer for existing callers. */
export function Toggle({ title, help, checked, onChange, disabled = false }: { title: string; help?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="opt">
      <input type="checkbox" className="switch" style={disabled ? { opacity: 0.5 } : undefined} disabled={disabled} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <div>
        <b>{title}</b>
        {help && <span>{help}</span>}
      </div>
    </label>
  );
}

/** A whole number you can clear and retype. Only a value in range is saved; leaving the field puts back the last good one. */
export function NumberInput({ id, value, min, max, onChange }: { id: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string>();
  const valid = (text: string) => { const n = Number(text); return text.trim() !== "" && Number.isInteger(n) && n >= min && n <= max; };
  return <input id={id} type="number" min={min} max={max} step={1} value={draft ?? value} aria-invalid={draft !== undefined && !valid(draft)}
    onChange={(e) => { setDraft(e.target.value); if (valid(e.target.value)) onChange(Number(e.target.value)); }}
    onBlur={() => {
      const n = Math.round(Number(draft));
      if (draft?.trim() && Number.isFinite(n) && !valid(draft)) onChange(Math.max(min, Math.min(max, n)));
      setDraft(undefined);
    }} />;
}

/** Arrow keys, Home and End move the choice inside a radio group, the way native radio buttons do. */
export function radioKeys(event: KeyboardEvent<HTMLElement>) {
  const radios = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const at = radios.indexOf(event.target as HTMLElement);
  if (at < 0) return;
  const next = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: radios.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  const radio = radios[(next + radios.length) % radios.length];
  radio.focus(); radio.click();
}
