//! Real-time audio I/O.
//!
//! The microphone is processed inside the input callback and handed to the
//! output callback through a lock-free ring; the output callback mixes it
//! with the backing track. Nothing on either audio thread locks or allocates
//! in the steady state. cpal streams are not `Send` on every platform, so a
//! dedicated host thread owns them and rebuilds them on device changes.
//!
//! Several input devices can be open at once (the solo mic plus each team's
//! mic in a team battle). Each has its own stream, its own clock and its own
//! ring + jitter buffer into the output; one device can serve both teams
//! (the SingStar adapter: one channel each).

use super::chain::{PitchFrame, VocalChain};
use super::fx::Limiter;
use super::params::{AtomicF32, Flags, Params};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};
use crossbeam_channel::{bounded, Receiver, Sender};
use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::thread;

/// Interleaved stereo samples: complete, or still being produced by the
/// vocal separator while playback has already started.
#[derive(Clone)]
pub enum Buf {
    Full(Arc<Vec<f32>>),
    Growing(Arc<super::separate::Growing>),
}

impl Buf {
    /// Samples that can be played right now.
    #[inline]
    pub fn ready(&self) -> &[f32] {
        match self {
            Buf::Full(v) => v,
            Buf::Growing(g) => g.ready_slice(),
        }
    }

    pub fn total_samples(&self) -> usize {
        match self {
            Buf::Full(v) => v.len(),
            Buf::Growing(g) => g.capacity(),
        }
    }
}

/// A backing track ready for playback at the engine sample rate.
pub struct Track {
    pub audio: Buf,
    /// Optional vocal guide (the isolated original singer).
    pub guide: Option<Buf>,
    /// `track_frame = guide_frame + guide_offset`.
    pub guide_offset: i64,
}

impl Track {
    pub fn frames(&self) -> u64 {
        (self.audio.total_samples() / 2) as u64
    }

    /// Frames playable now (less than `frames()` while still separating).
    pub fn ready_frames(&self) -> u64 {
        (self.audio.ready().len() / 2) as u64
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct StampedFrame {
    pub frame: PitchFrame,
    /// Song position (frames) when the frame was analysed.
    pub pos: u64,
    /// Which singer: 0 = main / blue mic, 1 = red mic in two-player mode.
    pub ch: u8,
}

enum Cmd {
    SetTrack(Option<Arc<Track>>, u64),
    Seek(u64),
    Recorder(Option<HeapProd<f32>>),
}

/// Voice Lab commands for the input thread.
enum LabCmd {
    /// Start capturing the raw mic into this (pre-allocated) buffer.
    Record(Vec<f32>),
    /// Stop capturing and send the buffer back.
    StopRecord,
    /// Feed a recorded take through the vocal chain instead of the mic.
    Play(Arc<Vec<f32>>, bool),
    StopPlay,
}

pub const LAB_IDLE: u32 = 0;
pub const LAB_RECORDING: u32 = 1;
pub const LAB_PLAYING: u32 = 2;
/// Longest Voice Lab take, seconds.
pub const LAB_MAX_SECONDS: usize = 30;

pub struct Shared {
    pub params: Params,
    pub flags: Flags,
    pub position: AtomicU64,
    pub length: AtomicU64,
    pub sample_rate: AtomicU32,
    pub mic_peak: AtomicF32,
    pub out_peak: AtomicF32,
    pub out_latency: AtomicF32,
    pub in_latency: AtomicF32,
    pub chain_latency: AtomicU32,
    pub ended: AtomicBool,
    /// Playback caught up with the vocal separator and is waiting for audio.
    pub buffering: AtomicBool,
    pub input_ok: AtomicBool,
    /// Channel the auto mic picker is following (0 = left / blue).
    pub mic_channel: AtomicU32,
    pub stream_error: Mutex<Option<String>>,
    pub lab_state: AtomicU32,
    pub lab_pos: AtomicU64,
    pub lab_len: AtomicU64,
    /// A/B: hear the take unprocessed.
    pub lab_bypass: AtomicBool,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeviceList {
    pub inputs: Vec<String>,
    /// Channels each input delivers, in the order of `inputs` (SingStar: 2).
    pub input_channels: Vec<u16>,
    pub outputs: Vec<String>,
    pub default_input: Option<String>,
    pub default_output: Option<String>,
}

/// A team's microphone: an input device, and which of its channels.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MicRef {
    pub device: String,
    /// Channel of the device (SingStar: 0 = blue, 1 = red); -1 = all, mixed.
    pub channel: i32,
}

/// The microphone a team ended up with.
#[derive(Clone, Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlayerMic {
    pub device: Option<String>,
    pub channel: i32,
    /// Chosen automatically (no team mic set in Audio setup).
    pub auto: bool,
    pub error: Option<String>,
}

#[derive(Clone, Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatus {
    pub sample_rate: u32,
    pub output: String,
    pub input: Option<String>,
    pub input_error: Option<String>,
    /// Channels the microphone delivers (2 for the SingStar adapter).
    pub input_channels: u16,
    /// Team mics for two-player mode: blue, red.
    pub players: Vec<PlayerMic>,
    pub buffer: Option<u32>,
    pub latency_ms: f32,
}

#[derive(Clone, Default)]
pub struct DeviceChoice {
    pub input: Option<String>,
    pub output: Option<String>,
    pub buffer: Option<u32>,
    /// Blue and red team mics; `None` = automatic (the solo mic's channels).
    pub players: [Option<MicRef>; 2],
}

struct OpenReq {
    choice: DeviceChoice,
    reply: Sender<Result<AudioStatus, String>>,
}

