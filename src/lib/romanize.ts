/**
 * Phonetic lyrics: writes non-Latin lyrics the way they sound, in Latin
 * letters, so anyone can sing them.
 *
 * - Korean (Hangul): Revised Romanization, with the sound changes a singer
 *   actually makes (a final consonant carries over to a following vowel:
 *   낮에는 → najeneun; nasalisation; aspiration with ㅎ).
 * - Japanese kana: Hepburn (kanji have no reading without a dictionary and
 *   are left as they are).
 * - Chinese: pinyin, from a dictionary loaded only for Chinese songs.
 * - Russian / Ukrainian (Cyrillic) and Greek.
 */
import { useEffect, useState } from "react";
import { create } from "zustand";

export type Romanizer = (text: string) => string;

const HANGUL = /[\uac00-\ud7a3]/;
const KANA = /[\u3041-\u3096\u30a1-\u30fa\u30fc]/;
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const CYRILLIC = /[\u0400-\u04ff]/;
const GREEK = /[\u0370-\u03ff\u1f00-\u1fff]/;

/** Does the text contain a script we can write phonetically? */
export function needsRomanization(text: string): boolean {
  return HANGUL.test(text) || KANA.test(text) || HAN.test(text) || CYRILLIC.test(text) || GREEK.test(text);
}

// ------------------------------------------------------------------ Korean

const INI = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const MED = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
/** Final consonant: how it sounds at the end of a syllable, and [what stays, what moves] before a vowel. */
const FIN: [string, string, string][] = [
  ["", "", ""],
  ["k", "", "g"], // ㄱ
  ["k", "", "kk"], // ㄲ
  ["k", "k", "s"], // ㄳ
  ["n", "", "n"], // ㄴ
  ["n", "n", "j"], // ㄵ
  ["n", "", "n"], // ㄶ
  ["t", "", "d"], // ㄷ
  ["l", "", "r"], // ㄹ
  ["k", "l", "g"], // ㄺ
  ["m", "l", "m"], // ㄻ
  ["l", "l", "b"], // ㄼ
  ["l", "l", "s"], // ㄽ
  ["l", "l", "t"], // ㄾ
  ["p", "l", "p"], // ㄿ
  ["l", "", "r"], // ㅀ
  ["m", "", "m"], // ㅁ
  ["p", "", "b"], // ㅂ
  ["p", "p", "s"], // ㅄ
  ["t", "", "s"], // ㅅ
  ["t", "", "ss"], // ㅆ
  ["ng", "ng", ""], // ㅇ
  ["t", "", "j"], // ㅈ
  ["t", "", "ch"], // ㅊ
  ["k", "", "k"], // ㅋ
  ["t", "", "t"], // ㅌ
  ["p", "", "p"], // ㅍ
  ["t", "", ""], // ㅎ
];
const I_G = 0, I_N = 2, I_D = 3, I_R = 5, I_M = 6, I_S = 9, I_SILENT = 11, I_J = 12, I_H = 18;
const ASPIRATE: Record<number, string> = { [I_G]: "k", [I_D]: "t", [I_J]: "ch" };

interface Syl {
  ini: string;
  i: number;
  m: number;
  f: number;
}

