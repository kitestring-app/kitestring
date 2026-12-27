import { useEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "../lib/store";
import { intent, saveIntent } from "../state/intent";
import { appendToNotes } from "../state/notes";
import { closeReflection, reflection, reflectionCurrent, reflectionHeading, type ReflectionOffer } from "../state/reflection";
import { useTimerView } from "../state/timer";
import { FocusCard } from "./FocusCard";
import "./ReflectionCard.css";

// A break can end or another panel can open mid-sentence; the words are still here next time.
let draft = "";

/** Opt-in look back after a block or session: one line for Notes, then the next step. */
export function ReflectionCard({ fallback }: { fallback: ReactNode }) {
  const offer = useStore(reflection);
  const view = useTimerView();
  return reflectionCurrent(offer, view.state) ? <Steps key={offer.id} offer={offer} /> : fallback;
}

function Steps({ offer }: { offer: ReflectionOffer }) {
  const pin = useStore(intent);
  const [step, setStep] = useState<"note" | "next">("note");
  const [text, setText] = useState(draft);
  const [next, setNext] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(pin);
  const nextInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (step === "next") nextInput.current?.focus(); }, [step]);

  const write = (value: string) => { draft = value; setText(value); };
  const goNext = (kept: boolean) => { revision.current = intent.get(); setNext(intent.get().action); setSaved(kept); setError(""); setStep("next"); };
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await work(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save. Try again."); }
    finally { setBusy(false); }
  };
  const saveNote = () => run(async () => {
    await appendToNotes(reflectionHeading(offer), text.trim());
    write(""); goNext(true);
  });
  const changed = next.trim() !== pin.action.trim();
  const finish = () => run(async () => {
    if (changed) await saveIntent({ action: next.trim() }, revision.current);
    closeReflection(offer.id);
  });

  const note = step === "note" ? "Optional, and never graded. What you write goes to Notes." : saved ? "Saved in Notes. What will you pick up next?" : "What will you pick up next?";
  return <FocusCard title={step === "note" ? "Look back" : "Next step"} icon="notebook-pen" label="Look back on this session" className="reflection-card" closeDisabled={busy}
    note={note} onClose={() => closeReflection(offer.id)} actions={<div className="recovery-buttons">
      {step === "note" ? <>
        <button className="btn primary" type="submit" form="reflection-form" disabled={busy || !text.trim()}>Save</button>
        <button className="btn" type="button" disabled={busy} onClick={() => goNext(false)}>Skip</button>
      </> : <button className="btn primary" type="submit" form="reflection-form" disabled={busy}>{!changed ? "Done" : next.trim() ? "Pin it" : "Clear pin"}</button>}
    </div>}>
    <form id="reflection-form" onSubmit={event => { event.preventDefault(); if (step === "next") void finish(); else if (text.trim()) void saveNote(); }}>
      {step === "note" ? <label>How did it go?
        <textarea className="input" rows={2} maxLength={2000} value={text} disabled={busy} placeholder="What moved, what got in the way" onChange={event => write(event.target.value)} />
      </label> : <label>Next action
        <input ref={nextInput} className="input" maxLength={500} value={next} disabled={busy} placeholder="One small action to start with" onChange={event => setNext(event.target.value)} />
      </label>}
    </form>
    {error && <p className="small" role="alert">{error}</p>}
  </FocusCard>;
}