pub struct Engine {
    pub shared: Arc<Shared>,
    cmd_tx: Sender<Cmd>,
    cmd_rx: Receiver<Cmd>,
    host_tx: Sender<OpenReq>,
    garbage_tx: Sender<Arc<Track>>,
    lab_tx: Sender<LabCmd>,
    lab_rx: Receiver<LabCmd>,
    take_tx: Sender<Vec<f32>>,
    take_rx: Receiver<Vec<f32>>,
    buf_garbage_tx: Sender<Arc<Vec<f32>>>,
    take: Mutex<Option<Arc<Vec<f32>>>>,
    current: Mutex<Option<Arc<Track>>>,
    /// Pitch frames, one ring per open input device.
    pub frames: Mutex<Vec<HeapCons<StampedFrame>>>,
    recorder: Mutex<Option<(PathBuf, thread::JoinHandle<Result<(), String>>)>>,
    status: Mutex<AudioStatus>,
}

/// The SingStar USB adapter reports itself as "USBMIC" (same test as the UI).
fn is_singstar(name: &str) -> bool {
    let n = name.to_lowercase();
    n.contains("usbmic") || n.contains("singstar")
}

fn device_name(d: &cpal::Device) -> String {
    d.description().map(|x| x.name().to_string()).unwrap_or_else(|_| "Unknown device".into())
}

pub fn list_devices() -> DeviceList {
    let host = cpal::default_host();
    let unique = |it: Result<_, _>| -> Vec<cpal::Device> {
        match it {
            Ok(iter) => {
                let mut v: Vec<cpal::Device> = Vec::new();
                for d in iter {
                    let n = device_name(&d);
                    if !v.iter().any(|x| device_name(x) == n) {
                        v.push(d);
                    }
                }
                v
            }
            Err(_) => Vec::new(),
        }
    };
    let inputs = unique(host.input_devices().map(|i| i.collect::<Vec<_>>().into_iter()));
    let outputs = unique(host.output_devices().map(|i| i.collect::<Vec<_>>().into_iter()));
    DeviceList {
        input_channels: inputs.iter().map(|d| d.default_input_config().map(|c| c.channels()).unwrap_or(1)).collect(),
        inputs: inputs.iter().map(device_name).collect(),
        outputs: outputs.iter().map(device_name).collect(),
        default_input: host.default_input_device().map(|d| device_name(&d)),
        default_output: host.default_output_device().map(|d| device_name(&d)),
    }
}

impl Engine {
    pub fn new() -> Arc<Self> {
        let shared = Arc::new(Shared {
            params: Params::default(),
            flags: Flags::default(),
            position: AtomicU64::new(0),
            length: AtomicU64::new(0),
            sample_rate: AtomicU32::new(48_000),
            mic_peak: AtomicF32::new(0.0),
            out_peak: AtomicF32::new(0.0),
            out_latency: AtomicF32::new(0.0),
            in_latency: AtomicF32::new(0.0),
            chain_latency: AtomicU32::new(0),
            ended: AtomicBool::new(false),
            buffering: AtomicBool::new(false),
            input_ok: AtomicBool::new(false),
            mic_channel: AtomicU32::new(0),
            stream_error: Mutex::new(None),
            lab_state: AtomicU32::new(LAB_IDLE),
            lab_pos: AtomicU64::new(0),
            lab_len: AtomicU64::new(0),
            lab_bypass: AtomicBool::new(false),
        });
        let (cmd_tx, cmd_rx) = bounded(64);
        let (garbage_tx, garbage_rx) = bounded::<Arc<Track>>(64);
        // Tracks are dropped here, never on the audio thread.
        thread::Builder::new()
            .name("audio-gc".into())
            .spawn(move || while garbage_rx.recv().is_ok() {})
            .ok();
        let (buf_garbage_tx, buf_garbage_rx) = bounded::<Arc<Vec<f32>>>(16);
        thread::Builder::new()
            .name("audio-gc-takes".into())
            .spawn(move || while buf_garbage_rx.recv().is_ok() {})
            .ok();
        let (lab_tx, lab_rx) = bounded(16);
        let (take_tx, take_rx) = bounded(2);

        let (host_tx, host_rx) = bounded::<OpenReq>(4);
        let engine = Arc::new(Self {
            shared,
            cmd_tx,
            cmd_rx,
            host_tx,
            garbage_tx,
            lab_tx,
            lab_rx,
            take_tx,
            take_rx,
            buf_garbage_tx,
            take: Mutex::new(None),
            current: Mutex::new(None),
            frames: Mutex::new(Vec::new()),
            recorder: Mutex::new(None),
            status: Mutex::new(AudioStatus::default()),
        });

        let weak = Arc::downgrade(&engine);
        thread::Builder::new()
            .name("audio-host".into())
            .spawn(move || {
                let mut streams: Option<(cpal::Stream, Vec<cpal::Stream>)> = None;
                while let Ok(req) = host_rx.recv() {
                    let Some(engine) = weak.upgrade() else { break };
                    streams = None;
                    let result = engine.build_streams(&req.choice).map(|(s, status)| {
                        streams = Some(s);
                        status
                    });
                    let _ = req.reply.send(result);
                }
                drop(streams);
            })
            .expect("spawn audio host thread");
        engine
    }

    pub fn status(&self) -> AudioStatus {
        self.status.lock().unwrap().clone()
    }

    /// (Re)open audio devices. Keeps the current track and position.
    pub fn open(&self, choice: DeviceChoice) -> Result<AudioStatus, String> {
        let (tx, rx) = bounded(1);
        self.host_tx.send(OpenReq { choice, reply: tx }).map_err(|e| e.to_string())?;
        let status = rx.recv().map_err(|e| e.to_string())??;
        *self.status.lock().unwrap() = status.clone();
        let pos = self.shared.position.load(Relaxed);
        let current = self.current.lock().unwrap().clone();
        let _ = self.cmd_tx.send(Cmd::SetTrack(current, pos));
        Ok(status)
    }

