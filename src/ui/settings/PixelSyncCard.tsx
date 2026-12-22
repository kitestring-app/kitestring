import { useSyncExternalStore } from "react";
import { useStore } from "../../lib/store";
import { pixelSync, pixelSyncStatus } from "../../state/control";
import { Toggle } from "./SettingsDrawer";

const STATUS_TEXT: Record<PixelSyncStatus, string> = {
  off: "Off",
  waiting: "Pixel Companion is not open",
  connected: "Connected",
};

/** Mac app only. On by itself when Pixel Companion is on this Mac, until the user chooses. */
export function PixelSyncCard() {
  const { enabled } = useStore(pixelSync);
  const status = useSyncExternalStore(pixelSyncStatus.subscribe, pixelSyncStatus.get);
  return (
    <div className="card">
      <Toggle title="Sync with Kindle (Pixel Companion)" help="Start, pause or reset the timer here or on your desk, and the other follows." checked={enabled ?? status !== "off"} onChange={v => pixelSync.set({ enabled: v })} />
      <p className="help" role="status">{STATUS_TEXT[status]}</p>
    </div>
  );
}
