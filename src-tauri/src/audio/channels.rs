//! Turns a multi-channel microphone into the single voice the vocal chain
//! sings with.
//!
//! Devices like the SingStar USB adapter put one mic on each channel (left =
//! blue, right = red). Summing them adds the idle mic's room noise and speaker
//! bleed to the singer and makes clipping more likely, so by default the
//! loudest channel is followed, with hysteresis and a short crossfade.

pub const AUTO: u32 = 0;
pub const MIX: u32 = 3;
const MAX_CH: usize = 8;

pub struct ChannelPicker {
    env: [f32; MAX_CH],
    gain: [f32; MAX_CH],
    active: usize,
    /// Samples the challenger has been clearly louder.
    held: u32,
    env_coef: f32,
    slew: f32,
    hold: u32,
}

impl ChannelPicker {
    pub fn new(sr: u32) -> Self {
        let sr = sr as f32;
        let mut gain = [0.0; MAX_CH];
        gain[0] = 1.0;
        Self {
            env: [0.0; MAX_CH],
            gain,
            active: 0,
            held: 0,
            env_coef: 1.0 - (-1.0 / (0.05 * sr)).exp(),
            slew: 1.0 / (0.02 * sr),
            hold: (0.15 * sr) as u32,
        }
    }

    /// Two-player mode: one team's mic out of a device. `channel` picks one
    /// channel (SingStar: 0 = blue, 1 = red); a negative one averages them all.
    pub fn extract<T: Copy>(data: &[T], ch: usize, channel: i32, out: &mut Vec<f32>, to_f32: impl Fn(T) -> f32) {
        let ch = ch.max(1);
        out.clear();
        if channel < 0 {
            let k = 1.0 / ch as f32;
            out.extend(data.chunks(ch).map(|f| f.iter().map(|&x| to_f32(x)).sum::<f32>() * k));
        } else {
            let c = (channel as usize).min(ch - 1);
            out.extend(data.chunks(ch).map(|f| to_f32(f[c])));
        }
    }

    /// Channel currently followed in auto mode.
    pub fn active(&self) -> usize {
        self.active
    }

    /// Mix interleaved `frames` with `ch` channels into `mono`.
    pub fn process<T: Copy>(&mut self, data: &[T], ch: usize, mode: u32, mono: &mut Vec<f32>, to_f32: impl Fn(T) -> f32) {
        let ch = ch.max(1);
        mono.clear();
        if ch == 1 {
            mono.extend(data.iter().map(|&x| to_f32(x)));
            return;
        }
        let n = ch.min(MAX_CH);
        let mut target = [0f32; MAX_CH];
        for frame in data.chunks(ch) {
            for (c, &x) in frame.iter().take(n).enumerate() {
                let v = to_f32(x);
                self.env[c] += (v * v - self.env[c]) * self.env_coef;
            }
            match mode {
                MIX => target[..n].fill(1.0),
                AUTO => {
                    let best = (0..n).max_by(|&a, &b| self.env[a].total_cmp(&self.env[b])).unwrap_or(0);
                    // Switch only when another mic is clearly (6 dB) louder for
                    // a moment, so breaths and bleed don't flip it.
                    if best != self.active && self.env[best] > self.env[self.active] * 4.0 && self.env[best] > 1e-7 {
                        self.held += 1;
                        if self.held >= self.hold {
                            self.active = best;
                            self.held = 0;
                        }
                    } else {
                        self.held = 0;
                    }
                    target[..n].fill(0.0);
                    target[self.active] = 1.0;
                }
                m => {
                    target[..n].fill(0.0);
                    target[((m as usize).saturating_sub(1)).min(n - 1)] = 1.0;
                }
            }
            let mut s = 0.0;
            for (c, &x) in frame.iter().take(n).enumerate() {
                let g = &mut self.gain[c];
                *g += (target[c] - *g).clamp(-self.slew, self.slew);
                s += to_f32(x) * *g;
            }
            mono.push(s.clamp(-1.0, 1.0));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stereo(left: f32, right: f32, frames: usize) -> Vec<f32> {
        (0..frames)
            .flat_map(|i| {
                let s = (i as f32 * 0.05).sin();
                [s * left, s * right]
            })
            .collect()
    }

    #[test]
    fn auto_follows_the_singing_mic() {
        let mut p = ChannelPicker::new(48_000);
        let mut mono = Vec::new();
        // Red (right) sings, blue picks up bleed 20 dB lower.
        p.process(&stereo(0.03, 0.3, 48_000), 2, AUTO, &mut mono, |x| x);
        assert_eq!(p.active(), 1);
        let tail = &mono[mono.len() - 1000..];
        let peak = tail.iter().fold(0f32, |a, v| a.max(v.abs()));
        assert!((peak - 0.3).abs() < 0.02, "should carry only the red mic, got peak {peak}");
        // Brief louder blip on blue (< hold time) must not switch.
        p.process(&stereo(0.5, 0.05, 2_000), 2, AUTO, &mut mono, |x| x);
        assert_eq!(p.active(), 1);
        // Blue takes over for real.
        p.process(&stereo(0.3, 0.03, 48_000), 2, AUTO, &mut mono, |x| x);
        assert_eq!(p.active(), 0);
    }

    #[test]
    fn extract_one_team_mic() {
        let data = [0.1f32, 0.5, 0.2, 0.6];
        let mut out = Vec::new();
        ChannelPicker::extract(&data, 2, 0, &mut out, |x| x);
        assert_eq!(out, vec![0.1, 0.2]);
        ChannelPicker::extract(&data, 2, 1, &mut out, |x| x);
        assert_eq!(out, vec![0.5, 0.6]);
        ChannelPicker::extract(&data, 2, -1, &mut out, |x| x);
        assert!((out[0] - 0.3).abs() < 1e-6 && (out[1] - 0.4).abs() < 1e-6);
        // Out-of-range channel on a mono device: its only channel.
        ChannelPicker::extract(&data[..2], 1, 1, &mut out, |x| x);
        assert_eq!(out, vec![0.1, 0.5]);
    }

    #[test]
    fn manual_and_mix_modes() {
        let mut p = ChannelPicker::new(48_000);
        let mut mono = Vec::new();
        p.process(&stereo(0.2, 0.4, 4_800), 2, 2, &mut mono, |x| x);
        let peak = mono[3000..].iter().fold(0f32, |a, v| a.max(v.abs()));
        assert!((peak - 0.4).abs() < 0.02, "right only: {peak}");
        p.process(&stereo(0.2, 0.4, 4_800), 2, MIX, &mut mono, |x| x);
        let peak = mono[3000..].iter().fold(0f32, |a, v| a.max(v.abs()));
        assert!((peak - 0.6).abs() < 0.03, "mix: {peak}");
    }
}