    pub fn sample_rate(&self) -> u32 {
        self.shared.sample_rate.load(Relaxed)
    }

    pub fn set_track(&self, track: Option<Arc<Track>>, pos: u64) {
        self.shared.length.store(track.as_ref().map(|t| t.frames()).unwrap_or(0), Relaxed);
        self.shared.position.store(pos, Relaxed);
        self.shared.ended.store(false, Relaxed);
        *self.current.lock().unwrap() = track.clone();
        let _ = self.cmd_tx.send(Cmd::SetTrack(track, pos));
    }

    pub fn current_track(&self) -> Option<Arc<Track>> {
        self.current.lock().unwrap().clone()
    }

    pub fn play(&self) {
        if self.shared.ended.swap(false, Relaxed) {
            self.seek_frames(0);
        }
        self.shared.flags.playing.store(true, Relaxed);
    }

    pub fn pause(&self) {
        self.shared.flags.playing.store(false, Relaxed);
    }

    pub fn seek_frames(&self, frames: u64) {
        let frames = frames.min(self.shared.length.load(Relaxed));
        self.shared.position.store(frames, Relaxed);
        self.shared.ended.store(false, Relaxed);
        let _ = self.cmd_tx.send(Cmd::Seek(frames));
    }

    pub fn start_recording(&self, path: PathBuf) -> Result<(), String> {
        self.stop_recording()?;
        let sr = self.sample_rate();
        let rb = HeapRb::<f32>::new(sr as usize * 2 * 4);
        let (prod, mut cons) = rb.split();
        let spec = hound::WavSpec { channels: 2, sample_rate: sr, bits_per_sample: 24, sample_format: hound::SampleFormat::Int };
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let mut writer = hound::WavWriter::create(&path, spec).map_err(|e| e.to_string())?;
        let shared = self.shared.clone();
        let handle = thread::Builder::new()
            .name("recorder".into())
            .spawn(move || -> Result<(), String> {
                let mut buf = vec![0.0f32; 8192];
                loop {
                    let n = cons.pop_slice(&mut buf);
                    for &s in &buf[..n] {
                        let v = (s.clamp(-1.0, 1.0) * 8_388_607.0) as i32;
                        writer.write_sample(v).map_err(|e| e.to_string())?;
                    }
                    if n == 0 {
                        if !shared.flags.recording.load(Relaxed) && cons.is_empty() {
                            break;
                        }
                        thread::sleep(std::time::Duration::from_millis(20));
                    }
                }
                writer.finalize().map_err(|e| e.to_string())
            })
            .map_err(|e| e.to_string())?;
        self.cmd_tx.send(Cmd::Recorder(Some(prod))).map_err(|e| e.to_string())?;
        self.shared.flags.recording.store(true, Relaxed);
        *self.recorder.lock().unwrap() = Some((path, handle));
        Ok(())
    }

    pub fn stop_recording(&self) -> Result<Option<PathBuf>, String> {
        let Some((path, handle)) = self.recorder.lock().unwrap().take() else {
            return Ok(None);
        };
        self.shared.flags.recording.store(false, Relaxed);
        let _ = self.cmd_tx.send(Cmd::Recorder(None));
        handle.join().map_err(|_| "recorder panicked".to_string())??;
        Ok(Some(path))
    }

    pub fn is_recording(&self) -> bool {
        self.recorder.lock().unwrap().is_some()
    }

    // ------------------------------------------------------- voice lab --

    pub fn lab_record(&self) -> Result<(), String> {
        if !self.shared.input_ok.load(Relaxed) {
            return Err("No microphone is connected. Pick one in Audio setup.".into());
        }
        self.lab_stop();
        let cap = self.sample_rate() as usize * LAB_MAX_SECONDS;
        self.shared.lab_pos.store(0, Relaxed);
        self.shared.lab_len.store(cap as u64, Relaxed);
        self.shared.lab_state.store(LAB_RECORDING, Relaxed);
        self.lab_tx.send(LabCmd::Record(Vec::with_capacity(cap))).map_err(|e| e.to_string())
    }

    /// Stop recording; returns the take length in seconds.
    pub fn lab_stop_record(&self) -> Result<f64, String> {
        // Drop any take left over from an earlier, interrupted recording.
        while self.take_rx.try_recv().is_ok() {}
        self.lab_tx.send(LabCmd::StopRecord).map_err(|e| e.to_string())?;
        let take = self
            .take_rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .map_err(|_| "The microphone stopped responding".to_string())?;
        self.shared.lab_state.store(LAB_IDLE, Relaxed);
        let secs = take.len() as f64 / self.sample_rate() as f64;
        self.shared.lab_len.store(take.len() as u64, Relaxed);
        self.shared.lab_pos.store(0, Relaxed);
        *self.take.lock().unwrap() = (!take.is_empty()).then(|| Arc::new(take));
        Ok(secs)
    }

    pub fn lab_play(&self, looped: bool) -> Result<(), String> {
        let take = self.take.lock().unwrap().clone().ok_or("Record a take first")?;
        if !self.shared.input_ok.load(Relaxed) {
            return Err("Playback runs through the microphone stream; connect a microphone.".into());
        }
        self.shared.lab_len.store(take.len() as u64, Relaxed);
        self.shared.lab_state.store(LAB_PLAYING, Relaxed);
        self.lab_tx.send(LabCmd::Play(take, looped)).map_err(|e| e.to_string())
    }

    pub fn lab_stop(&self) {
        match self.shared.lab_state.load(Relaxed) {
            LAB_RECORDING => {
                let _ = self.lab_stop_record();
            }
            LAB_PLAYING => {
                let _ = self.lab_tx.send(LabCmd::StopPlay);
                self.shared.lab_state.store(LAB_IDLE, Relaxed);
            }
            _ => {}
        }
    }

