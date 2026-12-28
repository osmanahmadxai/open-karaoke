//! Carries the processed voice from the microphone's clock to the speakers'.
//!
//! The two run on independent clocks and in different block sizes (WASAPI
//! shared mode delivers the mic in 10 ms packets, while the output may ask
//! for 256 frames every 5.3 ms). Cheap USB mics such as the SingStar adapter
//! also run a few hundred ppm off nominal. Keeping a fixed tiny backlog and
//! dropping/zero-filling the rest causes constant crackle; instead this keeps
//! the *tightest* fill level (measured over a short window) just above what a
//! callback needs and absorbs drift by reading slightly faster or slower,
//! with 4-point Hermite interpolation so the rate change is inaudible.

/// Interleaved-stereo FIFO with a drift-compensating fractional reader.
pub struct Jitter {
    buf: Vec<f32>,
    /// Frames stored in `buf`.
    n: usize,
    /// Read position in frames; frame `floor(pos) - 1` is kept as history.
    pos: f64,
    ratio: f64,
    ratio_target: f64,
    win_min: f64,
    win_sum: f64,
    win_count: usize,
    win_frames: usize,
    /// Largest single delivery seen recently, a proxy for the input block.
    max_commit: usize,
    primed: bool,
    sr: f64,
    margin: f64,
    pub underruns: u64,
}

impl Jitter {
    pub fn new(sr: u32) -> Self {
        Self {
            // 0.5 s of stereo: far more than ever needed.
            buf: vec![0.0; sr as usize],
            n: 1, // one silent history frame
            pos: 1.0,
            ratio: 1.0,
            ratio_target: 1.0,
            win_min: f64::INFINITY,
            win_sum: 0.0,
            win_count: 0,
            win_frames: 0,
            max_commit: 0,
            primed: false,
            sr: sr as f64,
            margin: (sr as f64 * 0.002).round(),
            underruns: 0,
        }
    }

    /// Free space to pop new samples into; follow with [`commit`](Self::commit).
    pub fn space(&mut self) -> &mut [f32] {
        &mut self.buf[self.n * 2..]
    }

    /// `samples` new interleaved samples were written into [`space`](Self::space).
    pub fn commit(&mut self, samples: usize) {
        let frames = samples / 2;
        self.n += frames;
        self.max_commit = self.max_commit.max(frames);
    }

    /// Frames readable ahead of the read position.
    pub fn available(&self) -> f64 {
        self.n as f64 - self.pos
    }

    /// Current read-rate correction, for diagnostics (1.0 = none).
    pub fn ratio(&self) -> f64 {
        self.ratio
    }

    /// Fill `out` (`frames` interleaved stereo frames).
    pub fn render(&mut self, out: &mut [f32], frames: usize) {
        let need = frames as f64 + 3.0 + self.margin;
        let avail = self.available();

        if !self.primed {
            // Wait until a callback's worth plus one input block is queued,
            // then start with exactly that much (older audio is just latency).
            let start = need + self.max_commit as f64;
            if self.max_commit == 0 || avail < start {
                out[..frames * 2].fill(0.0);
                self.compact();
                return;
            }
            self.pos = self.n as f64 - start;
            self.primed = true;
            self.ratio = 1.0;
            self.ratio_target = 1.0;
            self.win_min = f64::INFINITY;
            self.win_sum = 0.0;
            self.win_count = 0;
            self.win_frames = 0;
        }

        let avail = self.available();
        self.win_min = self.win_min.min(avail);
        self.win_sum += avail;
        self.win_count += 1;
        self.win_frames += frames;
        if self.win_frames as f64 >= self.sr * 0.25 {
            // Fill seen by a callback swings by up to one input and one output
            // block depending on how the two clocks line up; centring the
            // average half a block of each above `need` is safe for any phase,
            // including block sizes that drift slowly in and out of step.
            let mean = self.win_sum / self.win_count as f64;
            let target = need + (self.max_commit + frames) as f64 * 0.5;
            if self.win_min - need > self.sr * 0.05 {
                // Way behind (e.g. after a stall): jump instead of slewing.
                self.pos += mean - target;
                self.ratio_target = 1.0;
            } else {
                // Drain (or rebuild) the difference over about half a second.
                self.ratio_target = 1.0 + ((mean - target) / (self.sr * 0.5)).clamp(-0.005, 0.005);
            }
            self.win_min = f64::INFINITY;
            self.win_sum = 0.0;
            self.win_count = 0;
            self.win_frames = 0;
            // Let the block-size estimate follow device changes.
            self.max_commit = self.max_commit * 7 / 8;
        }
        self.ratio += (self.ratio_target - self.ratio) * 0.25;

        let b = &self.buf;
        for k in 0..frames {
            let i = self.pos as usize;
            if i + 2 >= self.n {
                out[k * 2..frames * 2].fill(0.0);
                self.underruns += 1;
                self.primed = false;
                break;
            }
            let t = (self.pos - i as f64) as f32;
            for c in 0..2 {
                let (xm1, x0, x1, x2) = (b[(i - 1) * 2 + c], b[i * 2 + c], b[(i + 1) * 2 + c], b[(i + 2) * 2 + c]);
                let c1 = 0.5 * (x1 - xm1);
                let c2 = xm1 - 2.5 * x0 + 2.0 * x1 - 0.5 * x2;
                let c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
                out[k * 2 + c] = ((c3 * t + c2) * t + c1) * t + x0;
            }
            self.pos += self.ratio;
        }
        self.compact();
    }

