import { useDashboardFit } from "./useDashboardFit";
import { NextAction } from "./NextAction";
import { FocusCardSlot } from "./FocusCardSlot";
import { openParkingReview } from "../state/parkingReview";
import { StartSupport } from "./StartSupport";
import { QuickPicks } from "./QuickPicks";
import { EndSessionControl, HardModeBadge } from "./timer/EndSession";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useStore } from "../lib/store";
import { settings, settingsUpdate, type TallyId } from "../state/settings";
import { currentTask, tasks } from "../state/tasks";
import { reminderStatus, timerActions, useTimerView } from "../state/timer";
import { SEGMENT_LABEL, type Segment } from "../state/timerEngine";
import { Icon } from "./icons";
import { FACES } from "./timer/faces";
import { openPip } from "./pip";
import "./FocusView.css";
import "./FocusAlign.css";
import { QuoteLine } from "./QuoteLine";
import { installQuietRun } from "./quietRun";

import { parked } from "../state/parked";
import { ParkCapture } from "./ParkCapture";
import { Glyph, glyphFor, type GlyphName } from "./Glyph";

// Static and story-style tallies: the icon changes as the round progresses. Line icons, no emoji.
const STORY: Record<Exclude<TallyId, "dots">, GlyphName[]> = {
  tomato: ["apple"],
  check: ["circle-check"],
  star: ["star"],
  tree: ["sprout", "leaf", "trees", "tree-pine", "mountain", "sun"],
  tokyo: ["plane", "tower-control", "utensils", "castle", "coffee", "mountain-snow"],
  stem: ["flask-conical", "telescope", "dna", "cog", "calculator", "rocket"],
  chess: ["chess-pawn", "chess-knight", "chess-bishop", "chess-rook", "chess-queen", "chess-king"],
};
/** Four markers, two filled: the preview used in Settings > Timer. */
export function TallyPreview({ id }: { id: TallyId }) {
  return (
    <span className="tallies preview" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => {
        const g = tallyGlyph(id, i);
        const on = i < 2;
        return g ? <span key={i} className={`tally ${on ? "on" : ""}`}><Glyph name={g} size={16} filled={on && (g === "star" || g === "apple")} /></span> : <span key={i} className={`dot ${on ? "on" : ""}`} />;
      })}
    </span>
  );
}

function tallyGlyph(id: TallyId, i: number): GlyphName | null {
  if (id === "dots") return null;
  const seq = STORY[id];
  return seq[i % seq.length];
}