    pub fn lab_take(&self) -> Option<Arc<Vec<f32>>> {
        self.take.lock().unwrap().clone()
    }

    fn build_streams(&self, choice: &DeviceChoice) -> Result<((cpal::Stream, Vec<cpal::Stream>), AudioStatus), String> {
        let host = cpal::default_host();
        let find = |name: &Option<String>, input: bool| -> Option<cpal::Device> {
            let name = name.as_ref()?;
            let mut it = if input { host.input_devices().ok()?.collect::<Vec<_>>() } else { host.output_devices().ok()?.collect::<Vec<_>>() }.into_iter();
            it.find(|d| &device_name(d) == name)
        };
        let out_dev = find(&choice.output, false)
            .or_else(|| host.default_output_device())
            .ok_or("No audio output device found")?;
        let out_default = out_dev.default_output_config().map_err(|e| format!("Output device: {e}"))?;
        let sr = out_default.sample_rate();
        let out_channels = out_default.channels() as usize;
        let buffer = choice.buffer.or(Some(256)).and_then(|b| match out_default.buffer_size() {
            cpal::SupportedBufferSize::Range { min, max } if b >= *min && b <= *max => Some(b),
            _ => None,
        });
        let out_cfg = cpal::StreamConfig {
            channels: out_default.channels(),
            sample_rate: sr,
            buffer_size: buffer.map(cpal::BufferSize::Fixed).unwrap_or_default(),
        };
        self.shared.sample_rate.store(sr, Relaxed);

        let mut status = AudioStatus {
            sample_rate: sr,
            output: device_name(&out_dev),
            buffer,
            ..Default::default()
        };

        // Inputs: the solo mic first, then any other device a team mic is on.
        let mut pending: Vec<PendingInput> = Vec::new();
        match find(&choice.input, true).or_else(|| host.default_input_device()) {
            None => status.input_error = Some("No microphone found".into()),
            Some(dev) => {
                let name = device_name(&dev);
                status.input = Some(name.clone());
                match input_config(&dev, sr) {
                    Ok(cfg) => {
                        status.input_channels = cfg.channels();
                        pending.push(PendingInput { dev, name, cfg, main: true, routes: [None, None] });
                    }
                    Err(e) => status.input_error = Some(e),
                }
            }
        }
        let solo = pending.first().map(|p| (p.name.clone(), p.cfg.channels()));
        for p in 0..2 {
            let mut mic = PlayerMic { auto: choice.players[p].is_none(), channel: -1, ..Default::default() };
            let want = match &choice.players[p] {
                Some(r) => Some((r.device.clone(), r.channel)),
                // Automatic: the SingStar adapter gives each team one of its
                // mics (left = blue, right = red). Any other solo mic only
                // serves blue: the channels of e.g. a laptop mic array all
                // hear the same voice, which would make a fake duel.
                None => match &solo {
                    Some((name, ch)) if *ch >= 2 && is_singstar(name) => Some((name.clone(), p as i32)),
                    Some((name, _)) if p == 0 => Some((name.clone(), -1)),
                    Some(_) => {
                        mic.error = Some("no second mic chosen".into());
                        None
                    }
                    None => {
                        mic.error = Some("no microphone".into());
                        None
                    }
                },
            };
            if let Some((name, channel)) = want {
                mic.device = Some(name.clone());
                mic.channel = channel;
                let idx = match pending.iter().position(|x| x.name == name) {
                    Some(i) => Some(i),
                    None => match find(&Some(name.clone()), true) {
                        None => {
                            mic.error = Some("not connected".into());
                            None
                        }
                        Some(dev) => match input_config(&dev, sr) {
                            Ok(cfg) => {
                                pending.push(PendingInput { dev, name, cfg, main: false, routes: [None, None] });
                                Some(pending.len() - 1)
                            }
                            Err(e) => {
                                mic.error = Some(e);
                                None
                            }
                        },
                    },
                };
                if let Some(i) = idx {
                    let n = pending[i].cfg.channels() as i32;
                    if channel >= n {
                        mic.error = Some(format!("the device has only {n} channel{}", if n == 1 { "" } else { "s" }));
                    } else {
                        pending[i].routes[p] = Some(channel);
                    }
                }
            }
            status.players.push(mic);
        }

        let mut in_streams = Vec::new();
        let mut vocals = Vec::new();
        let mut frame_cons = Vec::new();
        let mut main_ok = false;
        for pi in pending.into_iter().filter(|p| p.main || p.routes.iter().any(Option::is_some)) {
            let (vocal_prod, vocal_cons) = HeapRb::<f32>::new(sr as usize).split(); // 0.5 s stereo
            let (frame_prod, fc) = HeapRb::<StampedFrame>::new(4096).split();
            let (main, routes) = (pi.main, pi.routes);
            match self.build_input(&pi.dev, pi.cfg, sr, buffer, main, routes, vocal_prod, frame_prod) {
                Ok(s) => {
                    in_streams.push((s, main, routes));
                    vocals.push((vocal_cons, super::jitter::Jitter::new(sr)));
                    frame_cons.push(fc);
                }
                Err(e) => {
                    if main {
                        status.input_error = Some(e.clone());
                    }
                    for (p, r) in routes.iter().enumerate() {
                        if r.is_some() {
                            status.players[p].error = Some(e.clone());
                        }
                    }
                }
            }
        }
        *self.frames.lock().unwrap() = frame_cons;

        let output = OutputState {
            shared: self.shared.clone(),
            cmd_rx: self.cmd_rx.clone(),
            garbage: self.garbage_tx.clone(),
            track: None,
            pos: self.shared.position.load(Relaxed),
            vocals,
            recorder: None,
            mix: Vec::with_capacity(16_384),
            vocal_tmp: vec![0.0; 16_384],
            vocal_one: vec![0.0; 16_384],
            rec_tmp: Vec::with_capacity(16_384),
            limiter: Limiter::new(sr as f32),
            drone: Drone::new(sr),
            channels: out_channels,
            sr,
        };
        let shared = self.shared.clone();
        let err = move |e: cpal::Error| {
            *shared.stream_error.lock().unwrap() = Some(e.to_string());
        };
        let out_stream = match out_default.sample_format() {
            SampleFormat::F32 => build_output::<f32>(&out_dev, out_cfg, output, err),
            SampleFormat::I16 => build_output::<i16>(&out_dev, out_cfg, output, err),
            SampleFormat::I32 => build_output::<i32>(&out_dev, out_cfg, output, err),
            SampleFormat::U16 => build_output::<u16>(&out_dev, out_cfg, output, err),
            f => Err(format!("Unsupported output sample format {f}")),
        }?;
        out_stream.play().map_err(|e| e.to_string())?;

        // Mics start once the output runs, so no stale backlog builds up.
        let mut started = Vec::new();
        for (s, main, routes) in in_streams {
            match s.play() {
                Ok(()) => {
                    main_ok |= main;
                    started.push(s);
                }
                Err(e) => {
                    let e = format!("Microphone: {e}");
                    if main {
                        status.input_error = Some(e.clone());
                    }
                    for (p, r) in routes.iter().enumerate() {
                        if r.is_some() {
                            status.players[p].error = Some(e.clone());
                        }
                    }
                }
            }
        }
        self.shared.input_ok.store(main_ok, Relaxed);
        status.latency_ms = self.shared.chain_latency.load(Relaxed) as f32 / sr as f32 * 1000.0
            + 2.0 * buffer.unwrap_or(512) as f32 / sr as f32 * 1000.0;
        Ok(((out_stream, started), status))
    }

