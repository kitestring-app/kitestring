import { connectFloatingSettings } from "./ui/floatingDesktop";
import { connectGlobalHotkeys } from "./state/globalHotkeys";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import "./ui/Phone.css";
import { calmFoundationReady, localPreferencesReady, settings } from "./state/settings";
import { applyFont } from "./ui/settings/ClockTab";
import { MiniTimer } from "./ui/MiniTimer";
import { TopIsland } from "./ui/TopIsland";
import { startTicker, timerActions, runTimerCommand, runCliTimer, prepareTimerDeparture } from "./state/timer";
import { flushReadyStores } from "./lib/store";
import { startSync } from "./lib/sync";
import { startIdleNudge } from "./state/idleNudgeRunner";

document.documentElement.dataset.desktop = String(!!window.desktop);

void settings.ready.then(() => applyFont(settings.get().clock.font));
const mini = window.desktop?.mini === true && new URLSearchParams(location.search).get("mini") === "1";
const topIsland = mini && new URLSearchParams(location.search).get("island") === "1";
if (mini) startTicker({ follower: true });
else {
  void connectFloatingSettings();
  void connectGlobalHotkeys();
  window.desktop?.onTimerRequest?.((action, origin) => typeof action === "object" && "cli" in action
    ? runCliTimer(action.cli, action.expires) : runTimerCommand(action, origin));
  window.desktop?.onTimerAction?.((action) => timerActions[action]());
  window.desktop?.onFlush?.(async () => { await prepareTimerDeparture(); await flushReadyStores(); });
  startIdleNudge();
}
if (!mini) void Promise.all([localPreferencesReady, calmFoundationReady]).then(startSync); // hosted version only: syncs to your account through Cloudflare Access + D1

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {topIsland ? <TopIsland /> : mini ? <MiniTimer native /> : <App />}
  </StrictMode>,
);
