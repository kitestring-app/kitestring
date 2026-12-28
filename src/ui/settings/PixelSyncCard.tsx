import { useSyncExternalStore } from "react";
import { useStore } from "../../lib/store";
import { pixelSync, pixelSyncStatus } from "../../state/control";
import { Toggle } from "./SettingsDrawer";

const STATUS_TEXT: Record<PixelSyncStatus, string> = {
  off: "Off",
  waiting: "Quillperch is not open",
  limited: "KiteString is switched off in Quillperch, so blocks may not sync. Turn it on in Quillperch’s Connections.",
  connected: "Connected",
};

/** Mac app only. Off until the user turns it on. */
export function PixelSyncCard() {
  const { enabled } = useStore(pixelSync);
  const status = useSyncExternalStore(pixelSyncStatus.subscribe, pixelSyncStatus.get);
  return (
    <div className="card">
      <Toggle title="Sync with Kindle (Quillperch)" help="Needs Quillperch, a separate Mac app that turns a Kindle into a desk display. Start, pause or reset the timer in either app, and the other follows." checked={enabled ?? status !== "off"} onChange={v => pixelSync.set({ enabled: v })} />
      <p className="help" role="status">{STATUS_TEXT[status]}</p>
    </div>
  );
}