    /// Build (but don't start) the stream of one input device. `main` = the
    /// solo mic; `routes` = the channel each team sings on, if on this device.
    #[allow(clippy::too_many_arguments)]
    fn build_input(
        &self,
        dev: &cpal::Device,
        supported: cpal::SupportedStreamConfig,
        sr: u32,
        buffer: Option<u32>,
        main: bool,
        routes: [Option<i32>; 2],
        vocal: HeapProd<f32>,
        frames: HeapProd<StampedFrame>,
    ) -> Result<cpal::Stream, String> {
        let in_sr = supported.sample_rate();
        let buffer = buffer.and_then(|b| match supported.buffer_size() {
            cpal::SupportedBufferSize::Range { min, max } if b >= *min && b <= *max => Some(b),
            _ => None,
        });
        let cfg = cpal::StreamConfig {
            channels: supported.channels(),
            sample_rate: in_sr,
            buffer_size: buffer.map(cpal::BufferSize::Fixed).unwrap_or_default(),
        };
        let voice = || Voice {
            chain: VocalChain::new(sr as f32),
            mono: Vec::with_capacity(16_384),
            stereo: Vec::with_capacity(32_768),
            resampler: (in_sr != sr).then(|| LinearResampler::new(in_sr as f64 / sr as f64)),
        };
        let first = voice();
        self.shared.chain_latency.store(first.chain.latency() as u32, Relaxed);
        let state = InputState {
            shared: self.shared.clone(),
            vocal,
            frames,
            channels: supported.channels() as usize,
            main,
            routes,
            picker: super::channels::ChannelPicker::new(in_sr),
            voices: [first, voice()],
            resampled: Vec::with_capacity(16_384),
            out: Vec::with_capacity(32_768),
            ratio: sr as f64 / in_sr as f64,
            lab: main.then(|| Lab {
                rx: self.lab_rx.clone(),
                take_tx: self.take_tx.clone(),
                garbage: self.buf_garbage_tx.clone(),
                take: None,
                play: None,
            }),
        };
        let shared = self.shared.clone();
        let label = if main { "Microphone".to_string() } else { device_name(dev) };
        let err = move |e: cpal::Error| {
            *shared.stream_error.lock().unwrap() = Some(format!("{label}: {e}"));
        };
        match supported.sample_format() {
            SampleFormat::F32 => build_input::<f32>(dev, cfg, state, err),
            SampleFormat::I16 => build_input::<i16>(dev, cfg, state, err),
            SampleFormat::I32 => build_input::<i32>(dev, cfg, state, err),
            SampleFormat::U16 => build_input::<u16>(dev, cfg, state, err),
            f => Err(format!("Unsupported microphone sample format {f}")),
        }
    }
}

/// An input device to open, and what it is used for.
struct PendingInput {
    dev: cpal::Device,
    name: String,
    cfg: cpal::SupportedStreamConfig,
    main: bool,
    routes: [Option<i32>; 2],
}

/// The format to open a mic with: at the output rate when offered (no
/// resampling), with the device's usual channel count, so a SingStar adapter
/// keeps both its mics.
fn input_config(dev: &cpal::Device, sr: u32) -> Result<cpal::SupportedStreamConfig, String> {
    let default = dev.default_input_config().map_err(|e| format!("Microphone: {e}"));
    let want = default.as_ref().map(|c| c.channels()).unwrap_or(1);
    let same_rate = dev.supported_input_configs().ok().and_then(|cfgs| {
        let mut v: Vec<_> = cfgs.filter(|c| c.min_sample_rate() <= sr && c.max_sample_rate() >= sr).collect();
        v.sort_by_key(|c| (c.channels() != want, c.sample_format() != SampleFormat::F32, c.channels()));
        v.into_iter().next().map(|c| c.with_sample_rate(sr))
    });
    match same_rate {
        Some(c) => Ok(c),
        None => default,
    }
}

// ------------------------------------------------------------- output --

