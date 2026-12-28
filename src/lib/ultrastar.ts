/**
 * UltraStar song files (from USDB): every syllable with its start, length
 * and note. When a song has one, it drives the lyrics (syllable-timed) and
 * the melody (exact notes, for the pitch graph and scoring).
 *
 * The file is timed to whatever recording its author used, so it is lined up
 * with ours: first against LRCLIB's line timings, then, once the vocals are
 * separated, against the melody extracted from them (much more precise).
 */
import { api, type RefNote, type SongMeta } from "./api";
import type { Line, Word } from "./lrc";
import { onReferenceChange, pitchClassDistance, reference, setMelodyOverride } from "./melody";
import { useStore, type LyricsState, type UltraState } from "./store";

export interface UsSyllable {
  text: string;
  start: number;
  end: number;
  midi: number;
  kind: "normal" | "golden" | "free" | "rap";
}

export interface UsFile {
  lines: UsSyllable[][];
  /** Pitched notes (no freestyle / rap), sorted, in the file's seconds. */
  notes: RefNote[];
}

/** Parse an UltraStar .txt (format 0.x and 1.x, solo and duet). */
export function parseUltrastar(txt: string): UsFile {
  const head: Record<string, string> = {};
  const body: string[] = [];
  for (const raw of txt.split(/\r?\n/)) {
    const m = raw.match(/^#([A-Za-z0-9_-]+):(.*)$/);
    if (m && !body.length) head[m[1].toUpperCase()] = m[2].trim();
    else if (raw.trim()) body.push(raw.replace(/\r$/, ""));
  }
  const num = (s: string | undefined) => (s ? parseFloat(s.replace(",", ".")) : NaN);
  const bpm = num(head.BPM);
  if (!(bpm > 0)) return { lines: [], notes: [] };
  const gap = (num(head.GAP) || 0) / 1000;
  const relative = /^y/i.test(head.RELATIVE ?? "");
  const beat = 60 / (bpm * 4);
  const at = (b: number) => gap + b * beat;

  const lines: UsSyllable[][] = [];
  let cur: UsSyllable[] = [];
  let base = 0; // relative mode: beats are counted from the line start
  const flush = () => {
    if (cur.length) lines.push(cur);
    cur = [];
  };
  for (const l of body) {
    const c = l[0];
    if (c === "E") break;
    if (c === "P" || (c === " " && /^\s*P\s*\d/.test(l))) {
      flush(); // duet: next singer's part
      base = 0;
      continue;
    }
    if (c === "-") {
      flush();
      if (relative) {
        const [a, b] = l.slice(1).trim().split(/\s+/).map(Number);
        base += Number.isFinite(b) ? b : a || 0;
      }
      continue;
    }
    const m = l.match(/^([:*FRG])\s*(-?\d+)\s+(\d+)\s+(-?\d+)(?: (.*))?$/);
    if (!m) continue;
    const start = parseInt(m[2], 10) + base;
    const len = parseInt(m[3], 10);
    cur.push({
      text: m[5] ?? "",
      start: at(start),
      end: at(start + Math.max(len, 1)),
      midi: 60 + parseInt(m[4], 10),
      kind: m[1] === "*" ? "golden" : m[1] === "F" ? "free" : m[1] === "R" || m[1] === "G" ? "rap" : "normal",
    });
  }
  flush();
  lines.sort((a, b) => a[0].start - b[0].start);
  const notes = lines
    .flat()
    .filter((s) => s.kind === "normal" || s.kind === "golden")
    .map((s) => ({ start: s.start, end: s.end, midi: s.midi }))
    .sort((a, b) => a.start - b.start);
  return { lines, notes };
}

/** Lyric lines (the app's LRC shape), shifted by `offset` seconds. */
export function toLines(file: UsFile, offset: number): Line[] {
  const out: Line[] = [];
  for (const syls of file.lines) {
    // Group syllables into words: a space before or after a syllable ends a word.
    const words: Word[] = [];
    let pendingBreak = true;
    for (const s of syls) {
      const held = s.text.replace(/~/g, "");
      const startsWord = pendingBreak || /^\s/.test(s.text);
      pendingBreak = /\s$/.test(s.text);
      const text = held.trim();
      const w = words[words.length - 1];
      if (!text) {
        // "~": the previous syllable is held longer.
        if (w) w.end = s.end + offset;
        continue;
      }
      if (startsWord || !w) words.push({ text, start: s.start + offset, end: s.end + offset });
      else {
        w.text += text;
        w.end = s.end + offset;
      }
    }
    if (!words.length) continue;
    out.push({ start: words[0].start, end: words[words.length - 1].end, next: 0, text: words.map((w) => w.text).join(" "), words });
  }
  out.sort((a, b) => a.start - b.start);
  out.forEach((l, i) => (l.next = out[i + 1]?.start ?? l.end + 8));
  return out;
}

// ------------------------------------------------------------- alignment

const RANGE = 15; // seconds either way

/** Best shift of `file` onto the extracted melody, or null if unsure. */
export function alignToMelody(file: UsFile, ref: RefNote[]): number | null {
  if (ref.length < 20 || file.notes.length < 20) return null;
  // The extracted melody as pitch classes on a 10 ms grid.
  const RES = 0.01;
  const span = ref[ref.length - 1].end;
  const grid = new Int8Array(Math.ceil(span / RES) + 2).fill(-1);
  for (const n of ref) {
    const pc = ((Math.round(n.midi) % 12) + 12) % 12;
    for (let k = Math.floor(n.start / RES); k < Math.ceil(n.end / RES); k++) grid[k] = pc;
  }
  // The file's notes sampled every 50 ms.
  const pts: [number, number][] = [];
  for (const n of file.notes) for (let t = n.start; t < n.end; t += 0.05) pts.push([t, n.midi]);
  const evalAt = (d: number) => {
    let hit = 0;
    let voiced = 0;
    for (const [t, m] of pts) {
      const k = Math.round((t + d) / RES);
      if (k < 0 || k >= grid.length || grid[k] < 0) continue;
      voiced++;
      if (pitchClassDistance(m, grid[k]) <= 1) hit++;
    }
    return { hit, voiced };
  };
  const coarse: { d: number; hit: number; voiced: number }[] = [];
  for (let d = -RANGE; d <= RANGE; d += 0.05) coarse.push({ d, ...evalAt(d) });
  const maxVoiced = Math.max(...coarse.map((c) => c.voiced));
  if (maxVoiced < 200) return null; // under ~10 s of overlap: wait for more melody
  const ok = coarse.filter((c) => c.voiced >= maxVoiced * 0.5);
  const ratio = (c: { hit: number; voiced: number }) => c.hit / Math.max(1, c.voiced);
  ok.sort((a, b) => ratio(b) - ratio(a));
  const best = ok[0];
  const median = ratio(ok[Math.floor(ok.length / 2)]);
  // By chance about a quarter of the samples match; demand a clear winner.
  if (ratio(best) < 0.42 || ratio(best) - median < 0.15) return null;
  let refined = best;
  for (let d = best.d - 0.05; d <= best.d + 0.05; d += 0.01) {
    const c = { d, ...evalAt(d) };
    if (ratio(c) > ratio(refined)) refined = c;
  }
  return refined.d;
}

/** Best shift of `file` onto LRCLIB's line starts, or null if unsure. */
export function alignToLyrics(file: UsFile, lrc: Line[]): number | null {
  const starts = toLines(file, 0).map((l) => l.start);
  const ref = lrc.map((l) => l.start).sort((a, b) => a - b);
  if (starts.length < 6 || ref.length < 6) return null;
  const near = (t: number) => {
    let lo = 0;
    let hi = ref.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ref[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(Math.abs(ref[lo] - t), lo > 0 ? Math.abs(ref[lo - 1] - t) : Infinity);
  };
  const count = (d: number) => starts.filter((s) => near(s + d) < 0.3).length;
  const all: { d: number; n: number }[] = [];
  for (let d = -RANGE; d <= RANGE; d += 0.05) all.push({ d, n: count(d) });
  const sorted = [...all].sort((a, b) => b.n - a.n);
  const best = sorted[0];
  const median = sorted[Math.floor(sorted.length / 2)].n;
  if (best.n < starts.length * 0.4 || best.n < median * 1.6 + 2) return null;
  // Centre of the best plateau.
  const plateau = all.filter((a) => a.n === best.n && Math.abs(a.d - best.d) < 0.5);
  return plateau.reduce((s, a) => s + a.d, 0) / plateau.length;
}

// ------------------------------------------------------------ app wiring

const st = () => useStore.getState();

const ultra: { file: UsFile | null; lrc: LyricsState | null } = { file: null, lrc: null };

/** New song: forget the previous file. */
export function resetUltrastar() {
  ultra.file = null;
  ultra.lrc = null;
  setMelodyOverride(null);
}

const active = (u: UltraState | null | undefined): u is UltraState => !!u && u.enabled && !!ultra.file;

/** Notes in the played track's time (tempo, key and the user's nudge applied). */
function updateMelody() {
  const song = st().song;
  const u = song?.ultrastar;
  if (!song || !active(u)) {
    setMelodyOverride(null);
    return;
  }
  const tempo = song.info?.tempo ?? 1;
  const semis = song.info?.semitones ?? 0;
  const shift = u.offset + song.userOffset;
  setMelodyOverride(ultra.file!.notes.map((n) => ({ start: (n.start + shift) / tempo, end: (n.end + shift) / tempo, midi: n.midi + semis })));
}

/** Show the file's lyrics (or LRCLIB's when it is off) and use its notes. */
function apply() {
  const u = st().song?.ultrastar;
  if (active(u)) {
    st().patchSong({ lyrics: { status: "ready", lines: toLines(ultra.file!, u.offset), plain: null, instrumental: false } });
  } else if (ultra.lrc) {
    st().patchSong({ lyrics: ultra.lrc });
  }
  updateMelody();
}

/** Line the file up with this recording, with the best evidence available. */
function realign() {
  const song = st().song;
  const u = song?.ultrastar;
  if (!song || !u || !ultra.file) return;
  if (u.alignedBy === "melody" && reference.complete) return;
  const tempo = song.info?.tempo ?? 1;
  const semis = song.info?.semitones ?? 0;
  // The extracted melody is in the played track's time and key.
  const ref = reference.notes.map((n) => ({ start: n.start * tempo, end: n.end * tempo, midi: n.midi - semis }));
  let offset = alignToMelody(ultra.file, ref);
  let by: UltraState["alignedBy"] = "melody";
  if (offset === null && u.alignedBy !== "melody") {
    offset = ultra.lrc?.lines ? alignToLyrics(ultra.file, ultra.lrc.lines) : null;
    by = "lyrics";
  }
  if (offset === null) return;
  offset = Math.round(offset * 100) / 100;
  if (offset === u.offset && by === u.alignedBy) return;
  st().patchSong({ ultrastar: { ...u, offset, alignedBy: by } });
  apply();
}

/** LRCLIB's lyrics arrived: keep them as the fallback, and as a timing hint. */
export function rememberLrc(l: LyricsState) {
  ultra.lrc = l;
  if (active(st().song?.ultrastar)) {
    realign();
    apply();
  }
}

/** Look the song up on USDB (when an account is set up) and use its file. */
export async function loadUltrastar(meta: SongMeta, isCurrent: () => boolean, refresh = false) {
  const account = await api.usdbAccount().catch(() => null);
  if (!account) return;
  let song;
  try {
    song = await api.usdbFind(meta, refresh);
  } catch (e) {
    if (isCurrent()) st().toast(`UltraStar: ${String(e)}`, "error");
    return;
  }
  if (!isCurrent()) return;
  if (!song) {
    if (refresh) st().toast("No UltraStar file for this song on USDB.", "info");
    return;
  }
  const file = parseUltrastar(song.txt);
  if (!file.lines.length) return;
  ultra.file = file;
  const prev = st().song?.ultrastar;
  st().patchSong({
    ultrastar: { usdbId: song.id, artist: song.artist, title: song.title, offset: 0, alignedBy: "none", enabled: prev?.enabled ?? true },
  });
  realign();
  apply();
}

/** Switch between the UltraStar file and LRCLIB + extracted melody. */
export function setUltrastarEnabled(enabled: boolean) {
  const u = st().song?.ultrastar;
  if (!u) return;
  st().patchSong({ ultrastar: { ...u, enabled } });
  apply();
}

// The extracted melody grows while the AI separates: refine the alignment.
let lastRealign = 0;
onReferenceChange(() => {
  const now = performance.now();
  if (!reference.complete && now - lastRealign < 4000) return;
  lastRealign = now;
  realign();
});

// Key, tempo and the manual nudge move the notes too.
useStore.subscribe((s, prev) => {
  const a = s.song;
  const b = prev.song;
  if (!a || !a.ultrastar) return;
  if (a.userOffset !== b?.userOffset || a.info?.tempo !== b?.info?.tempo || a.info?.semitones !== b?.info?.semitones) updateMelody();
});
