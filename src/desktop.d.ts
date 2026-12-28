export {};

declare global {
  type DesktopMenuCommand = "settings" | "home" | "focus" | "ambient" | "tasks" | "sounds" | "notes" | "toggle" | "skip" | "reset" | "shortcuts" | "stopSound" | "stopAndPause" | "stop" | "endSession";
  type DesktopTimerAction = "toggle" | "pause" | "reset" | "skip" | "undo" | "stop" | "stopSound" | "stopAndPause";
  type DesktopAttentionCommand = { action: "answerAttention"; segId: string; choice: "continue" | "stop" | "dismiss" };
  type DesktopTimerCommand = DesktopTimerAction | "beginEndHold" | "cancelEndHold" | { action: "endHardSession"; reason: string } | DesktopAttentionCommand;
  type DesktopTimerOrigin = "accelerator" | "pointer";
  type DesktopTimerResult = import("./state/timer").TimerCommandResult | { ok: false; reason: "unavailable" | "invalid-command" };
  interface DesktopTimerState { segment: "focus" | "short" | "long"; running: boolean; hasProgress: boolean; ringing: boolean; sounding: boolean; hardLocked?: boolean; /** Undo is on offer for the block just reset or skipped. */ undoable?: boolean }
  interface FloatingPreferences { floatingTimer: boolean; floatingOnTop: boolean; menuBarTime: boolean; showMenuBar: boolean }
  type FloatingAudioCommand = { action: "volume"; value: number } | { action: "mute" | "toggle" | "next" | "prev" };
  interface FloatingAudioState { volume: number; muted: boolean; playing: boolean; available: boolean; /** Track, station or mix name; left out when nothing is loaded. */ label?: string;
    /** What is loaded: internet radio, the ambient mix, or a provider's player. */ kind?: "radio" | "mix" | "music";
    /** The song title when it differs from the label. */ title?: string;
    /** Artist and station, provider, or layer count. */ detail?: string;
    /** Cover art (HTTPS, from the station's own host). */ art?: string;
    /** Identity colour, 0-359. */ hue?: number;
    /** Line icon name for the source. */ glyph?: string;
    /** Present when Next changes station. */ next?: true;
    /** When this started sounding, ms since epoch. */ since?: number }
  interface DesktopAnnouncement {
    phase: "focus" | "break" | "cycle";
    minutes?: number;
  }
  interface DesktopAlarm {
    at: number;
    kind: "focus-done" | "break-over";
    alertSound: import("./state/settings").Settings["timer"]["alertSound"];
    volume: number;
    speak: boolean;
    notify?: boolean;
    attention?: boolean;
    announcement?: DesktopAnnouncement;
    genericSpeech?: boolean;
    /** Custom notification body and spoken reminder for this boundary (one line, max 140 characters). */
    text?: string;
    /** Notification title and default body, matching the web page notification for this mode. */
    title?: string;
    body?: string;
    /** Generic spoken reminder (custom text or default, then "Next up: task"), used when no timed announcement applies. */
    spoken?: string;
  }
  /** The timer as the control socket reports it. Times worked out per answer are added in desktop/control.cjs. */
  interface DesktopControlSession {
    segId: string;
    kind: "focus" | "break";
    segment: "focus" | "short" | "long";
    state: "running" | "paused" | "idle";
    /** Planned length; null for an open-ended stopwatch. */
    totalMs: number | null;
    endsAt: number | null;
    startedAt: number | null;
    /** Time from earlier runs of this block. */
    bankedMs: number;
    /** segIds of the last 16 blocks that ran out, newest first. None that was reset, stopped or skipped. */
    finished: string[];
    hardLocked: boolean;
    mode: string;
    task: { id: string; title: string } | null;
  }
  interface DesktopLengths { focus: number; break: number; longBreak: number; rounds: number }
  type DesktopTimerSettings = Pick<import("./state/settings").Settings["timer"],
    "autoRun" | "countdownRepeat" | "hardMode" | "display" | "ticking" | "tickStyle" | "tickVolume" | "alertVolume">;
  type DesktopControlCommand =
    | { command: "open" | "quit" | "lengths" | "list-tasks" | "stats-today" }
    | ({ command: "set-lengths" } & Partial<DesktopLengths>)
    | { command: "settings"; name?: string; value?: string | boolean | number }
    | { command: "pick-task"; task: string }
    | { command: "start"; kind?: "focus" | "break"; minutes?: number; replace?: boolean; endsAt?: number }
    | { command: "resume"; endsAt?: number }
    | { command: "pause" | "stop" | "skip" | "reset" }
    | { command: "add-task"; title: string }
    | { command: "complete-task"; task?: string }
    | { command: "set-action"; action: string }
    | { command: "kindle"; on?: boolean };
  /** Opt-in connections to other apps, kept by the Mac app outside every page store. */
  interface DesktopConnections {
    links: boolean;
    webhook: boolean; webhookAll: boolean; webhookNames: boolean;
    /** Names of the shortcuts to run when focus starts and stops; empty for none. */
    focus: boolean; focusOn: string; focusOff: string;
    calendar: boolean; calendarName: string; calendarNames: boolean;
    slack: boolean; slackStatus: boolean; slackDnd: boolean; slackText: string;
    reminders: boolean; /** Tick an imported task off where it came from once it is done here. */ todoistDone: boolean; remindersDone: boolean;
  }
  interface ConnectionResult { ok: boolean; at: number; message: string }
  /** What the main process may show. Addresses and tokens never come back to the page. */
  interface DesktopConnectionStatus { webhookHost: string | null; slackTeam: string | null; todoist: boolean; slack: ConnectionResult | null; webhook: ConnectionResult | null; focus: ConnectionResult | null; calendar: ConnectionResult | null }
  type DesktopConnectionAction = "webhook-url" | "webhook-test" | "shortcuts" | "calendars" | "slack-token" | "clear"
    | "todoist-token" | "todoist-tasks" | "todoist-done" | "reminders-lists" | "reminders-tasks" | "reminders-done";
  /** How the timer stands, for the opt-in connections (desktop/blocks.cjs). */
  interface DesktopBlockReport {
    segId: string; segment: "focus" | "short" | "long"; state: "running" | "paused" | "idle";
    totalMs: number | null; endsAt: number | null; bankedMs: number;
    task: string | null; action: string | null;
    /** The block recorded most recently, from the saved history. */
    last: { segId: string; segment: "focus" | "short" | "long"; completed: boolean; ms: number; stretches: { start: number; end: number }[]; tasks: string[] } | null;
  }
  /** A request from the loopback timer API (desktop/timer-http.cjs). */
  interface DesktopCliRequest { cli: string; expires: number }
  type DesktopCliResult = Awaited<ReturnType<typeof import("./state/timer").runCliTimer>>;
  type DesktopControlResult = { session: DesktopControlSession } & DesktopControlOutcome;
  type DesktopControlOutcome = {
    ok: true;
    taskId?: string;
    kindle?: { on: boolean; status: PixelSyncStatus };
    lengths?: DesktopLengths;
    settings?: Partial<DesktopTimerSettings>;
    tasks?: { id: string; title: string; current: boolean }[];
    stats?: { minutes: number; blocks: number };
  } | { ok: false; reason: string; message: string };
  type PixelSyncStatus = "off" | "waiting" | "limited" | "connected";
  interface CloudReply { status: number; retryAfter?: string | null; date?: string | null; data: { ok: boolean; email?: string; error?: string; entries?: { key: string; value: unknown; updatedAt: number }[]; refused?: string[] } }
  interface Window {
    desktop?: {
      platform?: string;
      getFullScreen?: () => Promise<boolean | null>;
      onFullScreenChange?: (callback: (fullscreen: boolean) => void) => () => void;
      cloud?: {
        signIn(email: string, password: string): Promise<CloudReply>;
        signOut(): Promise<CloudReply>;
        status(): Promise<CloudReply>;
        request(method: string, path: string, body?: unknown): Promise<CloudReply>;
        openReset(): Promise<boolean>;
      };
      getSecureDns?: () => Promise<string | null>;
      setSecureDns?: (url: string) => Promise<boolean>;
      onMenuCommand?: (callback: (command: DesktopMenuCommand) => void) => () => void;
      parkingStatus?: () => Promise<{ registered: boolean } | null>;
      getConnections?: () => Promise<DesktopConnections | null>;
      /** Null when the change was refused or could not be saved. */
      setConnections?: (patch: Partial<DesktopConnections>) => Promise<DesktopConnections | null>;
      connectionStatus?: () => Promise<DesktopConnectionStatus | null>;
      onConnectionStatus?: (callback: (status: DesktopConnectionStatus) => void) => () => void;
      connectionAction?: (name: DesktopConnectionAction, value?: string) => Promise<{ ok: boolean; message?: string; items?: string[]; tasks?: { id: string; title: string }[]; state?: "sent" | "off" } | null>;
      publishBlock?: (report: DesktopBlockReport) => void;
      /** Replaces every opt-in global shortcut; null when the bridge refused the value. */
      setGlobalHotkeys?: (value: import("./state/globalHotkeys").GlobalHotkeys & { recording?: boolean }) => Promise<import("./state/globalHotkeys").GlobalHotkeyStatus | null>;
      consumeSuspensionAt?: () => { at: number; suspended: boolean } | null;
      consumeSuspension?: () => boolean;
      onLifecycle?: (callback: (event: "resume" | "activate" | "suspend") => void) => () => void;
      onParked?: (callback: (text: string) => void) => () => void;
      mini?: boolean;
      setFloatingPreferences?: (value: FloatingPreferences) => Promise<boolean>;
      onFloatingPreferences?: (callback: (value: FloatingPreferences) => void) => () => void;
      audioControl?: (value: FloatingAudioCommand) => void;
      requestAudioState?: () => void;
      onAudioState?: (callback: (value: FloatingAudioState) => void) => () => void;
      publishAudioState?: (value: FloatingAudioState) => void;
      /** Mac only: a few 0-100 band levels for the top pill and floating timer, about ten times a second while audio plays. */
      publishAudioLevels?: (value: number[]) => void;
      onAudioLevels?: (callback: (value: number[]) => void) => () => void;
      onAudioAction?: (callback: (value: FloatingAudioCommand) => void) => () => void;
      onAudioRequest?: (callback: () => void) => () => void;
      publishTimerState?: (state: DesktopTimerState) => void;
      requestTimerState?: () => void;
      onTimerState?: (callback: (state: DesktopTimerState) => void) => () => void;
      setStatus?: (text: string) => void;
      attention?: (kind: "focus-done" | "break-over", segId?: string) => void;
      release?: () => void;
      toggleFullScreen?: () => Promise<boolean | null>;
      onFullScreenTransition?: (callback: (phase: "start" | "end") => void) => () => void;
      floatTimer?: (open: boolean) => Promise<boolean>;
      onFloatTimer?: (callback: (open: boolean) => void) => () => void;
      windowEvent?: (action: "minimise" | "floating" | "restore" | "full") => void;
      showMain?: () => void;
      /** Top-of-screen island only: asks the main process to fit the window to the pill. `rest` is the size it has with nothing opened by hover. */
      resizeIsland?: (width: number, height: number, rest?: { width: number; height: number }) => void;
      /** Top-of-screen island only: which way the parked pill opens, so its player stays on screen. */
      onIslandSide?: (callback: (side: { up: boolean; align: "left" | "center" | "right" }) => void) => () => void;
      /** Top-of-screen island only: reports a drag of the pill in screen points, so the main process moves the window. */
      dragIsland?: (phase: "start" | "move" | "end", x: number, y: number) => void;
      /** Mac app: turns the top-of-screen island on or off (device setting). */
      setTopIsland?: (enabled: boolean) => void;
      timerControl?: (action: DesktopTimerCommand | "endSession") => Promise<DesktopTimerResult>;
      onTimerRequest?: (callback: (action: DesktopTimerCommand, origin?: DesktopTimerOrigin) => Promise<DesktopTimerResult>) => () => void;
      publishControlSession?: (session: DesktopControlSession) => void;
      onControlRequest?: (callback: (command: DesktopControlCommand | DesktopCliRequest) => Promise<DesktopControlResult | DesktopCliResult>) => () => void;
      /** Turns the Quillperch sync on or off in the main process. null: on if Quillperch is on this Mac. */
      setPixelSync?: (on: boolean | null) => Promise<PixelSyncStatus | null>;
      onPixelSyncStatus?: (callback: (status: PixelSyncStatus) => void) => () => void;
      armAlarm?: (alarm: DesktopAlarm) => Promise<boolean>;
      /** Keeps a copy of the person's own alarm sound (a short WAV) for native alarms; null removes it. */
      setCustomAlert?: (wav: Uint8Array | null) => Promise<boolean>;
      disarmAlarm?: () => void;
      /** phase "warning" is the soft heads-up before a focus block ends; no minutes means Hidden time's generic line. */
      speak?: (input: { kind: DesktopAlarm["kind"]; announcement?: DesktopAnnouncement | { phase: "warning"; minutes?: number } }) => Promise<boolean>;
      cancelSpeech?: () => void;
      notificationStatus?: () => Promise<{ supported: boolean; failed: boolean }>;
      testReminder?: (text?: string, notice?: { title: string; body: string }) => Promise<{ supported: boolean; failed: boolean; displays: number } | null>;
      /** Idle reminder to start a block: a silent native notification that opens the app when clicked. */
      nudge?: (text: string) => Promise<boolean>;
      preventSleep?: (on: boolean) => void;
      onTimerAction?: (callback: (action: DesktopTimerAction) => void) => () => void;
      onFlush?: (callback: () => Promise<void>) => () => void;
    };
  }
}