export function FocusView({ captureOpen, onPark, onCaptureClose, onChooseTask = () => {}, onRecall, closeOutVisible = true }: { closeOutVisible?: boolean; onRecall?: () => void; onChooseTask?: () => void; captureOpen: boolean; onPark: () => void; onCaptureClose: () => void }) {
  const fit = useDashboardFit();
  useQuietRun();
  const reminder = useSyncExternalStore(reminderStatus.subscribe, reminderStatus.get);
  const count = useStore(parked, all => all.filter(item => item.status === "open").length);
  const v = useTimerView();
  const started = v.running || !!v.state.frozen || v.state.elapsedBefore > 0 || !!v.state.boundary;
  const t = useStore(settings, (s) => s.timer);
  // While a block runs, reset and skip wait under More, so Pause has one quiet control each side. They come back when it
  // is paused. Hard mode keeps them in view (locked), and a stopwatch keeps Finish, because that is how it ends.
  const tucked = v.running && !v.hardLocked && t.mode !== "stopwatch";
  const [pipMsg, setPipMsg] = useState("");
  const look = useStore(settings, (s) => s.appearance.look);
  const size = useStore(settings, (s) => s.clock.size);
  const showQuote = useStore(settings, (s) => s.quotes.inFocus);
  const task = useStore(tasks, (all) => currentTask(all));
  // A look's signature face is the default when the timer style has not been
  // explicitly chosen. Derived at render time so restored settings, dev ?look=
  // URLs and imports also show the hero; explicit user choices are preserved.
  // The hero root is zero-height (art layered behind in-flow digits), so this
  // does not change the focus layout contract.
  const effectiveStyle = t.style === "default" && look === "chessboard" ? "clock"
    : t.style === "default" && look === "sweet-tape" ? "tape" : t.style;
  const Face = FACES[effectiveStyle];

  const segs: Segment[] =
    t.mode === "5217" ? ["focus", "short"] : t.mode === "animedoro" ? ["focus", "long"] : t.mode === "pomodoro" ? ["focus", "short", "long"] : ["focus"];
  const label = (s: Segment) => (v.hiddenTime ? SEGMENT_LABEL[s] : t.mode === "animedoro" && s === "long" ? "Watch time" : t.mode === "stopwatch" && s === "focus" ? "Stopwatch" : t.mode === "countdown" && s === "focus" ? "Countdown" : SEGMENT_LABEL[s]);
  const n = t.mode === "pomodoro" ? t.longEvery : 0;
  const filled = v.state.segment === "focus" ? v.state.round : v.state.segment === "long" ? n : v.state.round;

  return (
    <NextAction closeOutVisible={closeOutVisible}>{(pin, closeOut, editPin) => <section ref={fit} className={`center focus-center size-${size}${v.running ? " is-running" : ""}`} role="main" aria-label="Focus timer">
      <h1 className={`headline ${task?.title ? "task" : "prompt"}`}>
        {task?.title ? (
          <>
            {glyphFor(task.emoji) && <Glyph name={glyphFor(task.emoji)!} size={30} />}
            {task.title}
          </>
        ) : (
          // The question is also where you answer it: clicking opens the pinned next action.
          <button type="button" className="headline-ask" onClick={editPin}>What do you want to focus on?</button>
        )}
      </h1>
      {segs.length > 1 && (
        <div className="tabs chrome" role="group" aria-label="Segment">
          {segs.map((s) => (
            <button key={s} disabled={v.hardLocked} title={v.hardLocked ? "Hard mode: this block runs to the end" : undefined} aria-pressed={v.state.segment === s} onClick={() => timerActions.goTo(s)}>
              {label(s)}
            </button>
          ))}
        </div>
      )}
      <div className="tallies" role={n ? "img" : undefined} aria-label={n ? `${filled} of ${n} focus sessions this round` : undefined}>
        {Array.from({ length: n }, (_, i) => {
          const effectiveTally = t.tally === "dots" && look === "chessboard" ? "chess" : t.tally;
          const glyph = tallyGlyph(effectiveTally, i);
          const on = i < filled;
          const current = !on && i === filled && v.state.segment === "focus";
          const cls = `${on ? "on" : ""} ${current ? "current" : ""}`.trim();
          return glyph ? <span key={i} className={`tally ${cls}`}><Glyph name={glyph} size={18} filled={on && (glyph === "star" || glyph === "apple")} /></span> : <span key={i} className={`dot ${cls}`} />;
        })}
      </div>
      <div className="time-display">
        {v.hiddenTime ? <p className="timer-hidden">{label(v.state.segment)} · {v.running ? "Running" : "Paused"}</p> :
          <Face display={v.display} progress={v.progress} showNumbers={t.showNumbers} big segment={v.state.segment} />}
        <button type="button" className="time-display-toggle" aria-label={`Time display: ${{ remaining: "Remaining", elapsed: "Elapsed", hidden: "Hidden" }[t.display]}. Switch to ${{ remaining: "Elapsed", elapsed: "Hidden", hidden: "Remaining" }[t.display]}`}
          title="Tap the timer to switch Remaining, Elapsed or Hidden"
          onClick={() => settingsUpdate("timer", { display: t.display === "remaining" ? "elapsed" : t.display === "elapsed" ? "hidden" : "remaining" })} />
      </div>
      {/* screen readers: one calm update per minute instead of every second */}
      <span className="sr-only" role="timer" aria-live={v.hiddenTime ? "off" : "polite"} aria-atomic={true}>
        {v.state.boundary && `${label(v.state.boundary.ended)} finished. `}
        {label(v.state.segment)}: {v.timeDescription}
        {v.running ? ", running" : ", paused"}
      </span>
      {!v.hiddenTime && t.progressBar && v.total !== null && (
        <div className="progress-line" aria-hidden="true">
          <i style={{ width: `${v.progress * 100}%` }} />
        </div>
      )}
      {pin}
      {reminder && <p className="muted small" role="status">{reminder}</p>}
      {/* Before a block starts, Start stands alone. Reset and skip join once there is something to reset or skip;
          the floating timer (and park, until a block runs) wait under More. */}
      {/* Three columns: Start/Pause stays on the timer's centre line however many controls sit either side of it. */}
      <div className={`controls chrome ${started ? "" : "idle"}`}>
        <div className="controls-side controls-before">
          {tucked && <button className="iconbtn" onClick={onPark} aria-label="Park a thought · P" title="Park a thought · P"><Icon.park /></button>}
          {started && !tucked && <>
            <button className="iconbtn" disabled={v.hardLocked} title={v.hardLocked ? "Hard mode: this block runs to the end" : undefined} onClick={() => timerActions.reset()} aria-label="Reset this session · R">
              <Icon.reset />
            </button>
            <button className="iconbtn" disabled={v.hardLocked} title={v.hardLocked ? "Hard mode: this block runs to the end" : undefined} onClick={() => timerActions.skip()} aria-label={t.mode === "stopwatch" ? "Finish session · N" : "Skip to next · N"}>
              {t.mode === "stopwatch" ? <Icon.stop /> : <Icon.skip />}
            </button>
          </>}
        </div>
        <button className="iconbtn primary" disabled={v.hardLocked && v.running} title={v.hardLocked && v.running ? "Hard mode: this block runs to the end" : undefined} onClick={() => timerActions.toggle()} aria-label={v.running ? "Pause · Space" : "Start · Space"}>
          {v.running ? <Icon.pause /> : <Icon.play />}
          {/* Before the first start the button is a full bar, so it says what it does. Its accessible name is the aria-label. */}
          {!started && !v.running && <span className="start-word" aria-hidden="true">Start</span>}
        </button>
        <div className="controls-side controls-after">
          {v.running && !tucked && <button className="iconbtn" onClick={onPark} aria-label="Park a thought · P" title="Park a thought · P"><Icon.park /></button>}
          <MoreControls park={v.running ? undefined : onPark} blockControls={tucked} onPipError={setPipMsg} />
          {!v.hardLocked && <EndSessionControl />}
        </div>
      </div>
      <FocusCardSlot override={closeOut} onChooseTask={onChooseTask} onRecall={onRecall} />
      <StartSupport />
      {/* Hard mode's note takes the place of the short-start row, at the same height. */}
      {v.hardLocked && <div className="hard-row"><HardModeBadge pendingOff={v.hardModePendingOff} /><EndSessionControl /></div>}
      <QuickPicks />
      <ParkCapture open={captureOpen} onClose={onCaptureClose} />
      {count > 0 && (v.running && v.state.segment === "focus" ? <span className="park-chip muted small">{count} parked</span> :
        <button className="btn small park-chip" onClick={openParkingReview}>{count} parked</button>)}
      {pipMsg && <p className="muted small" role="status" style={{ marginTop: 10 }}>{pipMsg}</p>}
      {showQuote && <QuoteLine />}
    </section>}</NextAction>
  );
}

