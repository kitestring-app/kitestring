import { useSyncExternalStore } from "react";
import { useStore } from "../../lib/store";
import { pixelSync, pixelSyncStatus } from "../../state/control";
import { Toggle } from "./SettingsDrawer";

const STATUS_TEXT: Record<PixelSyncStatus, string> = {
  off: "",
  waiting: "Waiting for the Pixel Companion app to open on this Mac.",
  connected: "Connected.",
};

/** Mac only, off by default. */
export function PixelSyncCard() {
  const { enabled } = useStore(pixelSync);
  const status = useSyncExternalStore(pixelSyncStatus.subscribe, pixelSyncStatus.get);
  return (
    <div className="card">
      <h3>Pixel Companion</h3>
      <Toggle title="Sync with Pixel Companion" help="Start, pause or reset the timer here or on your desk, and the other follows." checked={enabled} onChange={v => pixelSync.set({ enabled: v })} />
      <p className="help">The desk shows every countdown with its real length. An older Pixel Companion shows only focus blocks of 25 and 50 minutes and breaks of 5. Tasks and notes are not shared.</p>
      <p className="help" role="status">{enabled ? STATUS_TEXT[status] : ""}</p>
    </div>
  );
}
