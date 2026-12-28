import { create } from "zustand";
import { api, type AudioStatus, type MicRef, type Score, type SeparateProgress, type SongInfo, type SongMeta, type Tick, type ToolStatus } from "./api";
import type { Line } from "./lrc";
import { removeFromLibrary, restoreToLibrary } from "./library";
import { resetMatch, scoreFrames } from "./melody";
import { DEFAULT_PARAMS, type Params } from "./presets";
import type { Ranked } from "./sources";

export type View = "boot" | "setup" | "search" | "stage" | "lab" | "teams";
export type Phase = "searching" | "downloading" | "separating" | "ready" | "error";
export type Tab = "tune" | "voice" | "mix" | "song";

export interface LyricsState {
  status: "loading" | "ready" | "missing";
  lines: Line[] | null;
  plain: string | null;
  instrumental: boolean;
}

export interface SongState {
  meta: SongMeta;
  phase: Phase;
  message: string;
  progress: number;
  info: SongInfo | null;
  lyrics: LyricsState;
  /** Candidate recordings of the original song, best first. */
  originals: Ranked[];
  sourceId: string | null;
  sourcePath: string | null;
  /** Live AI separation progress; null when not separating. */
  separation: SeparateProgress | null;
  /** Manual lyric nudge, seconds (positive = lyrics later). */
  userOffset: number;
  /** Autotune key follows the detected song key. */
  keyAuto: boolean;
  busy: string | null;
  /** UltraStar file from USDB driving the lyrics and notes; null = none. */
  ultrastar: UltraState | null;
}

export interface UltraState {
  usdbId: number;
  artist: string;
  title: string;
  /** Seconds added to the file's timing to line it up with this recording. */
  offset: number;
  /** How `offset` was found. */
  alignedBy: "melody" | "lyrics" | "none";
  /** false = the user prefers the LRCLIB lyrics and extracted melody. */
  enabled: boolean;
}

export interface Toast {
  id: number;
  text: string;
  kind: "info" | "error" | "success";
  action?: { label: string; run: () => void };
}

export interface AudioPrefs {
  input: string | null;
  output: string | null;
  buffer: number | null;
  /** Team battle mics; null = automatic (the solo mic's channels, e.g. SingStar blue / red). */
  teamMics?: { blue: MicRef | null; red: MicRef | null };
}

const PERSIST_KEY = "openkaraoke.params.v1";
const PREFS_KEY = "openkaraoke.audio.v1";
const HISTORY_KEY = "openkaraoke.history.v1";
// Per-song values that should not survive a restart.
const TRANSIENT = new Set(["tune_key", "tune_scale", "drone", "duet"]);
const MY_PRESETS_KEY = "openkaraoke.mypresets.v1";

export interface MyPreset {
  name: string;
  values: Params;
}

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
  } catch {
    return fallback;
  }
}

function loadList<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T[]) : [];
  } catch {
    return [];
  }
}

interface Store {
  view: View;
  tools: ToolStatus | null;
  audio: AudioStatus | null;
  audioPrefs: AudioPrefs;
  params: Params;
  song: SongState | null;
  history: SongMeta[];
  pos: number;
  duration: number;
  playing: boolean;
  ended: boolean;
  recording: boolean;
  buffering: boolean;
  ready: number;
  mic: number;
  /** Mic channel being sung into (0 = left / SingStar blue). */
  micChannel: number;
  out: number;
  score: Score;
  toasts: Toast[];
  tab: Tab;
  sidebar: boolean;
  settingsOpen: boolean;
  lastRecording: string | null;
  /** Voice Lab transport, mirrored from ticks. */
  lab: { state: number; pos: number; len: number };
  myPresets: MyPreset[];
  /** Song being separated in the background (main page), if any. */
  preparing: { songId: string; fraction: number } | null;
  /** A song being checked for lyrics before it can be opened. */
  checkingSong: string | null;
  /** Bumped whenever a song's stems land in the cache. */
  stemsVersion: number;

