/**
 * Background preparation: while the user is on the main page, songs in
 * "Sung recently" that aren't separated yet are downloaded and separated one
 * at a time into the stem cache, so they start instantly and nothing heavy
 * runs while singing. All work pauses on the stage and in the Voice Lab.
 */
import { api, errorText, onStemsError, onStemsProgress, onStemsReady, type SongMeta } from "./api";
import { libraryEntry, saveToLibrary } from "./library";
import { rankOriginals, type Ranked } from "./sources";
import { useStore } from "./store";

const st = () => useStore.getState();

/** Songs that failed this session; not retried until restart. */
const failed = new Set<string>();
/** Source id of the background job we started and are waiting on. */
let inFlight: string | null = null;
let pumping = false;
let disabled = false;
/** Downloads in progress, so opening the same song joins instead of racing. */
const downloads = new Map<string, Promise<string>>();

/** Screens where nobody is singing, so heavy work may run. */
const idleView = (v: string) => v === "search" || v === "teams";
const onMainPage = () => idleView(st().view);

/** Find and rank recordings of the original song on YouTube. */
export async function searchOriginals(meta: SongMeta): Promise<Ranked[] | null> {
  const settle = <T,>(p: Promise<T>) => p.catch(() => null);
  const q = `${meta.artist} ${meta.title.replace(/\s*[([].*?[)\]]/g, "")}`;
  const [official, plain] = await Promise.all([settle(api.ytSearch(`${q} official audio`, 8)), settle(api.ytSearch(`${q} audio`, 6))]);
  if (!official && !plain) return null;
  return rankOriginals([...(official ?? []), ...(plain ?? [])], meta);
}

/** Download a recording, sharing any download of it already under way. */
export function download(videoId: string): Promise<string> {
  let p = downloads.get(videoId);
  if (!p) {
    p = api.ytDownload(videoId).finally(() => downloads.delete(videoId));
    downloads.set(videoId, p);
  }
  return p;
}

function songForSource(sourceId: string): SongMeta | undefined {
  return st().history.find((m) => libraryEntry(m.id)?.sourceId === sourceId);
}

async function nextCandidate(): Promise<SongMeta | null> {
  const history = st().history.filter((m) => !failed.has(m.id));
  const sources = history.map((m) => libraryEntry(m.id)?.sourceId).filter((s): s is string => !!s);
  const cached = new Set(sources.length ? await api.stemsCached(sources).catch(() => sources) : []);
  return history.find((m) => {
    const src = libraryEntry(m.id)?.sourceId;
    return !(src && cached.has(src));
  }) ?? null;
}

/** "started": wait for its event. "next": try another. "stop": not now. */
async function prepareOne(meta: SongMeta): Promise<"started" | "next" | "stop"> {
  const entry = libraryEntry(meta.id);
  let originals = entry?.originals ?? [];
  let sourceId = entry?.sourceId || originals[0]?.video.id;
  if (!sourceId) {
    const found = await searchOriginals(meta);
    if (!found) return "stop"; // offline: try again later
    originals = found.slice(0, 6);
    sourceId = originals[0]?.video.id;
    if (!sourceId) {
      failed.add(meta.id);
      return "next";
    }
  }
  if (!onMainPage()) return "stop";

  st().set({ preparing: { songId: meta.id, fraction: 0 } });
  let path: string;
  try {
    path = await download(sourceId);
  } catch {
    failed.add(meta.id);
    st().set({ preparing: null });
    return "next";
  }
  saveToLibrary(meta.id, { sourceId, sourcePath: path, originals });
  if (!onMainPage()) {
    st().set({ preparing: null });
    return "stop";
  }

  try {
    const started = await api.stemsPrepare(path, sourceId);
    if (!started) {
      st().set({ preparing: null, stemsVersion: st().stemsVersion + 1 });
      return "next";
    }
    inFlight = sourceId;
    return "started";
  } catch (e) {
    const msg = errorText(e);
    if (msg === "busy") {
      // Another separation is running (e.g. a song the user just left);
      // its "stems://ready" brings us back here.
      if (st().preparing?.songId === meta.id) st().set({ preparing: null });
      return "stop";
    }
    st().set({ preparing: null });
    if (msg.includes("isn't available")) disabled = true;
    failed.add(meta.id);
    return "next";
  }
}

/** Prepare the next song if the main page is showing and nothing is running. */
export async function pump() {
  if (pumping || inFlight || disabled || !onMainPage()) return;
  pumping = true;
  try {
    while (onMainPage() && !disabled) {
      const next = await nextCandidate();
      if (!next) break;
      const r = await prepareOne(next);
      if (r !== "next") break;
    }
  } finally {
    pumping = false;
  }
}

function finished(sourceId: string) {
  if (inFlight === sourceId) inFlight = null;
  const p = st().preparing;
  if (p && libraryEntry(p.songId)?.sourceId === sourceId) st().set({ preparing: null });
}

/** Wire up background preparation. Call once at startup; returns cleanup. */
export function startPreparing() {
  const progress = onStemsProgress(({ id, fraction }) => {
    const song = songForSource(id);
    if (song) st().set({ preparing: { songId: song.id, fraction } });
  });
  const ready = onStemsReady(({ id }) => {
    finished(id);
    st().set({ stemsVersion: st().stemsVersion + 1 });
    void pump();
  });
  const error = onStemsError(({ id }) => {
    const song = songForSource(id);
    if (song) failed.add(song.id);
    finished(id);
    void pump();
  });
  const unsubscribe = useStore.subscribe((s, prev) => {
    if (s.view !== prev.view) {
      // Heavy work waits while singing so it can't cause audio glitches.
      void api.backgroundPause(!idleView(s.view)).catch(() => {});
      if (idleView(s.view)) {
        // A job may have been cancelled while we were away (a new song
        // needed the model); the backend says "busy" if it is still going.
        inFlight = null;
        void pump();
      }
    } else if (s.history !== prev.history) {
      void pump();
    }
  });
  void api.backgroundPause(!idleView(st().view)).catch(() => {});
  void pump();
  return () => {
    unsubscribe();
    for (const un of [progress, ready, error]) void un.then((f) => f());
  };
}
