//! Measures a microphone the way the app sees it (WASAPI shared mode via cpal):
//! formats offered, callback sizes, the real sample rate, and per-channel
//! level / noise floor / clipping / cross-talk, one line per second.
//!
//! `cargo run --example mic_probe -- [device name substring] [seconds] [out.wav]`
//!
//! Without a name, it lists every input device and probes the default one.
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
struct Capture {
    samples: Vec<f32>,
    callbacks: u64,
    min_block: usize,
    max_block: usize,
    started: Option<Instant>,
    errors: Vec<String>,
}

fn name(d: &cpal::Device) -> String {
    d.description().map(|d| d.name().to_string()).unwrap_or_else(|_| "?".into())
}

fn build<T>(dev: &cpal::Device, cfg: &cpal::StreamConfig, cap: Arc<Mutex<Capture>>) -> cpal::Stream
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let cap_err = cap.clone();
    dev.build_input_stream::<T, _, _>(
        cfg.clone(),
        move |data: &[T], _| {
            let mut c = cap.lock().unwrap();
            c.started.get_or_insert_with(Instant::now);
            c.callbacks += 1;
            c.min_block = if c.callbacks == 1 { data.len() } else { c.min_block.min(data.len()) };
            c.max_block = c.max_block.max(data.len());
            c.samples.extend(data.iter().map(|&x| x.to_sample::<f32>()));
        },
        move |e| cap_err.lock().unwrap().errors.push(e.to_string()),
        None,
    )
    .expect("open input stream")
}

fn db(x: f32) -> f32 {
    20.0 * x.max(1e-9).log10()
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let want = args.first().cloned().unwrap_or_default().to_lowercase();
    let secs: u64 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(12);
    let wav = args.get(2).cloned();

    let host = cpal::default_host();
    println!("Input devices:");
    for d in host.input_devices().expect("devices") {
        let def = d.default_input_config().map(|c| format!("{} ch, {} Hz, {}", c.channels(), c.sample_rate(), c.sample_format()));
        println!("  - {}  [default: {}]", name(&d), def.unwrap_or_else(|e| e.to_string()));
    }
    let dev = if want.is_empty() {
        host.default_input_device().expect("no default input")
    } else {
        host.input_devices().unwrap().find(|d| name(d).to_lowercase().contains(&want)).expect("no matching input device")
    };
    println!("\nProbing: {}", name(&dev));
    println!("Supported configs:");
    for c in dev.supported_input_configs().expect("configs") {
        println!("  {} ch, {}-{} Hz, {}, buffer {:?}", c.channels(), c.min_sample_rate(), c.max_sample_rate(), c.sample_format(), c.buffer_size());
    }
    let def = dev.default_input_config().expect("default config");
    let ch = def.channels() as usize;
    let sr = def.sample_rate();
    let cfg = def.config();
    println!("Using {} ch, {} Hz, {} (default buffer)\n", ch, sr, def.sample_format());

    let cap = Arc::new(Mutex::new(Capture::default()));
    let stream = match def.sample_format() {
        SampleFormat::F32 => build::<f32>(&dev, &cfg, cap.clone()),
        SampleFormat::I16 => build::<i16>(&dev, &cfg, cap.clone()),
        SampleFormat::I32 => build::<i32>(&dev, &cfg, cap.clone()),
        SampleFormat::U16 => build::<u16>(&dev, &cfg, cap.clone()),
        f => panic!("unsupported format {f}"),
    };
    stream.play().expect("play");
    println!("Recording {secs} s. Stay silent for the first 3 s, then sing into one mic, then the other.\n");
    println!("  t   | {:^34} | {:^34} | xtalk", "channel 0 (left)", "channel 1 (right)");
    println!("      | {:>8} {:>8} {:>8} {:>6} | {:>8} {:>8} {:>8} {:>6} |", "rms dB", "peak dB", "floor dB", "clips", "rms dB", "peak dB", "floor dB", "clips");

    let mut shown = 0usize;
    let window = sr as usize; // 1 s
    let deadline = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
        let c = cap.lock().unwrap();
        while c.samples.len() >= (shown + 1) * window * ch {
            let s = &c.samples[shown * window * ch..(shown + 1) * window * ch];
            let mut line = format!(" {:>3}s |", shown + 1);
            let mut rms_ch = [0f32; 2];
            for k in 0..ch.min(2) {
                let x: Vec<f32> = s.iter().skip(k).step_by(ch).copied().collect();
                let rms = (x.iter().map(|v| v * v).sum::<f32>() / x.len() as f32).sqrt();
                let peak = x.iter().fold(0f32, |a, v| a.max(v.abs()));
                let clips = x.iter().filter(|v| v.abs() >= 0.999).count();
                // Noise floor: quietest 20 ms block in the second.
                let floor = x.chunks(sr as usize / 50).map(|b| (b.iter().map(|v| v * v).sum::<f32>() / b.len() as f32).sqrt()).fold(f32::MAX, f32::min);
                rms_ch[k] = rms;
                line += &format!(" {:>8.1} {:>8.1} {:>8.1} {:>6} |", db(rms), db(peak), db(floor), clips);
            }
            if ch >= 2 {
                // Correlation between channels: ~1 means both carry the same signal.
                let (mut xy, mut xx, mut yy) = (0f64, 0f64, 0f64);
                for f in s.chunks(ch) {
                    let (a, b) = (f[0] as f64, f[1] as f64);
                    xy += a * b;
                    xx += a * a;
                    yy += b * b;
                }
                line += &format!(" {:>5.2}", xy / (xx * yy).sqrt().max(1e-12));
            }
            println!("{line}");
            shown += 1;
        }
    }
    drop(stream);
    let c = cap.lock().unwrap();
    let frames = c.samples.len() / ch;
    let elapsed = c.started.map(|t| t.elapsed().as_secs_f64()).unwrap_or(1.0);
    println!("\nCallbacks: {}  block size: {}..{} frames  ({:.1}..{:.1} ms)", c.callbacks, c.min_block / ch, c.max_block / ch, c.min_block as f64 / ch as f64 / sr as f64 * 1e3, c.max_block as f64 / ch as f64 / sr as f64 * 1e3);
    println!("Measured rate: {:.1} Hz over {:.1} s (nominal {} Hz)", frames as f64 / elapsed, elapsed, sr);
    if !c.errors.is_empty() {
        println!("Stream errors ({}): {:?}", c.errors.len(), &c.errors[..c.errors.len().min(5)]);
    }
    if let Some(path) = wav {
        let spec = hound::WavSpec { channels: ch as u16, sample_rate: sr, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut w = hound::WavWriter::create(&path, spec).expect("wav");
        for &s in &c.samples {
            w.write_sample((s.clamp(-1.0, 1.0) * 32767.0) as i16).unwrap();
        }
        w.finalize().unwrap();
        println!("Saved {path}");
    }
}
