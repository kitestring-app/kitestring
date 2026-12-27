import { connectFloatingSettings } from "./ui/floatingDesktop";
import { connectCustomAlert } from "./audio/customAlert";
import { connectGlobalHotkeys } from "./state/globalHotkeys";
import { connectControl, connectPixelSync } from "./state/control";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import "./ui/Phone.css";
import { calmFoundationReady, localPreferencesReady, settings } from "./state/settings";
import { applyFont } from "./ui/settings/ClockTab";
import { MiniTimer } from "./ui/MiniTimer";
import { TopIsland } from "./ui/TopIsland";
import { startTicker, timerActions, runTimerCommand, prepareTimerDeparture } from "./state/timer";
import { flushReadyStores } from "./lib/store";
import { keepStorage } from "./lib/keepStorage";
import { stats } from "./state/stats";
import { connectBlocks } from "./state/blockReport";
import { connectTaskSources } from "./state/taskSources";
import { startSync } from "./lib/sync";
import { startIdleNudge } from "./state/idleNudgeRunner";
import { publishFocusSignal } from "./state/focusSignal";

document.documentElement.dataset.desktop = String(!!window.desktop);

void settings.ready.then(() => applyFont(settings.get().clock.font));
const mini = window.desktop?.mini === true && new URLSearchParams(location.search).get("mini") === "1";
const topIsland = mini && new URLSearchParams(location.search).get("island") === "1";
if (mini) startTicker({ follower: true });
else {
  void connectFloatingSettings();
  void connectCustomAlert();
  void connectGlobalHotkeys();
  void connectControl();
  void connectPixelSync();
  void connectBlocks();
  void connectTaskSources();
  window.desktop?.onTimerRequest?.(runTimerCommand);
  window.desktop?.onTimerAction?.((action) => timerActions[action]());
  window.desktop?.onFlush?.(async () => { await prepareTimerDeparture(); await flushReadyStores(); });
  startIdleNudge();
  if (!window.desktop) void publishFocusSignal();
  if (!window.desktop) void stats.ready.then(() => keepStorage(stats.get().chunks.length > 0));
}
if (!mini) void Promise.all([localPreferencesReady, calmFoundationReady]).then(startSync); // hosted version only: syncs to your account through Cloudflare Access + D1

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {topIsland ? <TopIsland /> : mini ? <MiniTimer native /> : <App />}
  </StrictMode>,
);
