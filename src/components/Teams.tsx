import { useState } from "react";
import { useStore } from "../lib/store";
import { lyricsKnown } from "../lib/loader";
import { cycleComplete, ROUND_POINTS, teamMicProblem, TEAMS, useTeams, type Team } from "../lib/teams";
import { isSingStar } from "./Settings";

const LABEL: Record<Team, string> = { blue: "Blue team", red: "Red team" };

function TeamColumn({ team }: { team: Team }) {
  const players = useTeams((s) => s.players[team]);
  const points = useTeams((s) => s.points[team]);
  const sungList = useTeams((s) => s.sung[team]);
  const addPlayer = useTeams((s) => s.addPlayer);
  const removePlayer = useTeams((s) => s.removePlayer);
  const toast = useStore((s) => s.toast);
  const [name, setName] = useState("");

  const add = () => {
    if (!name.trim()) return;
    if (addPlayer(team, name)) setName("");
    else toast(`“${name.trim()}” is already playing.`, "error");
  };

  return (
    <div className={`team-col ${team}`}>
      <div className="team-head">
        <span className="team-dot" />
        <h2>{LABEL[team]}</h2>
        <div className="team-points" title="Rounds won">
          {points}
          <small>{points === 1 ? "point" : "points"}</small>
        </div>
      </div>
      <form
        className="team-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input value={name} placeholder="Player name" maxLength={32} onChange={(e) => setName(e.target.value)} spellCheck={false} />
        <button className="btn small" type="submit" disabled={!name.trim()}>
          Add
        </button>
      </form>
      {players.length === 0 ? (
        <div className="team-empty">No players yet.</div>
      ) : (
        <ul className="team-list">
          {players.map((p) => {
            // Had their solo turn since the last All Along.
            const sang = sungList.includes(p);
            return (
              <li key={p} className={sang ? "sang" : ""}>
                <span>{p}</span>
                {sang && <small>had their turn</small>}
                <button className="icon-btn" title={`Remove ${p}`} aria-label={`Remove ${p}`} onClick={() => removePlayer(team, p)}>
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function Teams() {
  const resetPoints = useTeams((s) => s.resetPoints);
  const launchRound = useTeams((s) => s.launchRound);
  const ready = useTeams((s) => s.players.blue.length > 0 && s.players.red.length > 0);
  const allNext = useTeams((s) => cycleComplete(s));
  const songsPlayed = useTeams((s) => s.songsPlayed);
  const historyList = useStore((s) => s.history);
  const singable = historyList.filter((h) => lyricsKnown(h.id));
  const songsLeft = singable.length ? singable.filter((h) => !songsPlayed.includes(h.id)).length : null;
  const total = useTeams((s) => s.players.blue.length + s.players.red.length);
  const done = useTeams((s) => TEAMS.reduce((n, t) => n + s.players[t].filter((p) => s.sung[t].includes(p)).length, 0));
  const history = useStore((s) => s.history.length);
  const audio = useStore((s) => s.audio);
  const micProblem = teamMicProblem(audio);
  const set = useStore((s) => s.set);

  return (
    <div className="teams-view">
      <h1>
        Team <em>battle</em>
      </h1>
      <p className="teams-sub">
        Each round picks one singer per team and a random song from “Sung recently”. Blue sings on the blue mic, red on the red one. Everybody sings once
        before anyone sings again, and the best score wins a point for their team.
      </p>
      {micProblem && (
        <div className="teams-warn">
          {audio?.input && isSingStar(audio.input) && audio.inputChannels < 2
            ? "The SingStar adapter is open as a single channel. Reconnect it in Audio setup."
            : micProblem}{" "}
          <button className="link" onClick={() => set({ settingsOpen: true })}>
            Open Audio setup
          </button>
        </div>
      )}
      {ready && (
        <div className={`cycle ${allNext ? "due" : ""}`}>
          {allNext ? (
            <>
              <b>All Along is coming!</b> Everyone has had a turn: right after the next duel, both whole teams sing together, for {ROUND_POINTS.all}{" "}
              points.
            </>
          ) : (
            <>
              <b>
                {done} of {total}
              </b>{" "}
              players have had their turn. When everyone has, the next round is <b>All Along</b>: both whole teams sing together, for{" "}
              {ROUND_POINTS.all} points.
            </>
          )}
          <div className="cycle-bar">
            <i style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
          </div>
          {songsLeft !== null && (
            <div className="cycle-songs">
              {songsLeft > 0
                ? `${songsLeft} ${songsLeft === 1 ? "song" : "songs"} from “Sung recently” not sung yet in this competition.`
                : "Every recent song has been sung in this competition: the next round starts over."}
            </div>
          )}
        </div>
      )}
      <div className="teams-grid">
        {TEAMS.map((t) => (
          <TeamColumn key={t} team={t} />
        ))}
      </div>
      <div className="row" style={{ justifyContent: "center", gap: 12, marginTop: 28 }}>
        <button className="btn" onClick={resetPoints}>
          Reset points
        </button>
        <button className="btn primary" disabled={!ready || !history} onClick={launchRound} title={!history ? "Sing a song first" : undefined}>
          Launch karaoke
        </button>
      </div>
    </div>
  );
}