    /// Drop frames that are no longer needed (keeping one of history).
    fn compact(&mut self) {
        let mut drop = (self.pos as usize).saturating_sub(1).min(self.n.saturating_sub(1));
        if !self.primed {
            // While waiting, keep only what priming could use.
            let keep = (self.sr * 0.1) as usize;
            drop = drop.max(self.n.saturating_sub(keep));
        }
        if drop == 0 {
            return;
        }
        self.buf.copy_within(drop * 2..self.n * 2, 0);
        self.n -= drop;
        self.pos = (self.pos - drop as f64).max(1.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    /// Mic delivers `in_block`-frame packets on a clock `ppm` off; speakers pull
    /// `out_block` frames at the nominal rate. Returns (underruns after warm-up,
    /// max fill in ms, worst sample-to-sample jump relative to a clean sine).
    fn simulate(in_block: usize, out_block: usize, ppm: f64, seconds: f64) -> (u64, f64, f32) {
        let sr = 48_000.0;
        let mut j = Jitter::new(sr as u32);
        let in_rate = sr * (1.0 + ppm * 1e-6);
        let (mut t_in, mut t_out) = (0.0f64, 0.0f64);
        let mut phase = 0.0f64;
        let f = 440.0;
        let mut out = vec![0f32; out_block * 2];
        let mut prev: Option<f32> = None;
        let mut worst_jump = 0f32;
        let mut max_fill = 0f64;
        let mut underruns_at_warmup = 0;
        let mut warmed = false;
        while t_out < seconds {
            if t_in <= t_out {
                // Input packet arrives.
                let space = j.space();
                let frames = in_block.min(space.len() / 2);
                for k in 0..frames {
                    let v = (phase.sin() * 0.5) as f32;
                    space[k * 2] = v;
                    space[k * 2 + 1] = v;
                    phase += TAU * f / in_rate;
                }
                j.commit(frames * 2);
                t_in += in_block as f64 / in_rate;
            } else {
                max_fill = max_fill.max(j.available());
                j.render(&mut out, out_block);
                if t_out > 1.0 {
                    if !warmed {
                        warmed = true;
                        underruns_at_warmup = j.underruns;
                        max_fill = 0.0;
                    }
                    for k in 0..out_block {
                        let v = out[k * 2];
                        if let Some(p) = prev {
                            worst_jump = worst_jump.max((v - p).abs());
                        }
                        prev = Some(v);
                    }
                }
                t_out += out_block as f64 / sr;
            }
        }
        (j.underruns - underruns_at_warmup, max_fill / sr * 1000.0, worst_jump)
    }

    #[test]
    fn absorbs_block_mismatch_and_clock_drift() {
        // A clean 440 Hz sine at 0.5 changes by at most ~0.029 per sample.
        let clean = (0.5 * TAU * 440.0 / 48_000.0) as f32 * 1.05;
        for &(inb, outb) in &[(480usize, 256usize), (480, 128), (480, 512), (441, 256), (256, 256)] {
            for &ppm in &[-500.0, -100.0, 0.0, 150.0, 500.0] {
                let (under, fill_ms, jump) = simulate(inb, outb, ppm, 12.0);
                assert_eq!(under, 0, "underruns: in {inb} out {outb} {ppm} ppm");
                assert!(jump <= clean, "discontinuity {jump} > {clean}: in {inb} out {outb} {ppm} ppm");
                // Peak backlog: what a callback needs (+2 ms margin) plus one
                // input and one output block of swing, with 1 ms of slack.
                let bound = (outb + 3 + 96 + inb + outb) as f64 / 48.0 + 1.0;
                assert!(fill_ms < bound, "fill {fill_ms:.1} ms > {bound:.1}: in {inb} out {outb} {ppm} ppm");
            }
        }
    }

    #[test]
    fn singstar_case_latency() {
        // The measured SingStar setup: 10 ms packets into 256-frame output.
        let (under, fill_ms, _) = simulate(480, 256, -375.0, 20.0);
        assert_eq!(under, 0);
        assert!(fill_ms < 23.0, "peak backlog {fill_ms:.1} ms");
    }
}
