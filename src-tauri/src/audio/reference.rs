//! The melody to sing: pitch-tracks the isolated original vocal (the guide)
//! and turns it into note bars, so the singer can see what is coming and how
//! close they are.

use super::pitch::PitchDetector;
use serde::Serialize;

/// One note of the reference melody, in track seconds.
#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub struct Note {
    pub start: f32,
    pub end: f32,
    pub midi: i32,
}

/// Incremental pitch tracker over interleaved stereo.
pub struct Analyzer {
    det: PitchDetector,
    /// Seconds per contour value.
    pub hop: f32,
    /// Fractional MIDI per hop; NaN = no clear singing.
    pub contour: Vec<f32>,
    /// Stereo frames consumed so far.
    pub consumed: usize,
    half: Option<f32>,
}

/// Quieter than this (RMS) is silence or separation residue, not singing.
const MIN_RMS: f32 = 0.006;
const MIN_CLARITY: f32 = 0.8;

impl Analyzer {
    /// `sr` is the guide's rate; analysis runs at half of it (plenty for a voice).
    pub fn new(sr: u32) -> Self {
        let fs = sr as f32 / 2.0;
        let det = PitchDetector::new(fs);
        let hop = det.hop() as f32 / fs;
        Self { det, hop, contour: Vec::new(), consumed: 0, half: None }
    }

    /// Analyse more interleaved stereo frames (continuing from `consumed`).
    pub fn feed(&mut self, stereo: &[f32]) {
        for f in stereo.chunks_exact(2) {
            let m = (f[0] + f[1]) * 0.5;
            // Decimate by two (pair average: a gentle low-pass, fine for pitch).
            match self.half.take() {
                None => self.half = Some(m),
                Some(prev) => {
                    if let Some(e) = self.det.push((prev + m) * 0.5) {
                        let voiced = e.freq > 0.0 && e.clarity >= MIN_CLARITY && e.rms >= MIN_RMS;
                        self.contour.push(if voiced { 69.0 + 12.0 * (e.freq / 440.0).log2() } else { f32::NAN });
                    }
                }
            }
            self.consumed += 1;
        }
    }

    /// Note bars from the contour so far. `offset` (seconds) shifts them onto
    /// the track timeline.
    pub fn notes(&self, offset: f32) -> Vec<Note> {
        segment(&self.contour, self.hop, offset)
    }
}

/// Group a pitch contour into steady notes, SingStar-style.
pub fn segment(contour: &[f32], hop: f32, offset: f32) -> Vec<Note> {
    // Median of 5 removes single-hop octave slips and consonant blips.
    let med: Vec<f32> = (0..contour.len())
        .map(|i| {
            let mut w: Vec<f32> = contour[i.saturating_sub(2)..(i + 3).min(contour.len())].iter().copied().filter(|v| !v.is_nan()).collect();
            if w.len() < 3 {
                return f32::NAN;
            }
            w.sort_by(|a, b| a.total_cmp(b));
            w[w.len() / 2]
        })
        .collect();

    let min_len = (0.09 / hop).ceil() as usize; // shortest note shown
    let max_gap = (0.04 / hop).ceil() as usize; // dropouts bridged inside a note
    let change = (0.03 / hop).ceil() as usize; // how long a new pitch must hold

    let mut notes: Vec<Note> = Vec::new();
    let mut i = 0;
    while i < med.len() {
        if med[i].is_nan() {
            i += 1;
            continue;
        }
        // Grow a note while the pitch stays within ±0.6 semitones of its centre.
        let start = i;
        let mut vals = vec![med[i]];
        let mut centre = med[i];
        let mut end = i + 1;
        let mut gap = 0;
        let mut away = 0;
        let mut j = i + 1;
        while j < med.len() {
            let v = med[j];
            if v.is_nan() {
                gap += 1;
                if gap > max_gap {
                    break;
                }
            } else if (v - centre).abs() > 0.6 {
                away += 1;
                gap = 0;
                if away >= change {
                    j -= away - 1;
                    break;
                }
            } else {
                gap = 0;
                away = 0;
                vals.push(v);
                end = j + 1;
                // Centre follows slow glides but not vibrato.
                centre += (v - centre) * 0.05;
            }
            j += 1;
        }
        if end - start >= min_len {
            vals.sort_by(|a, b| a.total_cmp(b));
            let midi = vals[vals.len() / 2].round() as i32;
            let (s, e) = (offset + start as f32 * hop, offset + end as f32 * hop);
            match notes.last_mut() {
                // Same note again after a tiny break: one bar.
                Some(last) if last.midi == midi && s - last.end < 0.06 => last.end = e,
                _ => notes.push(Note { start: s, end: e, midi }),
            }
        }
        i = end.max(start + 1).max(j.min(med.len()));
    }
    fix_octaves(&mut notes);
    notes
}

