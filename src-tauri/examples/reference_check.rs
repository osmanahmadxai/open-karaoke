//! Runs the reference-melody analysis on a separated vocal stem and prints
//! what the singer would see:
//! `cargo run --example reference_check -- path/to/ID.vocals.wav [first N notes]`
use open_karaoke_lib::audio::{decode, reference::Analyzer};
use std::time::Instant;

const NAMES: [&str; 12] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let path = args.first().expect("path to a .vocals.wav");
    let show: usize = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(40);
    let sr = 48_000;
    let audio = decode::decode_file(std::path::Path::new(path), sr).expect("decode");
    let secs = audio.len() as f32 / 2.0 / sr as f32;

    let t = Instant::now();
    let mut a = Analyzer::new(sr);
    a.feed(&audio);
    let notes = a.notes(0.0);
    let took = t.elapsed();

    let voiced = a.contour.iter().filter(|v| !v.is_nan()).count() as f32 / a.contour.len().max(1) as f32;
    let covered: f32 = notes.iter().map(|n| n.end - n.start).sum();
    let jumps = notes.windows(2).filter(|w| (w[1].midi - w[0].midi).abs() >= 12 && w[1].start - w[0].end < 0.15).count();
    let (lo, hi) = notes.iter().fold((i32::MAX, i32::MIN), |(l, h), n| (l.min(n.midi), h.max(n.midi)));
    let mut lens: Vec<f32> = notes.iter().map(|n| n.end - n.start).collect();
    lens.sort_by(|a, b| a.total_cmp(b));
    let name = |m: i32| format!("{}{}", NAMES[m.rem_euclid(12) as usize], m / 12 - 1);

    println!("{secs:.0} s of vocal analysed in {:.2} s", took.as_secs_f32());
    println!("voiced: {:.0}% of hops   notes: {}   bars cover {:.0} s", voiced * 100.0, notes.len(), covered);
    if !notes.is_empty() {
        println!("range: {} .. {}   note length median {:.2} s (p10 {:.2}, p90 {:.2})", name(lo), name(hi), lens[lens.len() / 2], lens[lens.len() / 10], lens[lens.len() * 9 / 10]);
    }
    println!("octave jumps between adjacent notes: {jumps}");
    println!("\nfirst {show} notes:");
    for n in notes.iter().take(show) {
        println!("  {:>7.2} - {:>7.2}  {:<4} {}", n.start, n.end, name(n.midi), "█".repeat(((n.end - n.start) * 10.0).round().max(1.0) as usize));
    }
}
