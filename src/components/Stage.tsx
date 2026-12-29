import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { api } from "../lib/api";
import { closeSong, openSong, startThreshold } from "../lib/loader";
import { Fragment, useEffect, useRef, useState } from "react";
import { libraryEntry } from "../lib/library";
import { matchPercent, melody } from "../lib/melody";
import { allAlongDue, ROUND_POINTS, TEAMS, useTeams, type Game, type Team } from "../lib/teams";
import { keyName } from "../lib/music";
import { useStore, type Phase } from "../lib/store";
import { Check, Circle, Play } from "./Icons";
import { Lyrics } from "./Lyrics";
import { MixPanel, SidebarTabs, SongPanel, TunePanel, VoicePanel } from "./Panels";
import { PitchGraph } from "./PitchGraph";
import { togglePlay, Transport } from "./Transport";

const STEPS: { phase: Phase; label: string }[] = [
  { phase: "searching", label: "Finding the original recording" },
  { phase: "downloading", label: "Downloading audio" },
  { phase: "separating", label: "Separating the vocals with AI" },
];

function LoadingCard() {
  const song = useStore((s) => s.song)!;
  const order = STEPS.findIndex((s) => s.phase === song.phase);
  return (
    <div className="overlay">
      <div className="loading-card">
        {song.meta.artwork && <img src={song.meta.artwork} alt="" />}
        <h2>{song.meta.title}</h2>
        <div className="a">{song.meta.artist}</div>
        {song.phase === "error" ? (
          <>
            <p className="err" style={{ margin: "0 0 18px" }}>
              {song.message}
            </p>
            <div className="row">
              <button className="btn" onClick={closeSong}>
                Back to search
              </button>
              <button className="btn primary" onClick={() => openSong(song.meta)}>
                Try again
              </button>
            </div>
          </>
        ) : (
          <div className="steps">
            {STEPS.map((s, i) => (
              <div key={s.phase} className={i < order ? "done" : i === order ? "on" : ""}>
                {i < order ? <Check style={{ color: "var(--ok)" }} /> : i === order ? <div className="spinner" /> : <Circle />}
                {s.label}
                {i === order && s.phase === "downloading" && song.progress > 0 && ` · ${Math.round(song.progress * 100)}%`}
                {i === order && s.phase === "separating" && song.separation && song.separation.ready > 0 && ` · ${Math.round(song.separation.ready)} s ready`}
              </div>
            ))}
            {song.phase === "separating" && song.separation && <SeparationBar />}
          </div>
        )}
      </div>
    </div>
  );
}

/** Progress toward the head start needed before singing can begin. */
function SeparationBar() {
  const song = useStore((s) => s.song)!;
  const p = song.separation!;
  const duration = song.info?.sourceDuration ?? song.meta.duration;
  const target = duration > 0 ? startThreshold(p, duration) : 30;
  const frac = Math.min(1, p.ready / Math.max(1, target));
  return (
    <div style={{ marginTop: 6 }}>
      <div className="progress">
        <div style={{ width: `${frac * 100}%` }} />
      </div>
      <p className="help" style={{ marginTop: 8 }}>
        {p.speed > 0 ? `Running ${p.speed.toFixed(1)}× faster than real time. ` : "Loading the AI model… "}
        You can start once {Math.round(target)} s are ready; the rest finishes while you sing. Next time this song starts instantly.
      </p>
    </div>
  );
}

/** Countdown before a team round; longer when the song still has to be separated. */
const COUNTDOWN = 10;
const COUNTDOWN_PREPARING = 30;

/**
 * Team round: the song starts by itself after a countdown. If the song isn't
 * playable yet when it ends, it waits and starts as soon as it is.
 */