/** After a few untouched seconds a running block steps back to the time; before a block, only the quote and footer do (see quietRun.ts). */
function useQuietRun() {
  const running = useTimerView().running;
  useEffect(() => installQuietRun(document.documentElement, window, undefined, running ? "focusQuiet" : "startQuiet"), [running]);
}

/** The rarely used focus controls, one tap away. A disclosure, so Tab order and screen readers stay simple. */
function MoreControls({ park, blockControls = false, onPipError }: { park?: () => void; blockControls?: boolean; onPipError: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); wrap.current?.querySelector<HTMLButtonElement>(".controls-more-toggle")?.focus(); } };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", key); };
  }, [open]);
  const act = (run: () => unknown) => { setOpen(false); wrap.current?.querySelector<HTMLButtonElement>(".controls-more-toggle")?.focus(); run(); };
  const pipUnavailable = typeof window !== "undefined" && !window.desktop?.floatTimer && !window.documentPictureInPicture;
  return (
    <div className="controls-more-wrap" ref={wrap}>
      <button type="button" className="iconbtn controls-more-toggle" aria-label="More controls" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(o => !o)}>
        <Icon.more />
      </button>
      {open && <div id={id} className="controls-more">
        <button type="button" className={`controls-more-item ${pipUnavailable ? "pip-unavailable" : ""}`} aria-label="Floating timer" onClick={() => { setOpen(false); void openPip().then((err) => err && onPipError(err)); }}>
          <Icon.pip /><span aria-hidden="true">Floating timer</span>
        </button>
        {park && <button type="button" className="controls-more-item" aria-label="Park a thought · P" onClick={() => { setOpen(false); park(); }}>
          <Icon.park /><span aria-hidden="true">Park a thought</span><kbd aria-hidden="true">P</kbd>
        </button>}
        {blockControls && <>
          <button type="button" className="controls-more-item" aria-label="Reset this session · R" onClick={() => act(timerActions.reset)}>
            <Icon.reset /><span aria-hidden="true">Reset this session</span><kbd aria-hidden="true">R</kbd>
          </button>
          <button type="button" className="controls-more-item" aria-label="Skip to next · N" onClick={() => act(timerActions.skip)}>
            <Icon.skip /><span aria-hidden="true">Skip to next</span><kbd aria-hidden="true">N</kbd>
          </button>
        </>}
      </div>}
    </div>
  );
}
