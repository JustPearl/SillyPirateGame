/* Tiny synthesized SFX — no assets, all WebAudio. */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;

export function initAudio() {
  if (ctx) {
    if (ctx.state === "suspended") void ctx.resume();
    return;
  }
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(ctx.destination);
    const len = ctx.sampleRate * 1.5;
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  } catch {
    ctx = null;
  }
}

function now() {
  return ctx ? ctx.currentTime : 0;
}

function noise(dur: number, vol: number, filterType: BiquadFilterType, f0: number, f1: number, q = 1) {
  if (!ctx || !master || !noiseBuf) return;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = filterType;
  f.Q.value = q;
  f.frequency.setValueAtTime(f0, now());
  f.frequency.exponentialRampToValueAtTime(Math.max(30, f1), now() + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, now());
  g.gain.exponentialRampToValueAtTime(0.0001, now() + dur);
  src.connect(f).connect(g).connect(master);
  src.start(now());
  src.stop(now() + dur + 0.05);
}

function tone(type: OscillatorType, f0: number, f1: number, dur: number, vol: number, delay = 0) {
  if (!ctx || !master) return;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, now() + delay);
  o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now() + delay + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, now() + delay);
  g.gain.exponentialRampToValueAtTime(vol, now() + delay + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, now() + delay + dur);
  o.connect(g).connect(master);
  o.start(now() + delay);
  o.stop(now() + delay + dur + 0.05);
}

export const sfx = {
  boom() {
    noise(1.1, 0.9, "lowpass", 900, 60);
    tone("sine", 120, 34, 0.9, 0.85);
    tone("triangle", 60, 28, 0.5, 0.4);
    noise(0.16, 0.5, "highpass", 1800, 900);
  },
  splash() {
    noise(0.7, 0.5, "bandpass", 1400, 300, 0.8);
    noise(0.35, 0.25, "highpass", 2400, 800);
  },
  coin() {
    tone("square", 1180, 1150, 0.09, 0.16);
    tone("square", 1560, 1540, 0.22, 0.14, 0.07);
  },
  dry() {
    tone("square", 220, 140, 0.06, 0.14);
    noise(0.05, 0.12, "highpass", 2000, 1400);
  },
  cheer() {
    for (let i = 0; i < 5; i++) {
      tone("sawtooth", 180 + i * 40 + Math.random() * 60, 320 + i * 60, 0.28, 0.05, i * 0.05);
    }
    noise(0.5, 0.1, "bandpass", 900, 500, 0.6);
  },
  gull() {
    tone("sine", 1250, 900, 0.22, 0.07);
    tone("sine", 1400, 1000, 0.18, 0.06, 0.28);
  },
  creak() {
    tone("sawtooth", 70, 52, 0.7, 0.035);
    tone("sawtooth", 96, 70, 0.5, 0.025, 0.12);
  },
  salute() {
    sfx.boom();
  },
};
