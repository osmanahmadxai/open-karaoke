/**
 * Team karaoke: a blue and a red team. Each round draws one singer per team
 * (blue sings on the blue SingStar mic, red on the red one) on a random song
 * from "Sung recently". Singers come from a shuffled queue per team, so
 * everyone sings once before anyone sings twice. The best score wins the
 * round and a point for their team.
 *
 * Once every player of both teams has had a turn, the next round is "All
 * Along": each whole team sings together on its mic, for 3 points. Then a new
 * cycle starts with a fresh order. A battle never opens with All Along.
 */
import { create } from "zustand";
import type { AudioStatus, SongMeta } from "./api";
import { lyricsKnown, openSong } from "./loader";
import { playerScore } from "./melody";
import { useStore } from "./store";

export type Team = "blue" | "red";
export const TEAMS: Team[] = ["blue", "red"];

export interface RoundResult {
  blue: number | null;
  red: number | null;
  winner: Team | "tie";
}

export type RoundKind = "duel" | "all";

/** Points for winning a round. */
export const ROUND_POINTS: Record<RoundKind, number> = { duel: 1, all: 3 };

export interface Game {
  kind: RoundKind;
  /** The singer of each team; in an All Along round, the team's name. */
  blue: string;
  red: string;
  /** Who is singing on each mic (one name in a duel, the whole team in All Along). */
  members: Record<Team, string[]>;
  song: SongMeta;
  result: RoundResult | null;
}

interface Saved {
  players: Record<Team, string[]>;
  points: Record<Team, number>;
  /** Who is still to sing in the current round of each team. */
  queue: Record<Team, string[]>;
  last: Record<Team, string | null>;
  lastSongId: string | null;
  /** Who has had a solo turn since the last All Along round. */
  sung: Record<Team, string[]>;
  /** Songs already sung in this competition (cleared by Reset points). */
  songsPlayed: string[];
}

/**
 * Why the team mics (Audio setup → Team battle) can't give each team its own
 * voice and score; null when they can.
 */
export function teamMicProblem(audio: AudioStatus | null): string | null {
  const [blue, red] = audio?.players ?? [];
  if (!blue || !red) return null;
  if (blue.error || red.error) {
    const why = [blue.error && `blue team mic: ${blue.error}`, red.error && `red team mic: ${red.error}`].filter(Boolean).join("; ");
    return `No separate mic for each team (${why}). Pick one for each team in Audio setup.`;
  }
  if (blue.device === red.device && (blue.channel === red.channel || blue.channel < 0 || red.channel < 0)) {
    return "Both teams are on the same mic, so they will get the same score. Pick a mic for each team in Audio setup.";
  }
  return null;
}

/** Everyone in both teams has had a turn since the last All Along. */
export function cycleComplete(s: Pick<Saved, "players" | "sung">): boolean {
  return TEAMS.every((t) => s.players[t].length > 0 && s.players[t].every((p) => s.sung[t].includes(p)));
}

/**
 * The next round is All Along: the cycle is complete and a battle is under
 * way. A battle (launched from the menu) always opens with a duel; a pending
 * All Along then comes right after it.
 */
export function allAlongDue(s: Pick<Saved, "players" | "sung"> & { game: Game | null }): boolean {
  return s.game !== null && cycleComplete(s);
}

interface TeamsStore extends Saved {
  game: Game | null;
  addPlayer: (team: Team, name: string) => boolean;
  removePlayer: (team: Team, name: string) => void;
  resetPoints: () => void;
  launchRound: () => void;
  finishRound: () => void;
  endGame: () => void;
}

const KEY = "openkaraoke.teams.v1";
const EMPTY: Saved = {
  players: { blue: [], red: [] },
  points: { blue: 0, red: 0 },
  queue: { blue: [], red: [] },
  last: { blue: null, red: null },
  lastSongId: null,
  sung: { blue: [], red: [] },
  songsPlayed: [],
};

function load(): Saved {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...EMPTY, ...(JSON.parse(raw) as Partial<Saved>) } : EMPTY;
  } catch {
    return EMPTY;
  }
}

