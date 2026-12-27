import { useState, type ChangeEvent } from "react";
import { customAlert, CUSTOM_ALERT_MAX_SECONDS, saveCustomAlert } from "../../audio/customAlert";
import { ALERT_SOUNDS, type AlertSound } from "../../audio/alertSynth";
import { useStore } from "../../lib/store";
import { settings, settingsUpdate } from "../../state/settings";
import "./CustomSoundRow.css";

export const SOUND_LABEL: Record<AlertSound, string> = {
  signature: "Signature", bell: "Bell", chime: "Chime", digital: "Digital", wood: "Wood", none: "None", custom: "Your sound",
};
/** Your sound is offered once there is a file, or while a cue still names one that is missing here. */
export const soundChoices = (own: boolean): AlertSound[] => own ? [...ALERT_SOUNDS.slice(0, -1), "custom", "none"] : [...ALERT_SOUNDS];

/** Settings > Focus Timer > Alerts: pick, replace or remove your own alarm sound. */
export function CustomSoundRow() {
  const own = useStore(customAlert);
  const { focusDoneSound, breakOverSound } = useStore(settings, s => s.timer);
  const used = focusDoneSound === "custom" || breakOverSound === "custom";
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget, file = input.files?.[0];
    if (!file) return;
    setBusy(true); setMessage(""); setError("");
    try {
      const saved = await saveCustomAlert(file);
      const t = settings.get().timer;
      if (t.focusDoneSound !== "custom" && t.breakOverSound !== "custom") {
        settingsUpdate("timer", { focusDoneSound: "custom", alertSound: "custom" });
        setMessage(`${saved.name} now plays when focus is done. You can pick it for Break over too.`);
      } else setMessage(`Your sound is now ${saved.name}.`);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); input.value = ""; }
  };
  const remove = () => {
    const t = settings.get().timer;
    const keep = (sound: AlertSound): AlertSound => sound === "custom" ? "signature" : sound;
    settingsUpdate("timer", { focusDoneSound: keep(t.focusDoneSound), breakOverSound: keep(t.breakOverSound), alertSound: keep(t.focusDoneSound) });
    customAlert.set(null);
    setError(""); setMessage(used ? "Removed. Signature plays instead." : "Removed.");
  };

  return <div className="custom-sound">
    <div className="custom-sound-row">
      <span className="custom-sound-label">Your own sound</span>
      <div className="row custom-sound-controls">
        {own && <span className="muted custom-sound-name" title={own.name}>{own.name}</span>}
        <label className={`btn small custom-sound-pick ${busy ? "is-disabled" : ""}`}>
          {busy ? "Reading…" : own ? "Replace" : "Choose file"}
          <input type="file" aria-label={own ? "Replace your alarm sound" : "Choose your own alarm sound"} accept="audio/*,.mp3,.m4a,.wav,.ogg,.flac" disabled={busy} onChange={event => void choose(event)} />
        </label>
        {own && <button className="btn small" aria-label="Remove your alarm sound" disabled={busy} onClick={remove}>Remove</button>}
      </div>
    </div>
    <p className="help">{used && !own ? "The sound you picked is not on this device, so Signature plays. Choose the file again to use it here." :
      `Any audio file up to 10 MB. The first ${CUSTOM_ALERT_MAX_SECONDS} seconds play, and the file stays on this device.`}</p>
    <p className="help custom-sound-status" role="status">{message}</p>
    {error && <p className="custom-sound-error" role="alert">{error}</p>}
  </div>;
}
