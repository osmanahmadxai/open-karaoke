import { useEffect, useRef, useState } from "react";
import { api, errorText, type SongMeta } from "../lib/api";
import { librarySources } from "../lib/library";
import { openSong } from "../lib/loader";
import { formatTime } from "../lib/music";
import { useStore } from "../lib/store";
import { cycleComplete, ROUND_POINTS, useTeams } from "../lib/teams";
import { Dice, Play, Search as SearchIcon, Trash } from "./Icons";

function Card({ m, instant = false, onRemove }: { m: SongMeta; instant?: boolean; onRemove?: () => void }) {
  const preparing = useStore((s) => (s.preparing?.songId === m.id ? s.preparing.fraction : null));
  const checking = useStore((s) => s.checkingSong === m.id);
  // A div rather than a <button>, so the bin can be a real button inside it.
  return (
    <div
      className={`card ${checking ? "checking" : ""}`}
      aria-busy={checking}
      role="button"
      tabIndex={0}
      onClick={() => openSong(m)}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          openSong(m);
        }
      }}
      title={`${m.title} — ${m.artist}`}
    >
      <div className="art">
        {m.artwork && <img src={m.artwork.replace("600x600", "300x300")} alt="" loading="lazy" />}
        {checking ? (
          <span className="instant preparing" title="Making sure this song has lyrics">
            <span className="spinner" /> Checking lyrics…
          </span>
        ) : instant ? (
          <span className="instant" title="Already separated: starts instantly">
            ⚡ Instant
          </span>
        ) : (
          preparing !== null && (
            <span className="instant preparing" title="Separating the vocals in the background so this song starts instantly">
              <span className="spinner" /> Preparing{preparing > 0 ? ` ${Math.round(preparing * 100)}%` : "…"}
            </span>
          )
        )}
        {onRemove && (
          <button
            className="remove-badge"
            title="Remove from list"
            aria-label={`Remove ${m.title} from list`}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
          >
            <Trash />
          </button>
        )}
        <div className="play-badge">
          <Play />
        </div>
      </div>
      <div className="title">{m.title}</div>
      <div className="sub">
        {m.explicit && <span className="tag">E</span>}
        {m.artist} · {formatTime(m.duration)}
      </div>
    </div>
  );
}

/** Team battle: a random blue singer vs a random red singer on a random recent song. */
function LaunchCard() {
  const players = useTeams((s) => s.players);
  const points = useTeams((s) => s.points);
  const launchRound = useTeams((s) => s.launchRound);
  const allNext = useTeams((s) => cycleComplete(s));
  const hasHistory = useStore((s) => s.history.length > 0);
  const teamsReady = players.blue.length > 0 && players.red.length > 0;
  const ready = teamsReady && hasHistory;
  const hint = !teamsReady
    ? "Add players to the blue and red teams to start a battle."
    : !hasHistory
      ? "Sing a song first: rounds pick a random song from “Sung recently”."
      : allNext
        ? `Everyone has had a turn: All Along comes right after the next duel, with both whole teams singing together for ${ROUND_POINTS.all} points.`
        : `${players.blue.length} blue vs ${players.red.length} red. A random singer from each team on a random recent song.`;
  return (
    <button className="lab-cta launch" onClick={() => (ready ? launchRound() : useStore.setState({ view: "teams" }))}>
      <div className="lab-cta-icon">
        <Dice />
      </div>
      <div>
        <b>Launch karaoke</b>
        <span>{hint}</span>
      </div>
      {teamsReady && (
        <span className="launch-score" title="Team points">
          <i className="blue">{points.blue}</i>
          <i className="red">{points.red}</i>
        </span>
      )}
      <span className="lab-cta-go">{ready ? "Go →" : "Teams →"}</span>
    </button>
  );
}

export function Search() {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SongMeta[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const history = useStore((s) => s.history);
  const removeHistory = useStore((s) => s.removeHistory);
  const stemsVersion = useStore((s) => s.stemsVersion);
  const [instant, setInstant] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    input.current?.focus();
  }, []);

  // Mark songs whose separation is already on disk.
  useEffect(() => {
    const sources = librarySources([...history.map((h) => h.id), ...(results ?? []).map((r) => r.id)]);
    if (!sources.size) return;
    api
      .stemsCached([...sources.keys()])
      .then((ready) => setInstant(new Set(ready.map((id) => sources.get(id)!))))
      .catch(() => {});
  }, [history, results, stemsVersion]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults(null);
      setError(null);
      return;
    }
    const id = ++seq.current;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await api.searchSongs(q);
        if (id === seq.current) {
          setResults(r);
          setError(null);
        }
      } catch (e) {
        if (id === seq.current) setError(errorText(e));
      } finally {
        if (id === seq.current) setLoading(false);
      }
    }, 350);
    return () => clearTimeout(t);
  }, [query]);

  const compact = query.trim().length >= 2;

  return (
    <div className="search-view">
      <div className={`search-hero ${compact ? "compact" : ""}`}>
        <h1>
          What are we
          <br />
          <em>singing</em> tonight?
        </h1>
        <div className="searchbox">
          <SearchIcon />
          <input
            ref={input}
            value={query}
            placeholder="Search any song or artist…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && results?.[0]) openSong(results[0]);
              if (e.key === "Escape") setQuery("");
            }}
            spellCheck={false}
          />
          {loading && <div className="spinner" style={{ marginRight: 10 }} />}
        </div>
      </div>

      {error && <div className="empty err">{error}</div>}

      {compact && results && !results.length && !loading && <div className="empty">No songs found for “{query.trim()}”.</div>}

      {compact && results && results.length > 0 && (
        <>
          <div className="section-title">Songs</div>
          <div className="results">
            {results.map((m) => (
              <Card key={m.id} m={m} instant={instant.has(m.id)} />
            ))}
          </div>
        </>
      )}

      {compact && !results && loading && (
        <div className="results" style={{ marginTop: 50 }}>
          {Array.from({ length: 10 }, (_, i) => (
            <div key={i} className="card">
              <div className="art skeleton" />
              <div className="skeleton" style={{ height: 12, borderRadius: 6, marginTop: 12, width: "80%" }} />
              <div className="skeleton" style={{ height: 10, borderRadius: 6, marginTop: 8, width: "50%" }} />
            </div>
          ))}
        </div>
      )}

      {!compact && <LaunchCard />}

      {!compact && history.length > 0 && (
        <>
          <div className="section-title">Sung recently</div>
          <div className="results">
            {history.map((m) => (
              <Card key={m.id} m={m} instant={instant.has(m.id)} onRemove={() => removeHistory(m.id)} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