function koreanRun(run: string): string {
  const syl: Syl[] = [...run].map((c) => {
    const n = c.charCodeAt(0) - 0xac00;
    const i = Math.floor(n / 588);
    return { i, m: Math.floor((n % 588) / 28), f: n % 28, ini: INI[i] };
  });
  let out = "";
  syl.forEach((s, k) => {
    let coda = FIN[s.f][0];
    const next = syl[k + 1];
    if (next && s.f) {
      const ni = next.i;
      if (ni === I_SILENT) {
        // The final consonant carries over to the next vowel.
        const [stay, move] = FIN[s.f].slice(1);
        coda = stay;
        next.ini = move;
        // 같이 → gachi, 굳이 → guji
        if (next.m === 20 && s.f === 7) next.ini = "j";
        if (next.m === 20 && s.f === 25) next.ini = "ch";
      } else if (s.f === 27 || s.f === 6 || s.f === 15) {
        // ㅎ makes the next consonant aspirated: 좋다 → jota.
        coda = s.f === 27 ? "" : s.f === 6 ? "n" : "l";
        if (ASPIRATE[ni]) next.ini = ASPIRATE[ni];
        else if (ni === I_S) next.ini = "ss";
        else if (ni === I_N) coda = s.f === 15 ? "l" : "n";
        if (ni === I_N && s.f === 15) next.ini = "l";
      } else if (ni === I_H && (coda === "k" || coda === "t" || coda === "p")) {
        // 축하 → chuka
        next.ini = coda;
        coda = "";
      } else if (ni === I_N || ni === I_M) {
        // Nasalisation: 합니다 → hamnida
        if (coda === "k") coda = "ng";
        else if (coda === "t") coda = "n";
        else if (coda === "p") coda = "m";
        else if (coda === "l" && ni === I_N) next.ini = "l";
      } else if (ni === I_R) {
        if (coda === "n" || coda === "l") {
          coda = "l";
          next.ini = "l";
        } else {
          next.ini = "n";
          if (coda === "k") coda = "ng";
          else if (coda === "t") coda = "n";
          else if (coda === "p") coda = "m";
        }
      }
    }
    out += s.ini + MED[s.m] + coda;
  });
  return out;
}

function korean(text: string): string {
  return text.replace(/[\uac00-\ud7a3]+/g, koreanRun);
}

// ---------------------------------------------------------------- Japanese

const KANA_TABLE: Record<string, string> = {};
(
  "あa いi うu えe おo かka きki くku けke こko がga ぎgi ぐgu げge ごgo さsa しshi すsu せse そso " +
  "ざza じji ずzu ぜze ぞzo たta ちchi つtsu てte とto だda ぢji づzu でde どdo なna にni ぬnu ねne のno " +
  "はha ひhi ふfu へhe ほho ばba びbi ぶbu べbe ぼbo ぱpa ぴpi ぷpu ぺpe ぽpo まma みmi むmu めme もmo " +
  "やya ゆyu よyo らra りri るru れre ろro わwa ゐi ゑe をo んn ゔvu ぁa ぃi ぅu ぇe ぉo ゃya ゅyu ょyo ゎwa"
)
  .split(" ")
  .forEach((e) => (KANA_TABLE[e[0]] = e.slice(1)));
const SMALL_Y = "ゃゅょ";
const SMALL_V = "ぁぃぅぇぉ";

function japanese(text: string): string {
  // Katakana → hiragana (same table).
  const s = [...text].map((c) => {
    const n = c.charCodeAt(0);
    return n >= 0x30a1 && n <= 0x30f6 ? String.fromCharCode(n - 0x60) : c;
  });
  let out = "";
  let geminate = false;
  let lastVowel = "";
  const emit = (r: string) => {
    // Kanji just before: keep the two apart.
    if (out && !/[\sa-z]$/i.test(out)) out += " ";
    if (geminate) {
      out += r.startsWith("ch") ? "t" : /^[a-z]/.test(r) && !/^[aeiou]/.test(r) ? r[0] : "";
      geminate = false;
    }
    out += r;
    const v = r.match(/[aeiou]$/);
    lastVowel = v ? v[0] : "";
  };
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (c === "っ") {
      geminate = true;
      continue;
    }
    if (c === "ー") {
      out += lastVowel;
      continue;
    }
    let r = KANA_TABLE[c];
    if (r === undefined) {
      // Not kana (kanji, Latin, punctuation): keep it, with a space after kana.
      if (out && /[a-z]$/.test(out) && !/\s/.test(c)) out += " ";
      out += c;
      lastVowel = "";
      geminate = false;
      continue;
    }
    const nx = s[k + 1];
    if (nx && SMALL_Y.includes(nx) && r.endsWith("i") && r.length > 1) {
      const y = KANA_TABLE[nx].slice(1);
      r = /^(sh|ch|j)/.test(r) ? r.slice(0, -1) + y : r.slice(0, -1) + "y" + y;
      k++;
    } else if (nx && SMALL_V.includes(nx) && r.length > 0) {
      const v = KANA_TABLE[nx];
      r = r === "u" ? "w" + v : r.slice(0, -1) + v;
      k++;
    }
    emit(r);
  }
  return out.replace(/ +/g, " ");
}