function Countdown({ total, ready }: { total: number; ready: boolean }) {
  const [started] = useState(() => performance.now());
  const [now, setNow] = useState(started);
  const played = useRef(false);
  useEffect(() => {
    const id = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, total - Math.floor((now - started) / 1000));
  useEffect(() => {
    if (left === 0 && ready && !played.current) {
      played.current = true;
      void api.play();
    }
  }, [left, ready]);
  const waiting = left === 0 && !ready;
  return (
    <div className={`start-countdown ${waiting ? "waiting" : ""}`} role="timer" aria-label={waiting ? "Almost ready" : `Starting in ${left} seconds`}>
      <svg viewBox="0 0 100 100">
        <circle className="track" cx="50" cy="50" r="44" />
        <circle className="ring" cx="50" cy="50" r="44" style={{ strokeDashoffset: `${(1 - left / total) * 276.5}` }} />
      </svg>
      {waiting ? <small>Almost ready…</small> : <b key={left}>{left > 0 ? left : "Go!"}</b>}
    </div>
  );
}

/** One line of progress while a team round's song is being prepared. */
function PrepStatus() {
  const song = useStore((s) => s.song)!;
  if (song.phase === "ready" || song.phase === "error") return null;
  const step = STEPS.find((s) => s.phase === song.phase);
  const p = song.separation;
  const duration = song.info?.sourceDuration ?? song.meta.duration;
  const target = p && duration > 0 ? startThreshold(p, duration) : 30;
  const detail =
    song.phase === "downloading" && song.progress > 0
      ? `${Math.round(song.progress * 100)}%`
      : song.phase === "separating" && p
        ? `${Math.round(Math.min(1, p.ready / Math.max(1, target)) * 100)}%`
        : null;
  return (
    <div className="prep-status">
      <div className="spinner" />
      {step?.label ?? "Getting the song ready"}
      {detail && ` · ${detail}`}
    </div>
  );
}

function StartCard() {
  const song = useStore((s) => s.song)!;
  const game = useTeams((s) => s.game);
  const ready = song.phase === "ready";
  // Not separated yet: a longer countdown, so the AI works while the match is announced.
  const [preparing, setPreparing] = useState(false);
  useEffect(() => {
    if (!game || ready) return;
    const source = libraryEntry(song.meta.id)?.sourceId;
    if (!source) {
      setPreparing(true);
      return;
    }
    let live = true;
    api
      .stemsCached([source])
      .then((cached) => live && setPreparing(!cached.includes(source)))
      .catch(() => live && setPreparing(true));
    return () => {
      live = false;
    };
    // Decided once, when the round is announced.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="overlay" style={{ background: "rgba(11,10,16,0.35)" }}>
      <div className={`start-card ${game ? "duel" : ""}`}>
        {game?.kind === "all" ? (
          <div className="all-along-badge">All Along · whole teams sing together · {ROUND_POINTS.all} points</div>
        ) : (
          <div className="ready">{ready ? "Ready" : "Next up"}</div>
        )}
        <h2>{song.meta.title}</h2>
        <div className="a">{song.meta.artist}</div>
        {game ? (
          <div className="start-duel">
            {TEAMS.map((t, i) => (
              <Fragment key={t}>
                {i === 1 && <Countdown total={preparing ? COUNTDOWN_PREPARING : COUNTDOWN} ready={ready} />}
                <div className={`start-player ${t}`}>
                  <span className={`team-dot ${t}`} />
                  <b>{game[t]}</b>
                  {game.kind === "all" && <span className="start-members">{game.members[t].join(" · ")}</span>}
                  <small>{t === "blue" ? "Blue mic" : "Red mic"}</small>
                </div>
              </Fragment>
            ))}
            <PrepStatus />
          </div>
        ) : (
          <button className="btn primary big" onClick={() => api.play()} autoFocus>
            <Play /> Start singing
          </button>
        )}
        <div className="hint">
          <span className="kbd">Space</span> play/pause · <span className="kbd">←</span>
          <span className="kbd">→</span> seek · <span className="kbd">[</span>
          <span className="kbd">]</span> lyric timing · <span className="kbd">F</span> fullscreen
        </div>
      </div>
    </div>
  );
}

function grade(acc: number) {
  if (acc >= 92) return "S";
  if (acc >= 82) return "A";
  if (acc >= 70) return "B";
  if (acc >= 55) return "C";
  return "D";
}

function ScoreCard() {
  const score = useStore((s) => s.score);
  const lastRecording = useStore((s) => s.lastRecording);
  const song = useStore((s) => s.song)!;
  const sang = score.sung > 5;
  const melodyMatch = matchPercent();
  return (
    <div className="overlay">
      <div className="scorecard">
        <div className="ready" style={{ color: "var(--muted)", letterSpacing: "0.18em", fontSize: 12, fontWeight: 700 }}>
          PERFORMANCE
        </div>
        <div className="grade">{sang ? grade(score.accuracy) : "–"}</div>
        <div className="stats">
          {melodyMatch !== null && (
            <div>
              <b style={{ color: "#ffcf5a" }}>{melodyMatch}%</b>
              <span>melody match</span>
            </div>
          )}
          <div>
            <b>{sang ? `${Math.round(score.accuracy)}%` : "–"}</b>
            <span>pitch accuracy</span>
          </div>
          <div>
            <b>{score.points.toLocaleString()}</b>
            <span>points</span>
          </div>
          <div>
            <b>{Math.round(score.sung)}s</b>
            <span>sung</span>
          </div>
        </div>
        <div className="row">
          <button className="btn" onClick={closeSong}>
            New song
          </button>
          {lastRecording && (
            <button className="btn" onClick={() => revealItemInDir(lastRecording)}>
              Show recording
            </button>
          )}
          <button
            className="btn primary"
            onClick={() => {
              useStore.setState({ ended: false });
              void api.seek(0).then(() => api.play());
            }}
          >
            Sing {song.meta.title.length > 18 ? "it" : `"${song.meta.title}"`} again
          </button>
        </div>
      </div>
    </div>
  );
}

/** How long a team round's score shows before the next round starts. */
const SCORE_SECONDS = 5;

/** End of a team round: each singer's score, the winner, the team points. */
function DuelCard({ game }: { game: Game }) {
  const finishRound = useTeams((s) => s.finishRound);
  const launchRound = useTeams((s) => s.launchRound);
  const points = useTeams((s) => s.points);
  const nextAll = useTeams((s) => allAlongDue(s));
  const result = game.result;
  // Score the round exactly once, when it ends.
  useEffect(() => {
    if (!result) finishRound();
  }, [result, finishRound]);
  // The score shows for a few seconds, then the next round starts by itself.
  const [left, setLeft] = useState(SCORE_SECONDS);
  useEffect(() => {
    if (!result) return;
    const started = performance.now();
    const id = setInterval(() => {
      const l = SCORE_SECONDS - Math.floor((performance.now() - started) / 1000);
      setLeft(Math.max(0, l));
      if (l <= 0) {
        clearInterval(id);
        launchRound();
      }
    }, 100);
    return () => clearInterval(id);
  }, [result, launchRound]);
  if (!result) return null;
  const fmt = (v: number | null) => (v === null ? "–" : `${Math.round(v)}%`);
  const won = ROUND_POINTS[game.kind];
  const side = (team: Team, name: string, v: number | null) => (
    <div className={`duel-side ${team} ${result.winner === team ? "won" : ""}`}>
      <div className="duel-name">{name}</div>
      {game.kind === "all" && <div className="duel-members">{game.members[team].join(" · ")}</div>}
      <div className="duel-score">{fmt(v)}</div>
      <div className="duel-sub">{v === null ? "didn't sing" : melody.notes.length ? "melody match" : "in key"}</div>
      {result.winner === team && <div className="duel-win">+{won} {won === 1 ? "point" : "points"}</div>}
    </div>
  );
  return (
    <div className="overlay">
      <div className="scorecard duel">
        {game.kind === "all" && <div className="all-along-badge">All Along</div>}
        <div className="ready" style={{ color: "var(--muted)", letterSpacing: "0.18em", fontSize: 12, fontWeight: 700 }}>
          {result.winner === "tie" ? "IT'S A TIE" : `${(result.winner === "blue" ? game.blue : game.red).toUpperCase()} WINS`}
        </div>
        <div className="duel-row">
          {side("blue", game.blue, result.blue)}
          <div className="duel-vs">vs</div>
          {side("red", game.red, result.red)}
        </div>
        <div className="duel-teams">
          <span className="blue">Blue {points.blue}</span>
          <span className="red">{points.red} Red</span>
        </div>
        <div className="row">
          <button className="btn" onClick={closeSong}>
            Back to menu
          </button>
          <button className="btn primary next-auto" onClick={launchRound} title="Start now">
            {nextAll ? "All Along" : "Next round"} in {left} s →
            <i style={{ animationDuration: `${SCORE_SECONDS}s` }} />
          </button>
        </div>
      </div>
    </div>
  );
}

export function Stage() {
  const game = useTeams((s) => s.game);
  const song = useStore((s) => s.song);
  const tab = useStore((s) => s.tab);
  const sidebar = useStore((s) => s.sidebar);
  const playing = useStore((s) => s.playing);
  const ended = useStore((s) => s.ended);
  const pos = useStore((s) => s.pos);
  const recording = useStore((s) => s.recording);
  const tuneOn = useStore((s) => s.params.tune_enabled > 0.5);
  const tuneKey = useStore((s) => s.params.tune_key);
  const tuneScale = useStore((s) => s.params.tune_scale);
  const buffering = useStore((s) => s.buffering);
  if (!song) return null;

  const loading = song.phase !== "ready";
  const fresh = song.phase === "ready" && !playing && pos < 0.25 && !ended;

  return (
    <div className={`stage ${sidebar ? "" : "no-sidebar"}`}>
      <div className="stage-bg">{song.meta.artwork && <img src={song.meta.artwork} alt="" />}</div>
      <div className="stage-main">
        <div className="song-head">
          {song.meta.artwork ? <img src={song.meta.artwork} alt="" /> : <div className="art-ph" />}
          <div className="meta">
            <div className="t">{song.meta.title}</div>
            <div className="a">{song.meta.artist}</div>
          </div>
          <div className="chips">
            {game && (
              <span className="chip duel-chip" title="Blue sings on the blue mic, red on the red mic">
                {game.kind === "all" && <b style={{ color: "#ffcf5a" }}>All Along</b>}
                <span className="team-dot blue" />
                <b>{game.blue}</b>
                <span style={{ opacity: 0.6 }}>vs</span>
                <b>{game.red}</b>
                <span className="team-dot red" />
              </span>
            )}
            {recording && (
              <span className="chip">
                <span className="dot live" />
                <b>Recording</b>
              </span>
            )}
            <span className="chip" title="Autotune target key">
              <span className={`dot ${tuneOn ? "ok" : ""}`} />
              Autotune <b>{tuneOn ? keyName(tuneKey, tuneScale) : "off"}</b>
            </span>
            {song.info && (song.info.semitones !== 0 || song.info.tempo !== 1) && (
              <span className="chip">
                {song.info.semitones !== 0 && (
                  <b>
                    {song.info.semitones > 0 ? "+" : ""}
                    {song.info.semitones} st
                  </b>
                )}
                {song.info.tempo !== 1 && <b>{Math.round(song.info.tempo * 100)}%</b>}
              </span>
            )}
            {song.info?.vocalRemoved && <span className="chip">Basic vocal remover</span>}
            {song.info?.separating && song.separation && (
              <span className="chip" title="The AI keeps separating the rest of the song while you sing">
                <span className="spinner" style={{ width: 11, height: 11, borderWidth: 1.5 }} />
                Separating <b>{Math.round(song.separation.fraction * 100)}%</b>
              </span>
            )}
            {buffering && (
              <span className="chip">
                <span className="dot warn" />
                <b>Catching up…</b>
              </span>
            )}
          </div>
        </div>
        <Lyrics />
        <PitchGraph />
        <Transport />
        {game ? (
          <>
            {song.phase === "error" && <LoadingCard />}
            {/* Team round: the match screen covers the download and separation. */}
            {song.phase !== "error" && !ended && !playing && pos < 0.25 && <StartCard key={`${game.song.id}:${game.kind}`} />}
          </>
        ) : (
          <>
            {loading && <LoadingCard />}
            {fresh && <StartCard />}
          </>
        )}
        {ended &&
          song.phase === "ready" &&
          (game ? game.song.id === song.meta.id && <DuelCard key={`${game.song.id}:${game.kind}`} game={game} /> : <ScoreCard />)}
        {song.busy && (
          <div className="overlay" style={{ background: "rgba(11,10,16,0.3)" }}>
            <div className="loading-card" style={{ width: "auto", display: "flex", gap: 12, alignItems: "center", padding: "16px 22px" }}>
              <div className="spinner" />
              {song.busy}
            </div>
          </div>
        )}
      </div>
      <aside className="sidebar">
        <div className="tabs" style={{ display: "block" }}>
          <SidebarTabs />
        </div>
        {tab === "tune" && <TunePanel />}
        {tab === "voice" && <VoicePanel />}
        {tab === "mix" && <MixPanel />}
        {tab === "song" && <SongPanel />}
      </aside>
    </div>
  );
}

export { togglePlay };