  savePreset: (name: string, values: Params) => void;
  deletePreset: (name: string) => void;
  setView: (v: View) => void;
  setParam: (name: string, value: number) => void;
  setParams: (p: Params) => void;
  patchSong: (p: Partial<SongState>) => void;
  toast: (text: string, kind?: Toast["kind"], action?: Toast["action"]) => void;
  dismiss: (id: number) => void;
  pushHistory: (m: SongMeta) => void;
  /** Remove a song from "Sung recently" (and its saved setup), with undo. */
  removeHistory: (id: string) => void;
  set: (p: Partial<Store>) => void;
}

let pending: Params = {};
let flushQueued = false;

function queueParams(p: Params) {
  Object.assign(pending, p);
  if (flushQueued) return;
  flushQueued = true;
  requestAnimationFrame(() => {
    const batch = Object.entries(pending) as [string, number][];
    pending = {};
    flushQueued = false;
    api.setParams(batch).catch(() => {});
  });
}

function persist(params: Params) {
  const keep: Params = {};
  for (const [k, v] of Object.entries(params)) if (!TRANSIENT.has(k)) keep[k] = v;
  try {
    localStorage.setItem(PERSIST_KEY, JSON.stringify(keep));
  } catch {
    /* storage unavailable */
  }
}

function saveHistory(history: SongMeta[]) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
  } catch {
    /* storage unavailable */
  }
}

let toastId = 0;

export const useStore = create<Store>((set, get) => ({
  view: "boot",
  tools: null,
  audio: null,
  audioPrefs: load<AudioPrefs>(PREFS_KEY, { input: null, output: null, buffer: 256 }),
  params: load<Params>(PERSIST_KEY, DEFAULT_PARAMS),
  song: null,
  history: loadList<SongMeta>(HISTORY_KEY),
  pos: 0,
  duration: 0,
  playing: false,
  ended: false,
  recording: false,
  buffering: false,
  ready: 0,
  mic: 0,
  micChannel: 0,
  out: 0,
  score: { accuracy: 0, sung: 0, points: 0, streak: 0 },
  toasts: [],
  tab: "tune",
  // The Tune / Voice / Mix / Song panel starts collapsed; the panel button opens it.
  sidebar: false,
  settingsOpen: false,
  lastRecording: null,
  lab: { state: 0, pos: 0, len: 0 },
  myPresets: loadList<MyPreset>(MY_PRESETS_KEY),
  preparing: null,
  checkingSong: null,
  stemsVersion: 0,

  savePreset: (name, values) => {
    const myPresets = [...get().myPresets.filter((p) => p.name !== name), { name, values }];
    set({ myPresets });
    try {
      localStorage.setItem(MY_PRESETS_KEY, JSON.stringify(myPresets));
    } catch {
      /* storage unavailable */
    }
  },
  deletePreset: (name) => {
    const myPresets = get().myPresets.filter((p) => p.name !== name);
    set({ myPresets });
    try {
      localStorage.setItem(MY_PRESETS_KEY, JSON.stringify(myPresets));
    } catch {
      /* storage unavailable */
    }
  },
  setView: (view) => set({ view }),
  setParam: (name, value) => get().setParams({ [name]: value }),
  setParams: (p) => {
    const params = { ...get().params, ...p };
    set({ params });
    queueParams(p);
    persist(params);
  },
  patchSong: (p) => {
    const s = get().song;
    if (s) set({ song: { ...s, ...p } });
  },
  toast: (text, kind = "info", action) => {
    const id = ++toastId;
    set({ toasts: [...get().toasts, { id, text, kind, action }].slice(-4) });
    setTimeout(() => get().dismiss(id), kind === "error" ? 8000 : action ? 9000 : 4500);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
  pushHistory: (m) => {
    // No limit: every song sung stays until removed with its bin button.
    const history = [m, ...get().history.filter((h) => h.id !== m.id)];
    set({ history });
    saveHistory(history);
  },
  removeHistory: (id) => {
    const before = get().history;
    const index = before.findIndex((h) => h.id === id);
    if (index < 0) return;
    const song = before[index];
    const history = before.filter((h) => h.id !== id);
    set({ history });
    saveHistory(history);
    const entry = removeFromLibrary(id);
    get().toast(`Removed “${song.title}”`, "info", {
      label: "Undo",
      run: () => {
        const now = get().history.filter((h) => h.id !== id);
        now.splice(Math.min(index, now.length), 0, song);
        set({ history: now });
        saveHistory(now);
        if (entry) restoreToLibrary(id, entry);
      },
    });
  },
  set: (p) => {
    set(p);
    if (p.audioPrefs) {
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(p.audioPrefs));
      } catch {
        /* storage unavailable */
      }
    }
  },
}));