// ---------------------------------------------------------- Cyrillic, Greek

const CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya", і: "i", ї: "yi", є: "ye", ґ: "g", ў: "w",
};

function cyrillic(text: string): string {
  return text.replace(/[\u0400-\u04ff]/g, (c) => {
    const low = c.toLowerCase();
    const r = CYR[low] ?? c;
    return c !== low && r ? r[0].toUpperCase() + r.slice(1) : r;
  });
}

const GR_PAIRS: [RegExp, string][] = [
  [/ου/g, "ou"], [/αι/g, "e"], [/ει/g, "i"], [/οι/g, "i"], [/υι/g, "i"],
  [/μπ/g, "b"], [/ντ/g, "d"], [/γγ/g, "ng"], [/γκ/g, "g"], [/τσ/g, "ts"], [/τζ/g, "dz"],
];
const GR: Record<string, string> = {
  α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th", ι: "i", κ: "k", λ: "l", μ: "m", ν: "n", ξ: "x",
  ο: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t", υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o",
};

function greek(text: string): string {
  // Lyrics rarely need case here; accents go (they only mark stress).
  let s = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  for (const [re, r] of GR_PAIRS) s = s.replace(re, r);
  return s.replace(/[\u0370-\u03ff]/g, (c) => GR[c] ?? c);
}

// ------------------------------------------------------------------- API

type Pinyin = (text: string, opts: Record<string, unknown>) => string;

function build(pinyin: Pinyin | null): Romanizer {
  const cache = new Map<string, string>();
  return (text) => {
    let r = cache.get(text);
    if (r !== undefined) return r;
    r = text;
    if (HANGUL.test(r)) r = korean(r);
    if (KANA.test(r)) r = japanese(r);
    if (pinyin && HAN.test(r)) r = pinyin(r, { toneType: "none", type: "string", nonZh: "consecutive" });
    if (CYRILLIC.test(r)) r = cyrillic(r);
    if (GREEK.test(r)) r = greek(r);
    r = r.replace(/\s+/g, " ").trim();
    cache.set(text, r);
    return r;
  };
}

/**
 * A romanizer for these lyrics, or null when they are already in Latin
 * letters. Chinese characters get pinyin unless the song is Japanese
 * (kana somewhere), where they are kanji with readings we can't know.
 */
export async function loadRomanizer(texts: string[]): Promise<Romanizer | null> {
  const all = texts.join("\n");
  if (!needsRomanization(all)) return null;
  let pinyin: Pinyin | null = null;
  if (HAN.test(all) && !KANA.test(all)) {
    try {
      pinyin = (await import("pinyin-pro")).pinyin as unknown as Pinyin;
    } catch {
      /* dictionary unavailable: leave Chinese as is */
    }
  }
  return build(pinyin);
}

// ------------------------------------------------------------- settings

const KEY = "openkaraoke.phonetic.v1";

export const usePhonetic = create<{ on: boolean; toggle: () => void }>((set, get) => ({
  on: localStorage.getItem(KEY) !== "0",
  toggle: () => {
    const on = !get().on;
    set({ on });
    try {
      localStorage.setItem(KEY, on ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  },
}));

/** The romanizer for a song's lyrics while phonetic lyrics are on. */
export function useRomanizer(texts: string[] | null): Romanizer | null {
  const on = usePhonetic((s) => s.on);
  const [fn, setFn] = useState<Romanizer | null>(null);
  useEffect(() => {
    setFn(null);
    if (!texts?.length) return;
    let live = true;
    void loadRomanizer(texts).then((f) => live && setFn(() => f));
    return () => {
      live = false;
    };
  }, [texts]);
  return on ? fn : null;
}