/// Pitch trackers sometimes lock onto a harmonic or sub-harmonic for a short
/// note. A note an octave (or more) away from both neighbours in the same
/// phrase is moved back next to them.
fn fix_octaves(notes: &mut [Note]) {
    for i in 0..notes.len() {
        let near = |j: usize| (notes[i].start - notes[j].end).abs().min((notes[j].start - notes[i].end).abs()) < 0.5;
        let mut ctx: Vec<i32> = Vec::new();
        if i > 0 && near(i - 1) {
            ctx.push(notes[i - 1].midi);
        }
        if i + 1 < notes.len() && near(i + 1) {
            ctx.push(notes[i + 1].midi);
        }
        if ctx.is_empty() {
            continue;
        }
        let m = notes[i].midi;
        let dist = |x: i32| ctx.iter().map(|&c| (x - c).abs()).min().unwrap_or(0);
        if dist(m) < 10 {
            continue;
        }
        // Closest octave shift of this note to its neighbours.
        let best = (-3..=3).map(|k| m + 12 * k).min_by_key(|&x| dist(x)).unwrap_or(m);
        if dist(best) <= 7 {
            notes[i].midi = best;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;

    /// A sung-like tone (harmonics + vibrato) for `secs` at `midi`.
    fn tone(out: &mut Vec<f32>, sr: f32, midi: f32, secs: f32, amp: f32) {
        let f0 = 440.0 * 2f32.powf((midi - 69.0) / 12.0);
        let n = (secs * sr) as usize;
        let mut ph = 0f32;
        for i in 0..n {
            let t = i as f32 / sr;
            let f = f0 * 2f32.powf(0.3 / 12.0 * (TAU * 5.5 * t).sin());
            ph += TAU * f / sr;
            let v = amp * (ph.sin() + 0.5 * (2.0 * ph).sin() + 0.25 * (3.0 * ph).sin());
            out.push(v);
            out.push(v);
        }
    }

    #[test]
    fn finds_the_melody() {
        let sr = 48_000.0;
        let mut s = Vec::new();
        tone(&mut s, sr, 0.0, 0.5, 0.0); // silence
        tone(&mut s, sr, 60.0, 0.6, 0.2); // C4
        tone(&mut s, sr, 0.0, 0.2, 0.0);
        tone(&mut s, sr, 64.0, 0.4, 0.2); // E4
        tone(&mut s, sr, 67.0, 0.8, 0.2); // G4, legato
        tone(&mut s, sr, 0.0, 0.3, 0.0);
        let mut a = Analyzer::new(sr as u32);
        // Fed in uneven pieces, as from a growing buffer.
        for chunk in s.chunks(7_777 * 2) {
            a.feed(chunk);
        }
        let notes = a.notes(0.0);
        let midis: Vec<i32> = notes.iter().map(|n| n.midi).collect();
        assert_eq!(midis, vec![60, 64, 67], "{notes:?}");
        let near = |a: f32, b: f32| (a - b).abs() < 0.08;
        assert!(near(notes[0].start, 0.5) && near(notes[0].end, 1.1), "{:?}", notes[0]);
        assert!(near(notes[1].start, 1.3) && near(notes[2].end, 2.5), "{notes:?}");
    }
}
