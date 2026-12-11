// Synthesised SFX: no audio assets needed. Every sound takes an optional { pan, gain } placement.
let ctx = null, out = null, noiseBuf = null;

function ac() {
  if (!ctx) {
    ctx = new AudioContext();
    out = ctx.createDynamicsCompressor(); // keeps stacked hits from clipping
    out.threshold.value = -14; out.ratio.value = 4;
    out.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return ctx;
}
const resume = () => ac().resume();
addEventListener('pointerdown', resume, { once: true });
addEventListener('keydown', resume, { once: true });
addEventListener('gamepadconnected', resume, { once: true });

// output chain for one sound: gain -> stereo pan -> master
function bus(gain = 1, pan = 0) {
  const c = ac();
  const g = c.createGain(); g.gain.value = gain;
  const p = c.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan));
  g.connect(p).connect(out);
  return g;
}

function env(param, t, a, peak, d) {
  param.setValueAtTime(0.0001, t);
  param.exponentialRampToValueAtTime(peak, t + a);
  param.exponentialRampToValueAtTime(0.0001, t + a + d);
}

function noise(dest, { dur = 0.2, a = 0.004, gain = 0.5, type = 'lowpass', freq = 800, q = 1, sweep = 1, delay = 0 }) {
  const c = ac(), t = c.currentTime + delay;
  const src = c.createBufferSource(); src.buffer = noiseBuf;
  src.playbackRate.value = 0.8 + Math.random() * 0.4;
  const f = c.createBiquadFilter(); f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(freq, t);
  f.frequency.exponentialRampToValueAtTime(freq * sweep, t + a + dur);
  const g = c.createGain(); env(g.gain, t, a, gain, dur);
  src.connect(f).connect(g).connect(dest);
  src.start(t, Math.random()); src.stop(t + a + dur + 0.05);
}

function tone(dest, { freq = 100, dur = 0.2, a = 0.003, gain = 0.3, type = 'sine', slide = 1, delay = 0 }) {
  const c = ac(), t = c.currentTime + delay;
  const o = c.createOscillator(); o.type = type;
  o.frequency.setValueAtTime(freq, t);
  o.frequency.exponentialRampToValueAtTime(freq * slide, t + a + dur);
  const g = c.createGain(); env(g.gain, t, a, gain, dur);
  o.connect(g).connect(dest); o.start(t); o.stop(t + a + dur + 0.05);
}

// vowel-ish voice: buzzy source through two formant filters
function voice(dest, { f0, dur, gain, f1 = 650, f2 = 1150, slide = 0.75, a = 0.02, breath = 0.3 }) {
  const c = ac(), t = c.currentTime;
  const o = c.createOscillator(); o.type = 'sawtooth';
  o.frequency.setValueAtTime(f0 * (1 + Math.random() * 0.08), t);
  o.frequency.exponentialRampToValueAtTime(f0 * slide, t + dur);
  const vib = c.createOscillator(); vib.frequency.value = 22; // roughness
  const vg = c.createGain(); vg.gain.value = f0 * 0.04; vib.connect(vg).connect(o.frequency);
  const g = c.createGain(); env(g.gain, t, a, gain, dur);
  for (const [f, q, w] of [[f1, 6, 1], [f2, 8, 0.5]]) {
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = q;
    const bg = c.createGain(); bg.gain.value = w * 3;
    o.connect(bp).connect(bg).connect(g);
  }
  g.connect(dest);
  o.start(t); vib.start(t); o.stop(t + a + dur + 0.05); vib.stop(t + a + dur + 0.05);
  noise(dest, { dur: dur * 0.9, a, gain: gain * breath, type: 'bandpass', freq: 1400, q: 0.8 });
}