struct OutputState {
    shared: Arc<Shared>,
    cmd_rx: Receiver<Cmd>,
    garbage: Sender<Arc<Track>>,
    track: Option<Arc<Track>>,
    pos: u64,
    /// Processed voices, one ring per input device; each device runs on its
    /// own clock, so each gets its own jitter buffer.
    vocals: Vec<(HeapCons<f32>, super::jitter::Jitter)>,
    recorder: Option<HeapProd<f32>>,
    mix: Vec<f32>,
    vocal_tmp: Vec<f32>,
    vocal_one: Vec<f32>,
    rec_tmp: Vec<f32>,
    limiter: Limiter,
    drone: Drone,
    channels: usize,
    sr: u32,
}

/// A soft sustained chord on the current key, to sing against in the Voice Lab.
struct Drone {
    phases: [f64; 8],
    incs: [f64; 8],
    gain: f32,
    key: (i32, usize),
    sr: f64,
}

impl Drone {
    fn new(sr: u32) -> Self {
        Self { phases: [0.0; 8], incs: [0.0; 8], gain: 0.0, key: (-1, 0), sr: sr as f64 }
    }

    fn retune(&mut self, tonic: i32, scale_idx: usize) {
        if self.key == (tonic, scale_idx) {
            return;
        }
        self.key = (tonic, scale_idx);
        let sc = super::scale::scale(scale_idx);
        let third = if sc.contains(&4) { 4 } else { 3 };
        let root = 48 + tonic.rem_euclid(12);
        // Root, fifth, octave and third; each voice doubled with a slight detune.
        let notes = [root, root + 7, root + 12, root + 12 + third];
        for (k, n) in notes.iter().enumerate() {
            let f = 440.0 * 2f64.powf((*n as f64 - 69.0) / 12.0);
            self.incs[k * 2] = f * 2f64.powf(-0.04 / 12.0) / self.sr;
            self.incs[k * 2 + 1] = f * 2f64.powf(0.04 / 12.0) / self.sr;
        }
    }

    #[inline]
    fn next(&mut self, level: f32) -> (f32, f32) {
        self.gain += (level * 0.09 - self.gain) * 0.0004;
        let (mut l, mut r) = (0.0f32, 0.0f32);
        for k in 0..8 {
            self.phases[k] = (self.phases[k] + self.incs[k]).fract();
            let ph = self.phases[k] * std::f64::consts::TAU;
            let v = (ph.sin() + 0.25 * (2.0 * ph).sin()) as f32;
            if k % 2 == 0 {
                l += v;
            } else {
                r += v;
            }
        }
        (l * self.gain, r * self.gain)
    }
}

impl OutputState {
    fn handle_commands(&mut self) {
        while let Ok(cmd) = self.cmd_rx.try_recv() {
            match cmd {
                Cmd::SetTrack(t, pos) => {
                    if let Some(old) = std::mem::replace(&mut self.track, t) {
                        let _ = self.garbage.try_send(old);
                    }
                    self.pos = pos;
                }
                Cmd::Seek(pos) => self.pos = pos,
                Cmd::Recorder(r) => self.recorder = r,
            }
        }
    }

    #[inline]
    fn frame_at(buf: &[f32], frame: i64) -> (f32, f32) {
        if frame < 0 {
            return (0.0, 0.0);
        }
        let i = frame as usize * 2;
        if i + 1 < buf.len() {
            (buf[i], buf[i + 1])
        } else {
            (0.0, 0.0)
        }
    }

