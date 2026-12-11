/**
 * Original Newflix cinematic startup sting.
 * Synthesized locally — no samples, no copyrighted material.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'sounds');
mkdirSync(outDir, { recursive: true });

const sampleRate = 44100;
const durationSec = 2.75;
const total = Math.floor(sampleRate * durationSec);
const left = new Float32Array(total);
const right = new Float32Array(total);

function clamp(value) {
  return Math.max(-1, Math.min(1, value));
}

function writeStereo(index, l, r) {
  if (index < 0 || index >= total) return;
  left[index] += l;
  right[index] += r;
}

function envelope(t, attack, decay) {
  if (t < 0) return 0;
  if (t < attack) return t / attack;
  return Math.exp(-(t - attack) / decay);
}

/** Layered cinematic hit with sub, body, and metallic partials. */
function addHit(startSec, {
  subFreq,
  bodyFreq,
  partialFreq,
  amp,
  lengthSec,
  pan = 0,
}) {
  const start = Math.floor(startSec * sampleRate);
  const length = Math.floor(lengthSec * sampleRate);
  const leftGain = Math.min(1, Math.max(0, 0.5 - pan * 0.5)) * 1.15;
  const rightGain = Math.min(1, Math.max(0, 0.5 + pan * 0.5)) * 1.15;

  for (let i = 0; i < length; i += 1) {
    const t = i / sampleRate;
    const env = envelope(t, 0.008, lengthSec * 0.42);
    const subEnv = Math.exp(-2.6 * t);
    const bodyEnv = Math.exp(-4.2 * t);
    const brightEnv = Math.exp(-10 * t);
    const noiseEnv = Math.exp(-18 * t);

    const sub = Math.sin(2 * Math.PI * subFreq * t) * subEnv * 0.95;
    const body =
      Math.sin(2 * Math.PI * bodyFreq * Math.pow(0.992, i) * t) * bodyEnv * 0.72 +
      Math.sin(2 * Math.PI * (bodyFreq * 0.5) * t) * bodyEnv * 0.28;
    const partial =
      Math.sin(2 * Math.PI * partialFreq * t) * brightEnv * 0.18 +
      Math.sin(2 * Math.PI * partialFreq * 1.5 * t) * brightEnv * 0.08;
    const grit = (Math.random() * 2 - 1) * noiseEnv * 0.22;

    const sample = (sub + body + partial + grit) * env * amp;
    writeStereo(start + i, sample * leftGain, sample * rightGain);
  }
}

/** Cheap multi-tap stereo “hall” reflections for atmosphere. */
function addReverbTank(sourceL, sourceR, {
  delaysMs,
  decays,
  mix,
}) {
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  outL.set(sourceL);
  outR.set(sourceR);

  for (let tap = 0; tap < delaysMs.length; tap += 1) {
    const delay = Math.floor((delaysMs[tap] / 1000) * sampleRate);
    const decay = decays[tap];
    const tapPan = tap % 2 === 0 ? -0.35 : 0.35;
    const lGain = (0.5 - tapPan * 0.5) * decay * mix;
    const rGain = (0.5 + tapPan * 0.5) * decay * mix;
    for (let i = 0; i + delay < total; i += 1) {
      outL[i + delay] += sourceL[i] * lGain + sourceR[i] * lGain * 0.35;
      outR[i + delay] += sourceR[i] * rGain + sourceL[i] * rGain * 0.35;
    }
  }
  return { outL, outR };
}

// Hit 1 — brighter attack
addHit(0.12, {
  subFreq: 58,
  bodyFreq: 116,
  partialFreq: 349,
  amp: 0.95,
  lengthSec: 1.35,
  pan: -0.12,
});

// Hit 2 — deeper resolving impact (down a fourth-ish feel, original voicing)
addHit(0.58, {
  subFreq: 43,
  bodyFreq: 86,
  partialFreq: 262,
  amp: 1.15,
  lengthSec: 1.85,
  pan: 0.16,
});

const wet = addReverbTank(left, right, {
  delaysMs: [28, 47, 69, 97, 131, 181, 233, 307],
  decays: [0.55, 0.48, 0.42, 0.36, 0.3, 0.24, 0.18, 0.12],
  mix: 0.72,
});

// Smooth master fade-out over the last ~1.1s
const fadeStart = Math.floor(sampleRate * 1.65);
for (let i = 0; i < total; i += 1) {
  let gain = 0.9;
  if (i >= fadeStart) {
    const fadeT = (i - fadeStart) / (total - fadeStart);
    gain *= Math.pow(1 - fadeT, 1.35);
  }
  // Gentle soft-clip for cinema body
  const l = Math.tanh(wet.outL[i] * 1.25) * gain;
  const r = Math.tanh(wet.outR[i] * 1.25) * gain;
  left[i] = clamp(l);
  right[i] = clamp(r);
}

function encodeWavStereo(lChannel, rChannel, rate) {
  const dataSize = lChannel.length * 4;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(2, 22); // stereo
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);

  const pcm = Buffer.alloc(dataSize);
  for (let i = 0; i < lChannel.length; i += 1) {
    pcm.writeInt16LE(Math.round(lChannel[i] * 32767), i * 4);
    pcm.writeInt16LE(Math.round(rChannel[i] * 32767), i * 4 + 2);
  }
  return Buffer.concat([header, pcm]);
}

const outPath = path.join(outDir, 'newflix-intro.wav');
writeFileSync(outPath, encodeWavStereo(left, right, sampleRate));
console.log(`Wrote ${outPath} (${durationSec.toFixed(2)}s stereo)`);
