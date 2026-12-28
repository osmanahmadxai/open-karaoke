/**
 * The original melody (from the separated vocal) and how well the singer
 * matches it. Kept outside React state: it is read every animation frame
 * by the pitch graph.
 */
import { api, onReferenceNotes, type PitchPoint, type RefNote } from "./api";

/** The melody in use: the UltraStar file's notes when there is one, else the extracted one. */
export const melody: { notes: RefNote[]; complete: boolean } = { notes: [], complete: false };

/** The melody extracted from the separated vocal (kept even when overridden). */
export const reference: { notes: RefNote[]; complete: boolean } = { notes: [], complete: false };
let override: RefNote[] | null = null;
const listeners = new Set<() => void>();

/** Use these notes (track seconds) instead of the extracted melody; null = back to it. */
export function setMelodyOverride(notes: RefNote[] | null) {
  override = notes;
  melody.notes = notes ?? reference.notes;
  melody.complete = notes ? true : reference.complete;
}

export function onReferenceChange(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function setReference(notes: RefNote[], complete: boolean) {
  reference.notes = notes;
  reference.complete = complete;
  if (!override) {
    melody.notes = notes;
    melody.complete = complete;
  }
  listeners.forEach((cb) => cb());
}

/**
 * The singer reacts to what they hear: the mic frame stamped at song time t
 * belongs to the music played ~this long before (output + input latency).
 */
export const SING_LAG = 0.06;
/** Within this many semitones of the melody (any octave) counts as a hit. */
export const HIT_TOLERANCE = 0.5;
const HOP = 0.004;

/**
 * Per singer (0 = main / blue mic, 1 = red mic in duets): seconds of melody
 * so far and of it sung on pitch; plus in-key accuracy for songs without a
 * melody (basic vocal remover).
 */
export const match = { total: [0, 0], hit: [0, 0], keySum: [0, 0], keyFrames: [0, 0], lastPos: 0 };

export function resetMatch() {
  match.total = [0, 0];
  match.hit = [0, 0];
  match.keySum = [0, 0];
  match.keyFrames = [0, 0];
  match.lastPos = 0;
}

export function matchPercent(ch = 0): number | null {
  return match.total[ch] >= 3 ? Math.round((match.hit[ch] / match.total[ch]) * 100) : null;
}

/**
 * A singer's score, 0..100: how much of the melody they sang on pitch, or
 * (without a melody) how in-key they were. null if they never really sang.
 */
export function playerScore(ch: number): number | null {
  if (melody.notes.length && match.total[ch] >= 3) return (match.hit[ch] / match.total[ch]) * 100;
  // At least ~2 s of singing to count.
  if (match.keyFrames[ch] >= 500) return (match.keySum[ch] / match.keyFrames[ch]) * 100;
  return null;
}

/** Distance in semitones ignoring octaves (singers often sing an octave apart). */
export function pitchClassDistance(a: number, b: number): number {
  const d = (((a - b) % 12) + 12) % 12;
  return Math.min(d, 12 - d);
}

/** The melody note sounding at song time `t`, if any. */
export function noteAt(t: number): RefNote | null {
  const n = melody.notes;
  let lo = 0;
  let hi = n.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (n[mid].start <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found >= 0 && t < n[found].end ? n[found] : null;
}

export function isHit(sung: number, note: RefNote) {
  return pitchClassDistance(sung, note.midi) <= HIT_TOLERANCE;
}

/** Score fresh pitch frames ([song s, sung, tuned, target, voiced, singer]) against the melody. */
export function scoreFrames(frames: PitchPoint[], playing: boolean, pos: number) {
  // Restarted from the top: fresh score (the engine resets its own too).
  if (pos < match.lastPos - 1 && pos < 1) resetMatch();
  match.lastPos = pos;
  if (!playing) return;
  for (const p of frames) {
    const ch = p[5] === 1 ? 1 : 0;
    if (p[4]) {
      match.keySum[ch] += Math.max(0, Math.min(1, 1 - Math.abs(p[1] - p[3]) / 0.5));
      match.keyFrames[ch] += 1;
    }
    if (!melody.notes.length) continue;
    const note = noteAt(p[0] - SING_LAG);
    if (!note) continue;
    match.total[ch] += HOP;
    if (p[4] && isHit(p[1], note)) match.hit[ch] += HOP;
  }
}

/** Keep `melody` in sync with the backend. Call once at startup. */
export function listenForMelody() {
  const un = onReferenceNotes((r) => setReference(r.notes, r.complete));
  void api
    .referenceNotes()
    .then((r) => setReference(r.notes, r.complete))
    .catch(() => {});
  return () => void un.then((f) => f());
}