    /// Render `frames` frames of interleaved stereo into `self.mix`.
    fn render(&mut self, frames: usize, out_latency: f32) {
        self.handle_commands();
        let p = &self.shared.params;
        let playing = self.shared.flags.playing.load(Relaxed);
        // Voice Lab playback must be audible even with monitoring off.
        let lab_playing = self.shared.lab_state.load(Relaxed) == LAB_PLAYING;
        let (master, inst, guide, vocal, monitor) =
            (p.master.get(), p.instrumental.get(), p.guide.get(), p.vocal.get(), p.monitor.get() > 0.5 || lab_playing);
        let drone_level = p.drone.get().clamp(0.0, 1.0);
        let drone_on = drone_level > 0.0 || self.drone.gain > 1e-4;
        if drone_on {
            self.drone.retune(p.tune_key.get().round() as i32, p.tune_scale.get().round() as usize);
        }

        // Mic → speakers: different clocks and block sizes; the jitter
        // buffer keeps the backlog minimal without gaps or skips.
        if self.vocal_tmp.len() < frames * 2 {
            self.vocal_tmp.resize(frames * 2, 0.0);
            self.vocal_one.resize(frames * 2, 0.0);
        }
        self.vocal_tmp[..frames * 2].fill(0.0);
        // Delay of the (solo) voice through its jitter buffer, for recording alignment.
        let mut backlog = None;
        for (ring, jitter) in &mut self.vocals {
            let got = ring.pop_slice(jitter.space());
            jitter.commit(got);
            backlog.get_or_insert(jitter.available().max(0.0) as usize);
            jitter.render(&mut self.vocal_one[..frames * 2], frames);
            for (o, &v) in self.vocal_tmp.iter_mut().zip(&self.vocal_one[..frames * 2]) {
                *o += v;
            }
        }
        let backlog = backlog.unwrap_or(0);

        let recording = self.recorder.is_some();
        // Line the recorded vocal up with what the singer heard.
        let comp = if recording {
            let manual = p.record_latency_ms.get();
            let secs = if manual >= 0.0 {
                manual / 1000.0
            } else {
                out_latency
                    + self.shared.in_latency.get()
                    + (self.shared.chain_latency.load(Relaxed) as usize + backlog) as f32 / self.sr as f32
            };
            (secs * self.sr as f32) as i64
        } else {
            0
        };

        self.mix.clear();
        self.rec_tmp.clear();
        let len = self.track.as_ref().map(|t| t.frames()).unwrap_or(0);
        // Snapshot what is playable for this whole block (one atomic read).
        let (audio, guide_buf, guide_offset): (&[f32], &[f32], i64) = match &self.track {
            Some(t) => (t.audio.ready(), t.guide.as_ref().map(|g| g.ready()).unwrap_or(&[]), t.guide_offset),
            None => (&[], &[], 0),
        };
        let ready = (audio.len() / 2) as u64;
        let mut buffering = false;
        let mut peak = 0.0f32;
        for i in 0..frames {
            let (mut bl, mut br) = (0.0, 0.0);
            let (mut rl, mut rr) = (0.0, 0.0);
            if self.track.is_some() && playing && self.pos < len {
                if self.pos >= ready {
                    // Hold position until the separator catches up.
                    buffering = true;
                } else {
                    let f = self.pos as i64;
                    let (il, ir) = Self::frame_at(audio, f);
                    bl = il * inst;
                    br = ir * inst;
                    if !guide_buf.is_empty() {
                        let (gl, gr) = Self::frame_at(guide_buf, f - guide_offset);
                        bl += gl * guide;
                        br += gr * guide;
                    }
                    if recording {
                        let (il, ir) = Self::frame_at(audio, f - comp);
                        rl = il * inst;
                        rr = ir * inst;
                    }
                    self.pos += 1;
                }
            }
            let vl = self.vocal_tmp[i * 2] * vocal;
            let vr = self.vocal_tmp[i * 2 + 1] * vocal;
            if drone_on {
                let d = self.drone.next(drone_level);
                bl += d.0;
                br += d.1;
            }
            let (l, r) = if monitor { (bl + vl, br + vr) } else { (bl, br) };
            let (l, r) = self.limiter.run(l * master, r * master);
            peak = peak.max(l.abs()).max(r.abs());
            self.mix.push(l);
            self.mix.push(r);
            if recording {
                self.rec_tmp.push(((rl + vl) * master).clamp(-1.0, 1.0));
                self.rec_tmp.push(((rr + vr) * master).clamp(-1.0, 1.0));
            }
        }
        if let Some(rec) = &mut self.recorder {
            if playing && !buffering {
                rec.push_slice(&self.rec_tmp);
            }
        }
        self.shared.buffering.store(buffering, Relaxed);
        if playing && self.track.is_some() && self.pos >= len {
            self.shared.flags.playing.store(false, Relaxed);
            self.shared.ended.store(true, Relaxed);
        }
        self.shared.position.store(self.pos, Relaxed);
        let prev = self.shared.out_peak.get();
        self.shared.out_peak.set(peak.max(prev * 0.9));
    }
}

fn build_output<T>(
    dev: &cpal::Device,
    cfg: cpal::StreamConfig,
    mut state: OutputState,
    err: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, String>
where
    T: SizedSample + FromSample<f32>,
{
    let shared = state.shared.clone();
    dev.build_output_stream::<T, _, _>(
        cfg,
        move |data: &mut [T], info: &cpal::OutputCallbackInfo| {
            let ts = info.timestamp();
            let lat = ts.playback.duration_since(ts.callback).as_secs_f32();
            shared.out_latency.set(lat);
            let ch = state.channels;
            let frames = data.len() / ch;
            state.render(frames, lat);
            for (f, out) in data.chunks_mut(ch).enumerate() {
                let (l, r) = (state.mix[f * 2], state.mix[f * 2 + 1]);
                if ch == 1 {
                    out[0] = T::from_sample((l + r) * 0.5);
                } else {
                    out[0] = T::from_sample(l);
                    out[1] = T::from_sample(r);
                    for o in out.iter_mut().skip(2) {
                        *o = T::from_sample(0.0f32);
                    }
                }
            }
        },
        err,
        None,
    )
    .map_err(|e| format!("Output device: {e}"))
}

// -------------------------------------------------------------- input --

struct LinearResampler {
    step: f64,
    pos: f64,
    last: f32,
}

impl LinearResampler {
    fn new(step: f64) -> Self {
        Self { step, pos: 0.0, last: 0.0 }
    }

    /// `x[0]` is the previous block's last sample, `x[k]` is `input[k-1]`.
    fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        out.clear();
        let n = input.len() as f64;
        while self.pos < n {
            let i = self.pos.floor() as usize;
            let f = (self.pos - i as f64) as f32;
            let a = if i == 0 { self.last } else { input[i - 1] };
            let b = input[i];
            out.push(a + (b - a) * f);
            self.pos += self.step;
        }
        self.pos -= n;
        if let Some(&l) = input.last() {
            self.last = l;
        }
    }
}

/// One singer's voice: their mic through their own vocal chain, so each
/// singer gets their own pitch tracking, autotune and score.
struct Voice {
    chain: VocalChain,
    mono: Vec<f32>,
    stereo: Vec<f32>,
    resampler: Option<LinearResampler>,
}

/// Voice Lab state; only the solo mic has it.
struct Lab {
    rx: Receiver<LabCmd>,
    take_tx: Sender<Vec<f32>>,
    garbage: Sender<Arc<Vec<f32>>>,
    take: Option<Vec<f32>>,
    play: Option<(Arc<Vec<f32>>, usize, bool)>,
}

impl Lab {
    fn commands(&mut self) {
        while let Ok(cmd) = self.rx.try_recv() {
            match cmd {
                LabCmd::Record(buf) => self.take = Some(buf),
                LabCmd::StopRecord => {
                    let buf = self.take.take().unwrap_or_default();
                    let _ = self.take_tx.try_send(buf);
                }
                LabCmd::Play(buf, looped) => {
                    if let Some((old, _, _)) = self.play.replace((buf, 0, looped)) {
                        let _ = self.garbage.try_send(old);
                    }
                }
                LabCmd::StopPlay => {
                    if let Some((old, _, _)) = self.play.take() {
                        let _ = self.garbage.try_send(old);
                    }
                }
            }
        }
    }

