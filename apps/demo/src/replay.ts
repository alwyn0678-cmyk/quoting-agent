/**
 * The hero replay's state machine (pure, no timers): which of the run's beats are shown, and whether it is
 * playing. The final frame (every beat shown, not playing) is the static default: it is what the server
 * renders, what reduced motion shows, and where every replay ends. A number's value is never animated: a beat
 * only appears or does not.
 */

export interface ReplayState {
  /** Beats shown, 1..total; the last one shown is the current one. */
  beat: number;
  total: number;
  playing: boolean;
}

export type ReplayEvent =
  /** Once, on first view: from the first beat, unless the reader prefers reduced motion. */
  | { type: "autoplay"; reducedMotion: boolean }
  /** ▶ Replay: from the first beat. */
  | { type: "replay" }
  /** Space, or the play/pause button: pause, resume, or start over from the final frame. */
  | { type: "toggle" }
  | { type: "pause" }
  /** Arrow keys: one beat back or forward, paused. */
  | { type: "step"; by: 1 | -1 }
  /** A step dot. */
  | { type: "go"; beat: number }
  /** The timer: the next beat; the final one stops the replay. */
  | { type: "tick" }
  | { type: "finish" };

/** One beat's dwell. Four beats: the first shows at once, then three ticks, 2.85 s in all. */
export const BEAT_MS = 950;

export const replayDuration = (total: number) => (total - 1) * BEAT_MS;

/** Autoplay starts (once) only when the reader can see it: the page is visible and half the card is in view. */
export const AUTOPLAY_RATIO = 0.5;
export const autoplayReady = (v: { pageVisible: boolean; ratio: number }) => v.pageVisible && v.ratio >= AUTOPLAY_RATIO;

export const initialReplay = (total: number): ReplayState => ({ beat: total, total, playing: false });

const clamp = (n: number, total: number) => Math.min(total, Math.max(1, n));

export function replay(s: ReplayState, e: ReplayEvent): ReplayState {
  switch (e.type) {
    case "autoplay":
      return e.reducedMotion ? s : { ...s, beat: 1, playing: true };
    case "replay":
      return { ...s, beat: 1, playing: true };
    case "toggle":
      if (s.playing) return { ...s, playing: false };
      return s.beat >= s.total ? { ...s, beat: 1, playing: true } : { ...s, playing: true };
    case "pause":
      return { ...s, playing: false };
    case "step":
      return { ...s, beat: clamp(s.beat + e.by, s.total), playing: false };
    case "go":
      return { ...s, beat: clamp(e.beat, s.total), playing: false };
    case "tick": {
      if (!s.playing) return s;
      const beat = s.beat + 1;
      return beat >= s.total ? { ...s, beat: s.total, playing: false } : { ...s, beat };
    }
    case "finish":
      return { ...s, beat: s.total, playing: false };
  }
}