export const sfx = {
  swing({ pan = 0, gain = 1, power = 1 } = {}) {
    const b = bus(gain, pan);
    noise(b, { dur: 0.16, a: 0.05, gain: 0.1 * power, type: 'bandpass', freq: 500, q: 1.2, sweep: 3 });
  },
  exhale({ pan = 0, gain = 1, pitch = 1 } = {}) { // sharp "tss" boxers make on every punch
    noise(bus(gain, pan), { dur: 0.11, a: 0.006, gain: 0.16, type: 'bandpass', freq: 3600 * pitch, q: 1.5, sweep: 0.7 });
  },
  hit({ pan = 0, gain = 1, dmg = 8, body = false } = {}) {
    const b = bus(gain, pan), k = Math.min(1.5, 0.5 + dmg / 12);
    tone(b, { freq: body ? 70 : 95, dur: 0.18, gain: 0.7 * k, slide: 0.45 });         // weight
    noise(b, { dur: 0.12, gain: 0.8 * k, freq: body ? 700 : 1300, sweep: 0.4 });       // leather smack
    noise(b, { dur: 0.04, gain: 0.35 * k, type: 'highpass', freq: 2500 });             // slap transient
  },
  block({ pan = 0, gain = 1 } = {}) { // glove on glove: muffled, no crack
    const b = bus(gain, pan);
    tone(b, { freq: 140, dur: 0.08, gain: 0.35, slide: 0.6 });
    noise(b, { dur: 0.07, gain: 0.4, type: 'bandpass', freq: 900, q: 1.5 });
  },
  whoosh({ pan = 0, gain = 1 } = {}) { // missed punch cuts through air
    noise(bus(gain, pan), { dur: 0.28, a: 0.06, gain: 0.22, type: 'bandpass', freq: 400, q: 0.9, sweep: 4 });
  },
  step({ pan = 0, gain = 1 } = {}) { // sole on canvas, the odd sneaker squeak
    const b = bus(gain, pan);
    noise(b, { dur: 0.06, gain: 0.22, freq: 260, q: 0.7 });
    if (Math.random() < 0.12) tone(b, { freq: 2200 + Math.random() * 900, dur: 0.07, gain: 0.025, type: 'triangle', slide: 1.25, delay: 0.02 });
  },
  hurt({ pan = 0, gain = 1, pitch = 1, dmg = 8 } = {}) { // pained grunt
    voice(bus(gain, pan), { f0: 118 * pitch, dur: 0.18 + dmg * 0.012, gain: 0.07 + dmg * 0.006, f1: 600, f2: 1050, slide: 0.7 });
  },
  breath({ pan = 0, gain = 1, inhale = false, pitch = 1 } = {}) { // gassed panting
    const b = bus(gain, pan);
    if (inhale) noise(b, { dur: 0.3, a: 0.12, gain: 0.07, type: 'bandpass', freq: 1900 * pitch, q: 1.2, sweep: 1.3 });
    else voice(b, { f0: 95 * pitch, dur: 0.32, gain: 0.025, f1: 500, f2: 1000, slide: 0.85, a: 0.05, breath: 2.5 });
  },
  bag({ pan = 0, gain = 1, dmg = 8 } = {}) { // glove into a sand-filled heavy bag: deep, dull, short
    const b = bus(gain, pan), k = Math.min(1.5, 0.45 + dmg / 12);
    tone(b, { freq: 58, dur: 0.22, gain: 0.8 * k, slide: 0.55 });
    noise(b, { dur: 0.1, gain: 0.7 * k, freq: 520, sweep: 0.35 });
    noise(b, { dur: 0.03, gain: 0.25 * k, type: 'bandpass', freq: 1800, q: 0.8 });
  },
  chain({ pan = 0, gain = 1, k = 1 } = {}) { // links knocking together: a few short inharmonic clinks
    const b = bus(gain * (0.35 + 0.65 * k), pan);
    const n = 2 + Math.round(Math.random() * 3 * k);
    for (let i = 0; i < n; i++) {
      const delay = 0.02 + Math.random() * 0.16, f = 2400 + Math.random() * 2600;
      for (const [m, g] of [[1, 0.05], [2.76, 0.025], [5.4, 0.012]]) {
        tone(b, { freq: f * m, dur: 0.05 + Math.random() * 0.07, gain: g, type: 'sine', slide: 0.995, delay });
      }
      noise(b, { dur: 0.015, gain: 0.04, type: 'highpass', freq: 5000, delay });
    }
  },
  count() { // referee's count beat
    const b = bus(0.8);
    tone(b, { freq: 330, dur: 0.12, gain: 0.25, type: 'square', slide: 0.97 });
    noise(b, { dur: 0.05, gain: 0.3, freq: 600 });
  },
  bell(times = 1) {
    for (let i = 0; i < times; i++) setTimeout(() => {
      const b = bus(1);
      for (const [f, g] of [[880, 0.25], [1320, 0.12], [2210, 0.06]]) tone(b, { freq: f, dur: 1.6, gain: g, slide: 0.995 });
    }, i * 350);
  },
  ko() { const b = bus(1); tone(b, { freq: 70, dur: 0.8, gain: 0.7, slide: 0.4 }); noise(b, { dur: 0.5, gain: 0.8, freq: 300 }); },
};