function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const useTeams = create<TeamsStore>((set, get) => {
  const save = (patch: Partial<Saved>) => {
    set(patch);
    const { players, points, queue, last, lastSongId, sung, songsPlayed } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ players, points, queue, last, lastSongId, sung, songsPlayed }));
    } catch {
      /* storage unavailable */
    }
  };

  /** Next singer of a team: a fresh permutation once everyone has sung. */
  const draw = (team: Team, queue: Record<Team, string[]>): string => {
    const { players, last } = get();
    let q = queue[team].filter((n) => players[team].includes(n));
    if (!q.length) {
      q = shuffle(players[team]);
      // Don't start the new round with whoever closed the last one.
      if (q.length > 1 && q[0] === last[team]) [q[0], q[1]] = [q[1], q[0]];
    }
    const name = q.shift()!;
    queue[team] = q;
    return name;
  };

  return {
    ...load(),
    game: null,

    addPlayer: (team, raw) => {
      const name = raw.trim().slice(0, 32);
      const { players } = get();
      if (!name || [...players.blue, ...players.red].some((n) => n.toLowerCase() === name.toLowerCase())) return false;
      save({ players: { ...players, [team]: [...players[team], name] } });
      return true;
    },

    removePlayer: (team, name) => {
      const { players, queue, sung } = get();
      save({
        players: { ...players, [team]: players[team].filter((n) => n !== name) },
        queue: { ...queue, [team]: queue[team].filter((n) => n !== name) },
        sung: { ...sung, [team]: sung[team].filter((n) => n !== name) },
      });
    },

    // A fresh game: no points, a new shuffled order, nobody has had a turn yet.
    resetPoints: () =>
      save({
        points: { blue: 0, red: 0 },
        queue: { blue: [], red: [] },
        sung: { blue: [], red: [] },
        last: { blue: null, red: null },
        songsPlayed: [],
      }),

    launchRound: () => {
      const app = useStore.getState();
      const { players, lastSongId } = get();
      if (!players.blue.length || !players.red.length) {
        app.toast("Add at least one player to each team first.", "error");
        return;
      }
      if (!app.history.length) {
        app.toast("Sing a song first: rounds pick from “Sung recently”.", "error");
        return;
      }
      // Only songs with lyrics can be sung.
      const singable = app.history.filter((h) => lyricsKnown(h.id));
      if (!singable.length) {
        app.toast("None of the songs in “Sung recently” has lyrics yet.", "error");
        return;
      }
      // Songs not sung yet in this competition; once all have been, start over
      // (still avoiding the one just sung).
      let fresh = singable.filter((h) => !get().songsPlayed.includes(h.id));
      if (!fresh.length) {
        save({ songsPlayed: [] });
        fresh = singable.length > 1 ? singable.filter((h) => h.id !== lastSongId) : singable;
        app.toast("Every recent song has been sung in this competition: songs can come up again.", "info");
      }
      const song = fresh[Math.floor(Math.random() * fresh.length)];
      let game: Game;
      if (allAlongDue(get())) {
        // Everyone has had a turn: the whole teams sing together.
        game = { kind: "all", blue: "Blue team", red: "Red team", members: { blue: [...players.blue], red: [...players.red] }, song, result: null };
        save({ lastSongId: song.id });
      } else {
        const queue = { blue: [...get().queue.blue], red: [...get().queue.red] };
        const blue = draw("blue", queue);
        const red = draw("red", queue);
        const { sung } = get();
        const add = (t: Team, n: string) => (sung[t].includes(n) ? sung[t] : [...sung[t], n]);
        save({ queue, last: { blue, red }, lastSongId: song.id, sung: { blue: add("blue", blue), red: add("red", red) } });
        game = { kind: "duel", blue, red, members: { blue: [blue], red: [red] }, song, result: null };
      }
      // Leave the previous score card first, or it would score this new round at once.
      useStore.setState({ ended: false });
      set({ game });
      const problem = teamMicProblem(app.audio);
      if (problem) app.toast(problem, "error");
      // Each mic gets its own voice and score.
      app.setParam("duet", 1);
      void openSong(song);
    },

    finishRound: () => {
      const { game, points } = get();
      if (!game || game.result) return;
      const blue = playerScore(0);
      const red = playerScore(1);
      const b = blue ?? 0;
      const r = red ?? 0;
      const winner: RoundResult["winner"] = Math.round(b) === Math.round(r) ? "tie" : b > r ? "blue" : "red";
      set({ game: { ...game, result: { blue, red, winner } } });
      // Sung to the end: this song is used up for the competition.
      const { songsPlayed } = get();
      const patch: Partial<Saved> = { songsPlayed: songsPlayed.includes(game.song.id) ? songsPlayed : [...songsPlayed, game.song.id] };
      if (winner !== "tie") patch.points = { ...points, [winner]: points[winner] + ROUND_POINTS[game.kind] };
      // All Along closes the cycle: a fresh order of solo turns starts.
      if (game.kind === "all") {
        patch.sung = { blue: [], red: [] };
        patch.queue = { blue: [], red: [] };
      }
      save(patch);
    },

    endGame: () => {
      if (!get().game) return;
      set({ game: null });
      useStore.getState().setParam("duet", 0);
    },
  };
});

// Leaving the stage ends the duel (back to one singer).
useStore.subscribe((s, prev) => {
  if (prev.view === "stage" && s.view !== "stage") useTeams.getState().endGame();
});
