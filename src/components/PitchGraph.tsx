import { useEffect, useRef } from "react";
import { isHit, matchPercent, melody, noteAt, playerScore, SING_LAG } from "../lib/melody";
import { inScale, mod12, noteName } from "../lib/music";
import { pitchTrail, songTime, useStore } from "../lib/store";

const WINDOW = 6; // seconds of history without a melody
const PAST = 4; // seconds of history when the melody is shown
const NOW_AT = 0.62; // "now" line position (fraction of the plot) with a melody
const READOUT = 128; // px reserved for the note readout
const HOP = 0.004;
const GOLD = { fill: "#ffcf5a", glow: "rgba(255,190,60,0.8)", line: "#ffcf5a" };
/** Singer 0 = blue mic, 1 = red mic. */
const TEAM_COLOR = [
  { fill: "#4da3ff", glow: "rgba(77,163,255,0.8)", line: "#5aaeff" },
  { fill: "#ff4d6a", glow: "rgba(255,77,106,0.8)", line: "#ff5c76" },
];

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export function PitchGraph() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const noteEl = useRef<HTMLDivElement>(null);
  const centsEl = useRef<HTMLDivElement>(null);
  const needle = useRef<HTMLElement>(null);
  const matchEl = useRef<HTMLSpanElement>(null);
  const melodyLegend = useRef<HTMLSpanElement>(null);
  const soloLegend = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let raf = 0;
    let center = 60;
    // Octave the melody is drawn in, to sit on the singer's register.
    let shift = 0;
    let shiftCandidate = 0;
    let shiftSince = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = canvas.current;
      if (!c) return;
      const dpr = window.devicePixelRatio || 1;
      const w = c.clientWidth;
      const h = c.clientHeight;
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      const ctx = c.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const { params, song } = useStore.getState();
      const tonic = Math.round(params.tune_key ?? 0);
      const scale = Math.round(params.tune_scale ?? 1);
      // Trail the newest data slightly so batched frames scroll in smoothly.
      const wallNow = performance.now() / 1000 - 0.035;
      const plotW = w - READOUT;

      const notes = song ? melody.notes : [];
      const hasMelody = notes.length > 0;
      // Song time the singer should be singing right now.
      const refNow = songTime() - SING_LAG;
      const nowX = hasMelody ? plotW * NOW_AT : plotW;
      const pps = hasMelody ? nowX / PAST : plotW / WINDOW;
      const xv = (wall: number) => nowX - (wallNow - wall) * pps;
      const xr = (t: number) => nowX + (t - refNow) * pps;
      const tFrom = refNow - nowX / pps;
      const tTo = refNow + (plotW - nowX) / pps;

      // Melody notes on screen (plus a little context for register).
      let first = 0;
      while (first < notes.length && notes[first].end < tFrom - 4) first++;
      const around = [];
      for (let i = first; i < notes.length && notes[i].start < tTo + 4; i++) around.push(notes[i]);

      // Follow the singer's register smoothly; put the melody in the same octave.
      const recent = pitchTrail.slice(-1500).filter((p) => p[4]);
      const sungMedian = recent.length > 30 ? recent.map((p) => p[1]).sort((a, b) => a - b)[recent.length >> 1] : null;
      if (around.length) {
        const refMedian = around.map((n) => n.midi).sort((a, b) => a - b)[around.length >> 1];
        const want = sungMedian === null ? 0 : 12 * Math.round((sungMedian - refMedian) / 12);
        // Only move the melody by an octave once it's clearly the singer's register.
        if (want !== shiftCandidate) {
          shiftCandidate = want;
          shiftSince = wallNow;
        } else if (want !== shift && wallNow - shiftSince > 1.5) shift = want;
        center += (refMedian + shift - center) * 0.03;
      } else if (recent.length > 10) {
        const sorted = recent.slice(-120).map((p) => p[2]).sort((a, b) => a - b);
        center += (sorted[sorted.length >> 1] - center) * 0.04;
      }
      const span = 11;
      const lo = center - span;
      const hi = center + span;
      const y = (m: number) => h - ((m - lo) / (hi - lo)) * h;
      const lane = Math.abs(y(1) - y(0));

      // Note lanes: scale notes visible, tonic emphasised.
      ctx.font = "600 10px Inter Variable, system-ui";
      ctx.textBaseline = "middle";
      for (let n = Math.floor(lo); n <= Math.ceil(hi); n++) {
        const yy = Math.round(y(n)) + 0.5;
        const isTonic = mod12(n - tonic) === 0;
        if (inScale(n, tonic, scale)) {
          ctx.fillStyle = isTonic ? "rgba(255,61,127,0.08)" : "rgba(255,255,255,0.025)";
          ctx.fillRect(0, yy - lane / 2, plotW, lane);
          ctx.strokeStyle = isTonic ? "rgba(255,61,127,0.35)" : "rgba(255,255,255,0.07)";
          ctx.beginPath();
          ctx.moveTo(0, yy);
          ctx.lineTo(plotW, yy);
          ctx.stroke();
          // Label every scale note when there's room, otherwise only the tonic and fifth.
          const fifth = mod12(n - tonic) === 7;
          if (lane >= 11 || isTonic || fifth) {
            ctx.fillStyle = isTonic ? "rgba(255,120,170,0.9)" : "rgba(255,255,255,0.28)";
            ctx.fillText(noteName(n), 14, yy);
          }
        }
      }

      // Melody bars: upcoming ones bright, past ones dim; the current one glows.
      const barH = Math.max(6, lane * 0.72);
      for (const n of around) {
        if (n.end < tFrom || n.start > tTo) continue;
        const x0 = Math.max(xr(n.start), -10);
        const x1 = Math.min(xr(n.end), plotW + 10);
        const yy = y(n.midi + shift);
        const current = n.start <= refNow && refNow < n.end;
        const past = n.end <= refNow;
        roundRect(ctx, x0, yy - barH / 2, Math.max(3, x1 - x0), barH, barH / 2);
        ctx.fillStyle = current ? "rgba(255,255,255,0.22)" : past ? "rgba(255,255,255,0.06)" : "rgba(255,255,255,0.13)";
        ctx.fill();
        ctx.strokeStyle = current ? "rgba(255,255,255,0.85)" : past ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.45)";
        ctx.lineWidth = current ? 1.5 : 1;
        ctx.stroke();
      }

      const duet = (params.duet ?? 0) > 0.5;

      // Where the singer hit the melody: the bar fills in gold (team colours in a duet).
      if (hasMelody) {
        ctx.save();
        ctx.shadowBlur = 10;
        const segW = HOP * pps + 0.8;
        for (const p of pitchTrail) {
          if (!p[4]) continue;
          const t = p[5] - SING_LAG;
          if (t < tFrom || t > refNow + 0.05) continue;
          const n = noteAt(t);
          if (!n || !isHit(p[1], n)) continue;
          const col = duet ? TEAM_COLOR[p[6] === 1 ? 1 : 0] : GOLD;
          ctx.fillStyle = col.fill;
          ctx.shadowColor = col.glow;
          const yy = y(n.midi + shift);
          // In a duet each singer fills half the bar's height.
          const half = duet ? (barH - 3) / 2 : barH - 3;
          const top = yy - barH / 2 + 1.5 + (duet && p[6] === 1 ? half : 0);
          ctx.fillRect(xr(t), top, segW, half);
        }
        ctx.restore();
      }

      const visible = pitchTrail.filter((p) => xv(p[0]) > -10);
      const path = (idx: 1 | 2, ch?: number) => {
        ctx.beginPath();
        let prev: number | null = null;
        for (const p of visible) {
          if (ch !== undefined && p[6] !== ch) continue;
          if (!p[4]) {
            prev = null;
            continue;
          }
          const px = xv(p[0]);
          const py = y(p[idx]);
          if (prev === null || p[0] - prev > 0.06) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
          prev = p[0];
        }
      };

      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      if (duet) {
        // One line per singer, in their team colour.
        for (const ch of [0, 1]) {
          ctx.strokeStyle = TEAM_COLOR[ch].line;
          ctx.shadowColor = TEAM_COLOR[ch].glow;
          ctx.shadowBlur = 10;
          ctx.lineWidth = 3;
          path(2, ch);
          ctx.stroke();
        }
        ctx.shadowBlur = 0;
      } else {
        // Raw voice underneath, corrected voice on top with a glow.
        ctx.strokeStyle = "rgba(47,216,238,0.45)";
        ctx.lineWidth = 1.5;
        path(1);
        ctx.stroke();

        const grad = ctx.createLinearGradient(0, 0, nowX, 0);
        grad.addColorStop(0, "rgba(139,92,246,0.2)");
        grad.addColorStop(0.6, "#c13cf0");
        grad.addColorStop(1, "#ff3d7f");
        ctx.strokeStyle = grad;
        ctx.lineWidth = 3.5;
        ctx.shadowColor = "rgba(255,61,127,0.7)";
        ctx.shadowBlur = 12;
        path(2);
        ctx.stroke();
        ctx.shadowBlur = 0;
      }

      // "Now" cursor.
      ctx.strokeStyle = hasMelody ? "rgba(255,255,255,0.35)" : "rgba(255,255,255,0.18)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(nowX - 0.5, 0);
      ctx.lineTo(nowX - 0.5, h);
      ctx.stroke();

      // Readout: against the melody when there is one, else the key.
      const last = pitchTrail[pitchTrail.length - 1];
      const live = last && last[4] && performance.now() / 1000 - last[0] < 0.2;
      const ref = hasMelody ? noteAt(refNow) : null;
      if (noteEl.current && centsEl.current && needle.current) {
        if (live) {
          const target = ref ? ref.midi + 12 * Math.round((last[1] - ref.midi) / 12) : last[3];
          const n = noteName(target, false);
          const oct = Math.floor(target / 12) - 1;
          noteEl.current.innerHTML = `${n}<small>${oct}</small>`;
          // Against the melody note in the octave being sung.
          const cents = Math.round((last[1] - target) * 100);
          centsEl.current.textContent = `${cents > 0 ? "+" : ""}${cents}¢ ${ref ? "vs melody" : "sung"}`;
          needle.current.style.left = `${Math.max(0, Math.min(100, 50 + cents))}%`;
          needle.current.style.opacity = "1";
        } else {
          noteEl.current.innerHTML = ref ? `${noteName(ref.midi, false)}<small>${Math.floor(ref.midi / 12) - 1}</small>` : "–";
          centsEl.current.textContent = ref ? "sing this note" : "sing to begin";
          needle.current.style.opacity = "0";
        }
      }
      if (matchEl.current) {
        if (duet) {
          const s = (ch: number) => {
            const v = playerScore(ch);
            return v === null ? "–" : `${Math.round(v)}%`;
          };
          matchEl.current.innerHTML = `<span style="color:${TEAM_COLOR[0].line}">Blue ${s(0)}</span> · <span style="color:${TEAM_COLOR[1].line}">Red ${s(1)}</span>`;
        } else {
          const pct = hasMelody ? matchPercent() : null;
          matchEl.current.textContent = pct === null ? "" : `Match ${pct}%`;
        }
      }
      if (melodyLegend.current) melodyLegend.current.style.display = hasMelody ? "" : "none";
      if (soloLegend.current) soloLegend.current.style.display = duet ? "none" : "contents";
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <div className="pitch">
      <canvas ref={canvas} />
      <div className="legend">
        <span ref={melodyLegend} style={{ display: "none" }}>
          <i style={{ background: "rgba(255,255,255,0.5)" }} />
          Melody
          <i style={{ background: "#ffcf5a", marginLeft: 8 }} />
          Hit
        </span>
        <span ref={soloLegend} style={{ display: "contents" }}>
          <span>
            <i style={{ background: "rgba(47,216,238,0.8)" }} />
            Your voice
          </span>
          <span>
            <i style={{ background: "linear-gradient(90deg,#c13cf0,#ff3d7f)" }} />
            Tuned
          </span>
        </span>
        <span ref={matchEl} className="match" />
      </div>
      <div className="readout">
        <div className="nn" ref={noteEl}>
          –
        </div>
        <div className="tuner">
          <i ref={needle} style={{ left: "50%", opacity: 0 }} />
        </div>
        <div className="cents" ref={centsEl}>
          sing to begin
        </div>
      </div>
    </div>
  );
}
