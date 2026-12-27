/**
 * Keeps the media keys after a pause. The system gives play/pause to an app only while the page holds a media player.
 * Ambient sounds are pure Web Audio, and a paused radio drops its stream, so on pause nothing was left to resume and
 * the next press went to Apple Music. A silent looping clip plays while our own sound plays and pauses with it, the
 * way a paused video keeps the keys. Embedded players hold their own, so they never need this.
 */
const RATE = 8000;
/** Chromium treats anything of five seconds or less as a passing sound effect, which never gets the media keys. */
const SECONDS = 10;

/** A mono 8-bit WAV of silence (128 is the midpoint of unsigned 8-bit audio). */
export function silentClip(): Uint8Array<ArrayBuffer> {
  const length = RATE * SECONDS;
  const bytes = new Uint8Array(44 + length).fill(128, 44);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i); };
  text(0, "RIFF"); view.setUint32(4, 36 + length, true); text(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
  text(36, "data"); view.setUint32(40, length, true);
  return bytes;
}

type Player = Pick<HTMLAudioElement, "play" | "pause" | "loop" | "src">;
interface KeyHolderDependencies { audio: () => Player; url: (clip: Uint8Array<ArrayBuffer>) => string; revoke: (url: string) => void }

export function createKeyHolder(deps: Partial<KeyHolderDependencies> = {}) {
  const { audio, url, revoke } = {
    audio: () => new Audio(),
    url: (clip: Uint8Array<ArrayBuffer>) => URL.createObjectURL(new Blob([clip], { type: "audio/wav" })),
    revoke: (value: string) => URL.revokeObjectURL(value),
    ...deps,
  };
  let player: Player | null = null, source = "";
  function release() {
    if (!player) return;
    player.pause();
    player.src = "";
    revoke(source);
    player = null;
  }
  return {
    /** `mine`: our own sound is loaded (not an embed). Nothing is held until it has actually played. */
    sync(mine: boolean, playing: boolean) {
      if (!mine) { release(); return; }
      if (!playing) { player?.pause(); return; }
      if (!player) {
        source = url(silentClip());
        player = audio();
        player.loop = true;
        player.src = source;
      }
      // Refused before the first click on the page. The sound itself is refused then too.
      void Promise.resolve(player.play()).catch(() => {});
    },
    release,
  };
}
