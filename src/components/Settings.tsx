import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { api, errorText, type DeviceList } from "../lib/api";
import { syncAllParams, useStore } from "../lib/store";
import { Select } from "./Controls";

const BUFFERS = [
  { label: "64 samples (lowest latency)", value: 64 },
  { label: "128 samples", value: 128 },
  { label: "256 samples (recommended)", value: 256 },
  { label: "512 samples", value: 512 },
  { label: "1024 samples (safest)", value: 1024 },
];

export async function openAudio() {
  const { audioPrefs, toast } = useStore.getState();
  try {
    const status = await api.audioOpen(audioPrefs.input, audioPrefs.output, audioPrefs.buffer);
    useStore.setState({ audio: status });
    syncAllParams();
    if (status.inputError) toast(`Microphone unavailable: ${status.inputError}`, "error");
    return status;
  } catch (e) {
    toast(`Audio device error: ${errorText(e)}`, "error");
    return null;
  }
}

/** The SingStar USB adapter reports itself as "USBMIC". */
export const isSingStar = (name: string | null | undefined) => !!name && /usbmic|singstar/i.test(name);

/** Display name of an input channel (SingStar: left = blue, right = red). */
export function channelName(ch: number, input: string | null | undefined) {
  if (isSingStar(input)) return ch === 0 ? "Blue mic" : ch === 1 ? "Red mic" : `Channel ${ch + 1}`;
  return ch === 0 ? "Left" : ch === 1 ? "Right" : `Channel ${ch + 1}`;
}

function MicChannel({ input, channels }: { input: string | null; channels: number }) {
  const mode = useStore((s) => Math.round(s.params.mic_channel ?? 0));
  const active = useStore((s) => s.micChannel);
  const mic = useStore((s) => s.mic);
  const setParam = useStore((s) => s.setParam);
  const singstar = isSingStar(input);
  const options = [
    { label: "Auto: follow whoever is singing", value: 0 },
    { label: `${channelName(0, input)}${singstar ? " (left)" : " channel"} only`, value: 1 },
    { label: `${channelName(1, input)}${singstar ? " (right)" : " channel"} only`, value: 2 },
    { label: `Mix all ${channels} channels`, value: 3 },
  ];
  return (
    <>
      <label>Mic channel</label>
      <Select value={mode} options={options} onChange={(v) => setParam("mic_channel", v)} />
      <p className="help">
        {singstar
          ? "SingStar adapter: each mic has its own channel. Auto uses the mic being sung into, so the other one doesn't add noise."
          : "This microphone has several channels. Auto uses the loudest one."}
        {mode === 0 && mic > 0.02 && (
          <>
            {" "}
            Now hearing: <b>{channelName(active, input)}</b>.
          </>
        )}
      </p>
    </>
  );
}

/** USDB account: UltraStar files give syllable-timed lyrics and exact notes. */
function UsdbAccount() {
  const toast = useStore((s) => s.toast);
  const [account, setAccount] = useState<string | null | undefined>(undefined);
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.usdbAccount().then(setAccount).catch(() => setAccount(null));
  }, []);

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const name = await api.usdbSignIn(user, pass);
      setAccount(name);
      setPass("");
      toast("Signed in to USDB. Songs you open now use UltraStar files when one exists.", "success");
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  return (
    <>
      <label>UltraStar song files (USDB)</label>
      {account === undefined ? null : account ? (
        <div className="usdb-row">
          <span>
            Signed in as <b>{account}</b>
          </span>
          <button
            className="btn small"
            onClick={async () => {
              await api.usdbSignOut().catch(() => {});
              setAccount(null);
            }}
          >
            Sign out
          </button>
        </div>
      ) : (
        <form
          className="usdb-row"
          onSubmit={(e) => {
            e.preventDefault();
            void signIn();
          }}
        >
          <input placeholder="User name" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" spellCheck={false} />
          <input placeholder="Password" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="current-password" />
          <button className="btn small primary" type="submit" disabled={busy || !user.trim() || !pass}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
      )}
      {error && <p className="help err">{error}</p>}
      <p className="help">
        Community song files with every syllable timed and the exact note to sing, for SingStar-style note bars and scoring. Needs a free account
        on{" "}
        <button className="link" onClick={() => void openUrl("https://usdb.animux.de")}>
          usdb.animux.de
        </button>
        . Your login stays on this computer and is only sent to USDB. Song files are written by fans, so check the rules for your country.
      </p>
    </>
  );
}

export function Settings() {
  const open = useStore((s) => s.settingsOpen);
  const prefs = useStore((s) => s.audioPrefs);
  const audio = useStore((s) => s.audio);
  const set = useStore((s) => s.set);
  const [devices, setDevices] = useState<DeviceList | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) api.audioDevices().then(setDevices).catch(() => setDevices(null));
  }, [open]);

  if (!open) return null;

  const apply = async (p: Partial<typeof prefs>) => {
    set({ audioPrefs: { ...prefs, ...p } });
    setBusy(true);
    await openAudio();
    setBusy(false);
  };

  const opt = (list: string[] | undefined, def: string | null | undefined) => [
    { label: `System default${def ? ` (${def})` : ""}`, value: "" },
    ...(list ?? []).map((d) => ({ label: d, value: d })),
  ];

  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && set({ settingsOpen: false })}>
      <div className="modal">
        <h3>Audio setup</h3>
        <div className="sub">Headphones give the best experience: no feedback, and you hear the autotune exactly as recorded.</div>

        <label>Microphone</label>
        <Select value={prefs.input ?? ""} options={opt(devices?.inputs, devices?.defaultInput)} onChange={(v) => apply({ input: v || null })} />

        {audio && !audio.inputError && audio.inputChannels >= 2 && <MicChannel input={audio.input} channels={audio.inputChannels} />}

        <label>Output</label>
        <Select value={prefs.output ?? ""} options={opt(devices?.outputs, devices?.defaultOutput)} onChange={(v) => apply({ output: v || null })} />

        <label>Buffer size</label>
        <Select value={prefs.buffer ?? 256} options={BUFFERS} onChange={(v) => apply({ buffer: v })} />
        <p className="help">Smaller buffers reduce the delay between singing and hearing yourself. Raise it if you hear crackles.</p>

        {audio && (
          <div className="status-box">
            <span>Output</span>
            <b>{audio.output}</b>
            <span>Microphone</span>
            <b className={audio.inputError ? "err" : ""}>{audio.inputError ?? audio.input ?? "None"}</b>
            <span>Sample rate</span>
            <b>{(audio.sampleRate / 1000).toFixed(1)} kHz</b>
            <span>Voice latency</span>
            <b>≈ {Math.round(audio.latencyMs)} ms</b>
          </div>
        )}

        <UsdbAccount />

        <div className="row" style={{ justifyContent: "flex-end", marginTop: 20 }}>
          <button className="btn" disabled={busy} onClick={() => apply({})}>
            Reconnect
          </button>
          <button className="btn primary" onClick={() => set({ settingsOpen: false })}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
