<div align="center">

<img src="docs/screenshots/banner-92906ff.jpg" alt="Open Karaoke: open-source karaoke with real-time autotune" width="100%" />

# Open Karaoke

**Sing anything. Sound incredible.**

Free, open-source karaoke for your computer. Search any song, press start, and sing over the instrumental with synced lyrics and a real-time autotune.

[![Install](https://img.shields.io/badge/⬇_Install-Open_Karaoke-ff3d7f?style=for-the-badge)](#-install)

[![Latest release](https://img.shields.io/github/v/release/osmanahmadxai/open-karaoke?color=c13cf0&label=release)](https://github.com/osmanahmadxai/open-karaoke/releases/latest)
[![Build](https://img.shields.io/github/actions/workflow/status/osmanahmadxai/open-karaoke/release.yml?label=build)](https://github.com/osmanahmadxai/open-karaoke/actions)
[![License: MIT](https://img.shields.io/badge/license-MIT-7c3aed)](LICENSE)
![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-555)
![Built with](https://img.shields.io/badge/built%20with-Rust%20%2B%20Tauri%20%2B%20React-orange)

[Install](#-install) · [Features](#-features) · [SingStar mics](#-singstar-mics--two-players) · [Team battle](#-team-battle) · [Screenshots](#-screenshots) · [How it works](#-how-it-works) · [Build from source](#-build-from-source) · [FAQ](#-faq)

</div>

---

## ✨ Why Open Karaoke?

Most karaoke apps are subscription services with a limited catalogue, and the free ones mostly play a lyric video. Open Karaoke takes a different approach:

- 🔎 **Any song, one click.** An on-device AI pulls the vocals out of the original recording, so you sing over the real instrumental with lyrics that line up perfectly.
- 🎤 **Real autotune, live.** Written from scratch in Rust, it corrects your pitch with a round-trip delay of about 10 ms plus your audio buffer.
- 🧪 **A Voice Lab.** Build and save your sound before you sing.
- 🎮 **Bring your SingStar mics.** Plug in the PlayStation SingStar USB adapter: the blue and red mics each get their own voice, autotune and score.
- 🆚 **Team battles.** Blue team vs red team, with automatic rounds, a fair singing order and an "All Along" round where whole teams sing together.
- 🌐 **Nothing to set up.** No account, no API keys, no plugins. All you need is an internet connection.
- 💸 **Free and open source** under the MIT license.

## ⬇ Install

Install with one command. It downloads the latest version, installs it and opens it, with no "unverified developer" warnings.

**macOS:** open **Terminal** (⌘ Space → "Terminal") and run:

```bash
curl -fsSL https://osmanahmadxai.github.io/open-karaoke/install.sh | bash
```

**Windows:** open **PowerShell** (Windows key → "PowerShell") and run:

```powershell
irm https://raw.githubusercontent.com/osmanahmadxai/open-karaoke/main/docs/install.ps1 | iex
```

**Linux:** in a terminal, run the same command as macOS. Open Karaoke is added to your app menu.

Run the same command again any time to update to the newest version. The installers are short, readable scripts: [install.sh](docs/install.sh) · [install.ps1](docs/install.ps1).

<sub>Why a command instead of a download button? macOS and Windows warn about any app downloaded through a browser unless it's signed with a paid developer certificate. Installing from the command line avoids that while keeping the project free. On first launch Open Karaoke downloads what it needs, once (about 190 MB): <a href="https://github.com/yt-dlp/yt-dlp">yt-dlp</a>, <a href="https://deno.com">Deno</a> and the AI vocal-separation model.</sub>

### System requirements

| | Minimum | Recommended |
|---|---|---|
| OS | macOS 11, Windows 10 (64-bit), or 64-bit Linux from 2024 or newer (glibc 2.39+: Ubuntu 24.04, Fedora 40, Debian 13…) | Latest version |
| Memory | 8 GB RAM | 16 GB RAM |
| CPU | Any 64-bit dual-core from the last ~8 years | 4+ cores (separation runs 5–15× faster than real time) |
| Disk | ~300 MB, plus up to 6 GB of cache (cleaned automatically) | SSD |
| Audio | Any microphone and speakers | Headphones and a USB microphone, or the SingStar USB mics for two players |

<sub>On **Intel Macs** everything works except AI separation, because ONNX Runtime doesn't ship for that platform yet; songs use the basic vocal remover instead. Every Apple Silicon Mac (M1 and newer) gets the full AI.</sub>

## 🖼 Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/home-3aab3d1.jpg" alt="Home screen" /><p align="center"><b>Start anywhere.</b> Search any song or jump into the Voice Lab.</p></td>
    <td width="50%"><img src="docs/screenshots/search-a10e8db.jpg" alt="Search results" /><p align="center"><b>Instant search</b> across a catalogue of millions of tracks.</p></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/stage-11461b3.jpg" alt="Singing on stage" /><p align="center"><b>On stage.</b> Word-by-word lyrics, your raw voice against the tuned voice on a live pitch graph, a tuner, and scoring.</p></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/voice-lab-1774914.jpg" alt="Voice Lab" /><p align="center"><b>Voice Lab.</b> Record a take, loop it, switch A/B to compare, and shape your sound over a key drone.</p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/song-panel-c092cf9.jpg" alt="Song controls" /><p align="center"><b>Make the song yours.</b> Change the key and tempo, nudge lyric timing, and pick which recording to separate.</p></td>
    <td width="50%"><img src="docs/screenshots/voice-panel-bacf180.jpg" alt="Vocal effects" /><p align="center"><b>Studio vocal chain.</b> Gate, EQ, de-esser, compressor, echo and reverb.</p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/separating-6488979.jpg" alt="AI vocal separation" /><p align="center"><b>Separated on your computer.</b> The AI pulls the vocals out of the original recording. You can start after 30 s; the rest finishes while you sing.</p></td>
    <td width="50%"><img src="docs/screenshots/score-eab6731.jpg" alt="Score" /><p align="center"><b>Get graded</b> on pitch accuracy, with points and streaks.</p></td>
  </tr>
</table>

<sub>Screenshots use demo data with placeholder artwork. The lyrics shown are from "Jingle Bells" (James Lord Pierpont, 1857), which is in the public domain. In the app, lyrics for any song load live from LRCLIB.</sub>

## 🎛 Features

### 🎵 Songs & lyrics
- **Search anything.** The catalogue comes from the iTunes Search API, with Deezer as a fallback.
- **AI vocal separation, on your computer.** Open Karaoke finds the original recording on YouTube and splits it into instrumental and vocals with [UVR](https://github.com/Anjok07/ultimatevocalremovergui)'s MDX-Net *Inst HQ 3* model, running locally on [ONNX Runtime](https://onnxruntime.ai). Nothing is uploaded, and it works for any song, even ones nobody has made a karaoke version of.
- **Sing within seconds.** Separation streams: once the first 30 s are ready you can start, and the rest finishes while you sing (5–15× faster than real time on typical machines). On slower computers it waits for a bigger head start so you never catch up. Finished songs are cached, so next time they start instantly.
- **Lyrics in perfect sync.** The instrumental is cut from the same recording the lyrics are timed to, so they line up by construction. You can fine-tune with `[` / `]`.
- **Pick the recording.** The **Song** tab lists every version found. Choose another if the first has a long intro or is a live cut. A basic centre-channel vocal remover is there as an instant fallback.
- **Time-synced lyrics** from [LRCLIB](https://lrclib.net), with a smooth word-by-word wipe, countdown dots before each verse, and support for word-timed ("enhanced") LRC.
- **UltraStar song files (optional).** Sign in with a free [USDB](https://usdb.animux.de) account in **Audio setup** and songs that have an UltraStar file get syllable-timed lyrics and the exact note of every syllable. The file is lined up automatically with the recording being played (first against the LRCLIB timings, then against the melody heard in the separated vocals). Your login stays on your computer and is only sent to USDB.
- **Phonetic lyrics.** Korean, Japanese kana, Chinese (pinyin), Russian/Ukrainian and Greek lyrics can be shown in Latin letters under each line, written the way they are sung.
- **Ready before you sing.** While you're on the main page, songs in *Sung recently* that aren't separated yet are prepared in the background, one at a time, so they start instantly. All background work pauses while someone is singing.
- **Guide vocal.** Mix in the *isolated* original singer, with no instruments, while you learn a song.
- **Key & tempo change.** Shift the music ±6 semitones or play it at 70–130 % speed using [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/). The autotune key follows automatically.

### 🎤 Real-time autotune
| Control | What it does |
|---|---|
| **Key & scale** | Detected automatically for every song, or chosen from 12 scales: major, minor, harmonic/melodic minor, modes, pentatonics, blues, chromatic |
| **Retune speed** | From *instant* (the classic hard-tune effect) to slow and natural |
| **Humanize** | Loosens correction on sustained notes so long notes keep their life |
| **Flex-tune** | Leaves small expressive deviations alone and only fixes real misses |
| **Amount** | How far toward the note your voice is pulled |
| **Vibrato** | Adds synthetic vibrato that fades in on held notes, with depth and rate controls |
| **Pitch & formant** | Independent pitch shift and formant shift, from chipmunk to monster |
| **Harmonizer** | Two extra voices at diatonic intervals (3rds, 4ths, 5ths, 6ths, octaves), always in key, with stereo spread |
| **Doubler** | Two detuned, delayed copies for a thick, stacked vocal |
| **Presets** | Natural, Pop polish, Hard tune, Choir, Diva, Chipmunk, Monster, plus your own |
| **Pitch correction off** | One switch bypasses the whole pitch section (correction, shift, vibrato, harmonies) with a click-free crossfade, for your natural voice |

### 🧪 Voice Lab
- Test your sound **before** choosing a song: sing live and watch the pitch graph.
- **Record a take** (up to 30 s), then **loop it while you tweak**. Every change is heard immediately on the same take.
- **A/B switch** between *with my settings* and *original*.
- **Key drone:** a soft chord in your chosen key to sing against.
- Save combinations to **My presets** and use them in any song. Export the processed take as a WAV.

### 🎚 Vocal channel strip
Noise gate (with hold) · low-cut · three-band EQ (warmth, presence, air) · split-band de-esser · one-knob compressor · stereo ping-pong echo · Freeverb-style reverb with pre-delay. Presets: Dry, Studio, Arena, Club echo, Radio.

### 🏆 Performance
- **Melody note bars.** The original vocal line is pitch-tracked from the separated vocals (or read from the UltraStar file) and drawn as note bars scrolling toward a "now" line, so you see what's coming. Bars fill in gold where you hit the note.
- **Live pitch graph** with scale-note lanes and a tuner readout.
- **Melody-guided scoring:** how much of the melody you sang on pitch (within half a semitone, in any octave), with points, streaks and a grade at the end of the song. Songs without a melody fall back to in-key accuracy.
- **Recording** of the full mix to 24-bit WAV in `Music/Open Karaoke`, with automatic latency compensation so your voice lines up with the music.
- **Fullscreen stage mode** for parties.

### 🎮 SingStar mics & two players
Open Karaoke works with the **PlayStation SingStar USB microphones** (the adapter shows up as `USBMIC`). Plug the adapter in, pick it under **Audio setup → Microphone**, and it is recognised automatically: the left channel is the **blue mic** and the right channel is the **red mic**.

- **One singer, two mics.** By default (**Mic channel → Auto**) the app follows whichever mic is being sung into. It only switches when the other mic is clearly louder (6 dB) for a moment, with a short crossfade, so breaths and speaker bleed don't flip it, and the idle mic doesn't add its room noise to your voice. You can also lock it to the blue mic or the red mic, or mix both. Audio setup shows which mic it is hearing right now. This works for any multi-channel microphone, not only SingStar.
- **Two singers, two voices.** In a team battle (two-player mode) each mic gets **its own vocal chain**: its own pitch tracking, autotune, effects and score. The pitch graph draws one line per singer in their team colour, and each singer fills their own half of the melody bars.
- **Any mic for any team.** Under **Audio setup → Team battle**, pick each team's mic from a list. Every input device is listed, and the SingStar adapter shows up as two entries, its blue mic and its red mic. Two separate USB mics work too: each device runs on its own clock with its own jitter buffer. Left on *Automatic*, the blue and red mics of the SingStar adapter go to the blue and red teams.
- **Crackle-free on cheap USB mics.** The mic and the speakers run on different clocks and block sizes, and adapters like SingStar's drift a few hundred ppm off nominal. A drift-compensating jitter buffer keeps the smallest safe backlog and absorbs the drift by reading imperceptibly faster or slower (Hermite interpolation) instead of dropping samples, and recordings stay aligned.

If both teams end up on the same mic (for example a single one-channel microphone), both singers share one voice and one score: the Teams page and the start of a battle warn you.

### 🆚 Team battle
Click **Teams** on the main page for a party game: **blue team vs red team**.

1. **Add players** to each team (names are remembered between sessions).
2. Press **Launch karaoke.** Each round draws one singer per team and a random song from *Sung recently* (only songs with lyrics). Blue sings on the blue mic, red on the red mic.
3. A **countdown** shows the match-up while the song loads (longer if it still has to be separated), then the song starts by itself.
4. At the end, the **duel card** shows both scores. The best score wins **1 point** for their team (equal scores are a tie). After 5 seconds the next round starts automatically.

**Fair turns.** Each team sings from its own shuffled queue, so everyone sings once before anyone sings twice, and a new cycle never opens with whoever closed the last one. Songs aren't repeated within a competition until every recent song has been sung.

**All Along.** Once every player of both teams has had their turn, the next round is **All Along**: each *whole team* sings together on its mic, for **3 points**. Then a fresh cycle of solo turns begins. A battle never opens with All Along; it comes right after the next duel.

The Teams page shows each team's points, who has already had their turn, how far the cycle is from All Along, and how many recent songs are still unsung. **Reset points** starts a fresh competition.

### ⌨️ Keyboard shortcuts
| Key | Action | | Key | Action |
|---|---|---|---|---|
| `Space` | Play / pause | | `F` | Fullscreen |
| `←` `→` | Seek ±5 s | | `Tab` | Show / hide controls |
| `[` `]` | Lyrics earlier / later | | `Esc` | Back |

## 🧠 How it works

```mermaid
flowchart LR
    subgraph UI["React + TypeScript UI"]
        S[Search] --> ST[Stage: lyrics, melody bars, score]
        T[Team battle] --> ST
        VL[Voice Lab]
    end
    subgraph Core["Rust core"]
        M[iTunes / Deezer<br/>LRCLIB / USDB]
        Y[yt-dlp + Deno<br/>original recording] --> D[Decode<br/>Symphonia + rubato]
        D --> AI[AI separation<br/>MDX-Net on ONNX Runtime]
        AI --> A[Key detection]
        AI --> R[Melody tracking]
        AI --> X[Key / tempo<br/>Signalsmith]
        X --> O((Output))
        MIC((Mic<br/>blue / red)) --> P[Channel picker]
        P --> C[Vocal chain]
        P --> C2[2nd vocal chain<br/>two players]
        C --> J[Jitter buffer]
        C2 --> J
        J --> O
    end
    UI <-- "Tauri IPC + 30 fps ticks" --> Core
```

**The vocal chain** runs on the audio thread and never locks or allocates memory there:

```
mic → low-cut → gate → McLeod pitch detector (every 4 ms)
                         ↓
           autotune controller (scale snap · hysteresis · retune · humanize · flex · vibrato)
                         ↓
    TD-PSOLA voices: lead · harmony A · harmony B · doubler L/R   (formant-preserving)
                         ↓
         EQ → de-esser → compressor → ping-pong echo → reverb → output / recorder
```

- **Pitch detection** uses the McLeod Pitch Method with FFT autocorrelation, from 65 Hz to 1.2 kHz, accurate to under 5 cents in tests.
- **Pitch shifting** uses pitch-synchronous overlap-add (TD-PSOLA). Grains are taken one pitch period apart, so the spectral envelope of your voice is preserved: you sound corrected, not like a chipmunk. Formant shifting resamples the grains independently of pitch.
- **Key detection** compares a whole-song chromagram with the Krumhansl–Kessler key profiles.
- **Melody extraction** pitch-tracks the separated vocal as it streams in and turns the contour into note bars. The score compares each singer's pitch with the note sounding at that moment, allowing for the delay between hearing and singing.
- **Multi-channel mics** go through a channel picker before the chain: with one player it follows the loudest mic (with hysteresis and a crossfade); with two players the channels are split into two independent vocal chains, mixed at the output.
- **Vocal separation** runs the MDX-Net model on overlapping 6-second chunks of the song's spectrogram (a PyTorch-compatible STFT written in Rust), keeping each chunk's clean centre. Finished chunks stream into a lock-free buffer that the audio thread plays from while the rest is still being separated.

**Why Rust and not a browser audio stack?** You hear your own voice through the app. A browser audio stack typically adds 30–50 ms of round-trip delay, which is enough to throw off your timing. Native audio through [cpal](https://github.com/RustAudio/cpal), plus a lock-free design, keeps that delay low.

## 🛠 Build from source

**Requirements:** [Rust](https://rustup.rs) (stable), Node.js 20+, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS. On Linux you also need `libasound2-dev` and `libclang-dev`.

```bash
git clone https://github.com/osmanahmadxai/open-karaoke.git
cd open-karaoke
npm install
npm run app        # run in development mode with hot reload
npm run dist       # build installers for your OS → src-tauri/target/release/bundle/
```

Run the DSP test suite:

```bash
cd src-tauri && cargo test
```

Diagnostic tools for microphones and melody tracking:

```bash
cd src-tauri
cargo run --example mic_probe -- usbmic 12 out.wav     # formats, callback sizes, real sample rate, per-channel level / noise / clipping / cross-talk
cargo run --example reference_check -- ID.vocals.wav   # melody notes extracted from a separated vocal stem
```

<details>
<summary><b>Project structure</b></summary>

```
src/                    React + TypeScript UI
  components/           Stage, Lyrics, PitchGraph, VoiceLab, Panels, Search, Teams, …
  lib/                  API bindings, store, LRC parser, source ranking, presets
  lib/teams.ts          team battle: players, turn order, rounds, All Along, points
  lib/melody.ts         melody in use and per-singer scoring
  lib/ultrastar.ts      UltraStar file parsing and alignment
  lib/romanize.ts       phonetic lyrics
  lib/prepare.ts        background separation of recent songs
src-tauri/src/
  audio/engine.rs       cpal I/O, lock-free rings, recorder, Voice Lab takes, drone
  audio/chain.rs        complete vocal chain and autotune controller
  audio/channels.rs     multi-channel mics (SingStar blue / red): auto pick, split for two players
  audio/jitter.rs       drift-compensating mic → speaker buffer
  audio/reference.rs    melody extraction from the separated vocal
  audio/pitch.rs        McLeod pitch detector
  audio/psola.rs        TD-PSOLA pitch/formant shifter
  audio/separate.rs     AI vocal separation (MDX-Net, STFT, streaming buffer)
  audio/analysis.rs     key detection, basic vocal remover
  audio/stretch.rs      key/tempo change (Signalsmith Stretch)
  audio/decode.rs       Symphonia decoding + rubato resampling
  youtube.rs            search & download through yt-dlp
  meta.rs               iTunes/Deezer search, LRCLIB lyrics
  usdb.rs               UltraStar song files from USDB
  tools.rs              first-run install of yt-dlp, Deno and the AI model (SHA-256 verified)
docs/                   download page (GitHub Pages) and screenshots
```
</details>

<details>
<summary><b>Releasing a new version</b></summary>

1. Bump `version` in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `package.json`.
2. Tag and push:
   ```bash
   git tag v0.2.0 && git push origin v0.2.0
   ```
3. GitHub Actions builds macOS (universal), Windows and Linux installers, publishes the release, and attaches files with fixed names so that the [download page](https://osmanahmadxai.github.io/open-karaoke/) always serves the newest version.
</details>

## ❓ FAQ

<details>
<summary><b>Do I need headphones?</b></summary>

They're strongly recommended. With speakers, the microphone picks up the music and your own processed voice, which can cause echo or feedback. If you sing through speakers, turn off **Mix → Hear myself**.
</details>

<details>
<summary><b>I hear a delay on my voice.</b></summary>

Open **Audio setup** (the sliders icon) and lower the buffer size to 128 or 64. Wired headphones also help: Bluetooth adds 100–200 ms of delay that no app can remove.
</details>

<details>
<summary><b>The lyrics are a little early or late.</b></summary>

They should line up on their own, because the music is separated from the same recording the lyrics are timed to. If a lyrics file itself is slightly off, press `[` or `]` while singing to nudge it in 0.1 s steps. If it's way off, the chosen recording may be a different edit (a music video with an intro, for example): pick another in the **Song** tab.
</details>

<details>
<summary><b>I can still hear some of the original vocals.</b></summary>

AI separation is very good but not perfect. Faint traces can remain on heavily processed vocals, especially reverb tails and backing harmonies. Turn up the instrumental and your own voice in **Mix**, or try another recording of the song in the **Song** tab.
</details>

<details>
<summary><b>Will the AI separation work on my computer?</b></summary>

It runs on any 64-bit Mac, Windows or Linux PC with 8 GB of RAM. While a song is being separated it briefly uses about 4 GB of memory, so close heavy apps on 8 GB machines. Speed depends on the processor: a recent laptop separates a 4-minute song in under a minute, and older ones take a few minutes. You can start singing long before it finishes either way.
</details>

<details>
<summary><b>macOS or Windows says the app can't be verified.</b></summary>

That happens when the app was downloaded through a web browser. Install it with the one-line command in [Install](#-install) instead: it fetches the same app without the browser's "from the internet" flag, so there's no warning.
</details>

<details>
<summary><b>Can I use my PlayStation SingStar microphones?</b></summary>

Yes. Plug in the SingStar USB adapter and select it (`USBMIC`) under **Audio setup → Microphone**. With one singer, **Mic channel → Auto** follows whichever mic is being sung into. For two singers, start a **Team battle**: the blue and red mics each get their own voice and score. If the Teams page says the adapter is open as a single channel, press **Reconnect** in Audio setup.
</details>

<details>
<summary><b>I hear crackles with a USB microphone.</b></summary>

Raise the buffer size in **Audio setup** to 256 or 512. If that doesn't help, `cargo run --example mic_probe` (see [Build from source](#-build-from-source)) reports the mic's real sample rate, callback sizes and clipping.
</details>

<details>
<summary><b>Where are my recordings?</b></summary>

In `Music/Open Karaoke` inside your home folder. The folder button in the Voice Lab opens it.
</details>

## 🗺 Roadmap

- [x] Melody-guided scoring (compare against the original vocal line, not only the key)
- [x] Two microphones (SingStar blue / red), each with its own voice and score
- [x] Team battle party mode
- [ ] GPU acceleration for separation (CoreML / DirectML)
- [ ] Playlists and a party queue
- [ ] Interface translations
- [ ] Signed and notarized builds

Ideas and pull requests are welcome. Open an [issue](https://github.com/osmanahmadxai/open-karaoke/issues) to discuss bigger changes.

## 🤝 Contributing

1. Fork the repo and create a branch.
2. `npm install && npm run app` to start developing.
3. Keep the audio thread real-time safe: no locks, allocation or I/O in callbacks.
4. Run `cargo test` and `npx tsc --noEmit` before opening a PR.

## 🙏 Acknowledgements

Open Karaoke stands on the shoulders of great open-source projects and free services:
[Tauri](https://tauri.app) · [cpal](https://github.com/RustAudio/cpal) · [Symphonia](https://github.com/pdeljanov/Symphonia) · [rubato](https://github.com/HEnquist/rubato) · [RustFFT](https://github.com/ejmahler/RustFFT) · [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) · [Ultimate Vocal Remover](https://github.com/Anjok07/ultimatevocalremovergui) & the MDX-Net model authors · [ONNX Runtime](https://onnxruntime.ai) · [yt-dlp](https://github.com/yt-dlp/yt-dlp) · [Deno](https://deno.com) · [LRCLIB](https://lrclib.net) · [USDB](https://usdb.animux.de) & the UltraStar community · [iTunes Search API](https://performance-partners.apple.com/search-api) · [Deezer API](https://developers.deezer.com) · [React](https://react.dev) · [Zustand](https://github.com/pmndrs/zustand)

## ⚖️ Legal

Open Karaoke is a player. It fetches audio and lyrics on the user's request from third-party services and does not host or redistribute any content. You are responsible for following the terms of service of those platforms and the copyright laws in your country. Recordings you make are for personal use.

## 📄 License

[MIT](LICENSE) © 2026 Open Karaoke contributors
