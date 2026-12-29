import type { Lyrics } from "./api";
import type { Ranked } from "./sources";

/**
 * What it took to prepare a song, kept on this computer so reopening it
 * skips the YouTube search, the download and (with the stem cache) the AI.
 */
export interface LibraryEntry {
  sourceId: string;
  sourcePath: string;
  /** Alternative recordings, for the Song tab. */
  originals: Ranked[];
  lyrics: Lyrics | null;
  savedAt: number;
}

const KEY = "openkaraoke.library.v1";
/** Same key as the store's history (read directly to avoid an import cycle). */
const HISTORY_KEY = "openkaraoke.history.v1";
const MAX_ENTRIES = 80;

function read(): Record<string, LibraryEntry> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, LibraryEntry>;
  } catch {
    return {};
  }
}

/** Songs in "Sung recently" (the store's saved list). */
function historyIds(): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]") as { id: string }[];
    return new Set(list.map((m) => m.id));
  } catch {
    return new Set();
  }
}

function write(all: Record<string, LibraryEntry>) {
  // Songs in "Sung recently" are always kept; other entries (songs opened
  // but since removed from the list) are trimmed to the most recent ones.
  const keep = historyIds();
  const sorted = Object.entries(all).sort((a, b) => b[1].savedAt - a[1].savedAt);
  const entries = [...sorted.filter(([id]) => keep.has(id)), ...sorted.filter(([id]) => !keep.has(id)).slice(0, MAX_ENTRIES)];
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* storage full or unavailable: the library is only an accelerator */
  }
}

export function libraryEntry(songId: string): LibraryEntry | null {
  return read()[songId] ?? null;
}

/** Merge `patch` into a song's entry; a source is required to create one. */
export function saveToLibrary(songId: string, patch: Partial<Omit<LibraryEntry, "savedAt">>) {
  const all = read();
  const prev: LibraryEntry | undefined = all[songId];
  if (!prev && !(patch.sourceId && patch.sourcePath)) return;
  const base: LibraryEntry = prev ?? { sourceId: "", sourcePath: "", originals: [], lyrics: null, savedAt: 0 };
  all[songId] = { ...base, ...patch, savedAt: Date.now() };
  write(all);
}

/** Forget a song; returns its entry so the removal can be undone. */
export function removeFromLibrary(songId: string): LibraryEntry | null {
  const all = read();
  const prev = all[songId] ?? null;
  if (prev) {
    delete all[songId];
    write(all);
  }
  return prev;
}

/** Put back an entry returned by `removeFromLibrary`. */
export function restoreToLibrary(songId: string, entry: LibraryEntry) {
  const all = read();
  all[songId] = entry;
  write(all);
}

/** Source ids for songs, for asking the backend which are ready to play. */
export function librarySources(songIds: string[]): Map<string, string> {
  const all = read();
  const map = new Map<string, string>();
  for (const id of songIds) if (all[id]?.sourceId) map.set(all[id].sourceId, id);
  return map;
}