    /// Capture the raw mic into the take, or replace the mic with the take.
    fn process(&mut self, mono: &mut [f32], shared: &Shared) {
        if let Some(take) = &mut self.take {
            let room = take.capacity() - take.len();
            take.extend_from_slice(&mono[..mono.len().min(room)]);
            shared.lab_pos.store(take.len() as u64, Relaxed);
        }
        let mut finished = false;
        if let Some((buf, pos, looped)) = &mut self.play {
            for s in mono.iter_mut() {
                if *pos >= buf.len() {
                    if *looped && !buf.is_empty() {
                        *pos = 0;
                    } else {
                        *s = 0.0;
                        finished = true;
                        continue;
                    }
                }
                *s = buf[*pos];
                *pos += 1;
            }
            shared.lab_pos.store(*pos as u64, Relaxed);
        }
        if finished {
            if let Some((old, _, _)) = self.play.take() {
                let _ = self.garbage.try_send(old);
            }
            shared.lab_state.store(LAB_IDLE, Relaxed);
        }
    }
}

struct InputState {
    shared: Arc<Shared>,
    vocal: HeapProd<f32>,
    frames: HeapProd<StampedFrame>,
    channels: usize,
    /// The solo mic: channel picker, Voice Lab and input latency.
    main: bool,
    /// Two-player mode: the channel of this device each team sings on.
    routes: [Option<i32>; 2],
    picker: super::channels::ChannelPicker,
    /// Blue (or the solo singer), red.
    voices: [Voice; 2],
    resampled: Vec<f32>,
    out: Vec<f32>,
    /// Output frames per input frame.
    ratio: f64,
    lab: Option<Lab>,
}

impl InputState {
    /// Split a block of the device into the voices it feeds. Returns whether
    /// two-player mode is on.
    fn route<T: Copy>(&mut self, data: &[T], to_f32: impl Fn(T) -> f32 + Copy) -> bool {
        let duet = self.shared.params.duet.get() > 0.5;
        for (p, v) in self.voices.iter_mut().enumerate() {
            match self.routes[p] {
                Some(c) if duet => super::channels::ChannelPicker::extract(data, self.channels, c, &mut v.mono, to_f32),
                // One singer: however many channels the solo mic has, one
                // voice (SingStar: whichever mic is sung into); see `channels.rs`.
                _ if !duet && p == 0 && self.main => {
                    let mode = self.shared.params.mic_channel.get().round().max(0.0) as u32;
                    self.picker.process(data, self.channels, mode, &mut v.mono, to_f32);
                    self.shared.mic_channel.store(self.picker.active() as u32, Relaxed);
                }
                _ => v.mono.clear(),
            }
        }
        duet
    }

    fn consume(&mut self, duet: bool, in_frames: usize) {
        if let Some(lab) = &mut self.lab {
            lab.commands();
        }
        let shared = &*self.shared;
        let pos = shared.position.load(Relaxed);
        self.out.clear();
        let mut peak = 0.0f32;
        let mut any = false;
        for (p, v) in self.voices.iter_mut().enumerate() {
            if v.mono.is_empty() {
                continue;
            }
            if let Some(rs) = &mut v.resampler {
                rs.process(&v.mono, &mut self.resampled);
                std::mem::swap(&mut v.mono, &mut self.resampled);
            }
            peak = v.mono.iter().fold(peak, |a, &x| a.max(x.abs()));
            // The Voice Lab works on the solo voice.
            let lab = if !duet && p == 0 { self.lab.as_mut() } else { None };
            let lab_playing = match lab {
                Some(lab) => {
                    lab.process(&mut v.mono, shared);
                    lab.play.is_some()
                }
                None => false,
            };
            let frames = &mut self.frames;
            v.chain.process(&v.mono, &mut v.stereo, &shared.params, |frame| {
                let _ = frames.try_push(StampedFrame { frame, pos, ch: p as u8 });
            });
            if lab_playing && shared.lab_bypass.load(Relaxed) {
                for (o, &x) in v.stereo.chunks_exact_mut(2).zip(&v.mono) {
                    o[0] = x * 0.707;
                    o[1] = x * 0.707;
                }
            }
            if self.out.len() < v.stereo.len() {
                self.out.resize(v.stereo.len(), 0.0);
            }
            for (o, &x) in self.out.iter_mut().zip(&v.stereo) {
                *o += x;
            }
            any = true;
        }
        if any {
            let prev = shared.mic_peak.get();
            shared.mic_peak.set(peak.max(prev * 0.9));
        } else {
            // Not in use right now: keep the clock flowing with silence so
            // the output's jitter buffer stays settled.
            let n = ((in_frames as f64 * self.ratio).round() as usize * 2).min(self.out.capacity());
            self.out.resize(n, 0.0);
        }
        self.vocal.push_slice(&self.out);
    }
}

fn build_input<T>(
    dev: &cpal::Device,
    cfg: cpal::StreamConfig,
    mut state: InputState,
    err: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, String>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let shared = state.shared.clone();
    dev.build_input_stream::<T, _, _>(
        cfg,
        move |data: &[T], info: &cpal::InputCallbackInfo| {
            if state.main {
                let ts = info.timestamp();
                shared.in_latency.set(ts.callback.duration_since(ts.capture).as_secs_f32());
            }
            let duet = state.route(data, |x: T| x.to_sample::<f32>());
            let frames = data.len() / state.channels.max(1);
            state.consume(duet, frames);
        },
        err,
        None,
    )
    .map_err(|e| format!("Microphone: {e}"))
}