/** Push every parameter to the engine (startup, after reconnecting). */
export function syncAllParams() {
  queueParams(useStore.getState().params);
}

// ---------------------------------------------------------------- clock --
// Ticks arrive ~30×/s; animation interpolates between them.

const clock = { pos: 0, at: 0, playing: false };

export function songTime(): number {
  if (!clock.playing) return clock.pos;
  // The engine plays the rendered (tempo-adjusted) track in real time.
  return clock.pos + Math.min(0.12, (performance.now() - clock.at) / 1000);
}

// ---------------------------------------------------------------- pitch --

/** [wall-clock s (performance.now), sung, tuned, target, voiced, song s, singer] */
export type TrailPoint = [number, number, number, number, number, number, number];

/** Pitch history, newest last. */
export const pitchTrail: TrailPoint[] = [];
const PITCH_HOP = 0.004;

export function resetPitchTrail() {
  pitchTrail.length = 0;
  resetMatch();
}

export function handleTick(t: Tick) {
  clock.pos = t.pos;
  clock.at = performance.now();
  clock.playing = t.playing;
  if (t.pitch.length) {
    // Re-stamp on a wall clock (one analysis hop ≈ 4 ms apart) so the graph
    // keeps scrolling while the song is paused.
    const wall = performance.now() / 1000;
    // Each singer's frames are one hop apart; in duets the two are interleaved.
    const count = [0, 0];
    for (const p of t.pitch) count[p[5] === 1 ? 1 : 0]++;
    const seen = [0, 0];
    for (const p of t.pitch) {
      const ch = p[5] === 1 ? 1 : 0;
      pitchTrail.push([wall - (count[ch] - 1 - seen[ch]++) * PITCH_HOP, p[1], p[2], p[3], p[4], p[0], ch]);
    }
    // Room for two singers' worth of history.
    if (pitchTrail.length > 6000) pitchTrail.splice(0, pitchTrail.length - 6000);
  }
  scoreFrames(t.pitch, t.playing, t.pos);
  const s = useStore.getState();
  const patch: Partial<Store> = {};
  // Until the new song is playable, the engine's playback state can still be
  // the previous song's (a tick in flight): don't let it show its end screen.
  const loading = !!s.song && s.song.phase !== "ready";
  if (loading) {
    if (s.ended) patch.ended = false;
    if (s.playing) patch.playing = false;
    if (s.pos !== 0) patch.pos = 0;
  } else {
    if (Math.abs(s.pos - t.pos) > 0.05) patch.pos = t.pos;
    if (s.playing !== t.playing) patch.playing = t.playing;
    if (s.ended !== t.ended) patch.ended = t.ended;
  }
  if (s.duration !== t.duration) patch.duration = t.duration;
  if (s.recording !== t.recording) patch.recording = t.recording;
  if (s.buffering !== t.buffering) patch.buffering = t.buffering;
  if (Math.abs(s.ready - t.ready) > 0.5) patch.ready = t.ready;
  if (Math.abs(s.mic - t.mic) > 0.01) patch.mic = t.mic;
  if (s.micChannel !== t.micChannel) patch.micChannel = t.micChannel;
  if (Math.abs(s.out - t.out) > 0.01) patch.out = t.out;
  if (s.score.points !== t.score.points || s.score.streak !== t.score.streak) patch.score = t.score;
  const [ls, lp, ll] = t.lab;
  if (s.lab.state !== ls || Math.abs(s.lab.pos - lp) > 0.05 || s.lab.len !== ll) patch.lab = { state: ls, pos: lp, len: ll };
  if (Object.keys(patch).length) useStore.setState(patch);
  // Windows flags an occasional capture discontinuity even on healthy USB
  // mics; the jitter buffer rides through it, so it isn't worth an alarm.
  if (t.error && !t.error.includes("underrun or overrun")) s.toast(t.error, "error");
}
