// Synthesised SFX: no audio assets needed.
let ctx = null;
const ac = () => (ctx ??= new AudioContext());
addEventListener('pointerdown', () => ac().resume(), { once: true });
addEventListener('keydown', () => ac().resume(), { once: true });

function noise(dur, { freq = 800, q = 1, gain = 0.5, type = 'lowpass' } = {}) {
  const c = ac(), t = c.currentTime;
  const buf = c.createBuffer(1, Math.ceil(c.sampleRate * dur), c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 2;
  const src = c.createBufferSource(); src.buffer = buf;
  const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = c.createGain(); g.gain.value = gain;
  src.connect(f).connect(g).connect(c.destination);
  src.start(t);
}

function tone(freq, dur, gain = 0.3, type = 'sine', slide = 1) {
  const c = ac(), t = c.currentTime;
  const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
  o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  const g = c.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur);
}

export const sfx = {
  hit(power) { noise(0.18, { freq: 500 + power * 40, gain: 0.9 }); tone(110, 0.15, 0.5, 'sine', 0.5); },
  block() { noise(0.08, { freq: 1800, gain: 0.35, type: 'bandpass', q: 2 }); },
  whoosh() { noise(0.22, { freq: 1200, gain: 0.12, type: 'bandpass', q: 0.7 }); },
  bell(times = 1) {
    for (let i = 0; i < times; i++) setTimeout(() => {
      for (const [f, g] of [[880, 0.25], [1320, 0.12], [2210, 0.06]]) tone(f, 1.6, g, 'sine', 0.995);
    }, i * 350);
  },
  ko() { tone(70, 0.8, 0.7, 'sine', 0.4); noise(0.5, { freq: 300, gain: 0.8 }); },
};
