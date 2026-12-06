// 음정 검출: pitchy(McLeod Pitch Method, 0BSD) 사용. 원곡 보컬·녹음 파일은 미리 10ms 간격으로 분석하고,
// 마이크는 화면 프레임마다 분석한다. 결과는 모두 "10ms 칸 번호 → MIDI 음높이(소수)" 배열로 맞춘다.
import { PitchDetector } from "../vendor/pitchy.js";

export const HOP = 0.01; // 10ms
const WIN = 2048;

export const hzToMidi = (f) => 69 + 12 * Math.log2(f / 440);

export function makeDetector(clarity = 0.85, minDb = -45) {
  const d = PitchDetector.forFloat32Array(WIN);
  d.clarityThreshold = clarity;
  d.minVolumeDecibels = minDb;
  return d;
}

// 소리 버퍼 전체를 10ms마다 분석 → Float32Array(MIDI, 소리 없음 = NaN)
export async function analyzeBuffer(audioBuffer, { clarity = 0.85, minDb = -45, onProgress } = {}) {
  const sr = audioBuffer.sampleRate;
  const n = audioBuffer.length;
  const mono = new Float32Array(n);
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    const ch = audioBuffer.getChannelData(c);
    for (let i = 0; i < n; i++) mono[i] += ch[i] / audioBuffer.numberOfChannels;
  }
  const hop = Math.round(sr * HOP);
  const frames = Math.ceil(n / hop);
  const out = new Float32Array(frames).fill(NaN);
  const det = makeDetector(clarity, minDb);
  const win = new Float32Array(WIN);
  for (let f = 0; f < frames; f++) {
    const s = f * hop - WIN / 2;
    if (s < 0 || s + WIN > n) continue;
    win.set(mono.subarray(s, s + WIN));
    const [hz, cl] = det.findPitch(win, sr);
    if (cl >= clarity && hz > 70 && hz < 1100) out[f] = hzToMidi(hz);
    if (f % 2000 === 0) {
      onProgress && onProgress(f / frames);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  return medianSmooth(out, 5);
}

export function medianSmooth(arr, k) {
  const out = new Float32Array(arr.length).fill(NaN);
  const h = k >> 1;
  const buf = [];
  for (let i = 0; i < arr.length; i++) {
    if (Number.isNaN(arr[i])) continue;
    buf.length = 0;
    for (let j = i - h; j <= i + h; j++) if (j >= 0 && j < arr.length && !Number.isNaN(arr[j])) buf.push(arr[j]);
    buf.sort((a, b) => a - b);
    out[i] = buf[buf.length >> 1];
  }
  return out;
}

// 원곡 보컬 음정 → 노래방 음정 바(반음 단위 막대)
export function segmentNotes(midi, { minDur = 0.08, maxGap = 0.06 } = {}) {
  const notes = [];
  let cur = null;
  let gap = 0;
  const close = () => {
    if (cur && (cur.end - cur.start) >= minDur) {
      const v = cur.vals.slice().sort((a, b) => a - b);
      notes.push({ start: cur.start, end: cur.end, midi: Math.round(v[v.length >> 1]) });
    }
    cur = null;
  };
  let pending = null; // 다른 음으로 바뀌는지 3칸 지켜봄
  for (let f = 0; f < midi.length; f++) {
    const m = midi[f];
    const t = f * HOP;
    if (Number.isNaN(m)) {
      gap += HOP;
      if (gap > maxGap) close();
      continue;
    }
    gap = 0;
    const r = Math.round(m);
    if (!cur) { cur = { start: t, end: t + HOP, ref: r, vals: [m] }; pending = null; continue; }
    if (Math.abs(r - cur.ref) <= 0) { cur.end = t + HOP; cur.vals.push(m); pending = null; continue; }
    if (!pending || pending.ref !== r) pending = { ref: r, t, vals: [] };
    pending.vals.push(m);
    if (pending.vals.length >= 4) {
      cur.end = pending.t; close();
      cur = { start: pending.t, end: t + HOP, ref: r, vals: pending.vals.slice() };
      pending = null;
    } else cur.end = t + HOP;
  }
  close();
  return notes;
}

// 마이크 실시간 검출기
export class MicPitch {
  constructor(ctx, stream) {
    this.ctx = ctx;
    this.src = ctx.createMediaStreamSource(stream);
    this.an = ctx.createAnalyser();
    this.an.fftSize = WIN;
    this.src.connect(this.an);
    this.buf = new Float32Array(WIN);
    this.det = makeDetector(0.8, -48);
    this.level = 0;
  }
  read() {
    this.an.getFloatTimeDomainData(this.buf);
    let s = 0;
    for (let i = 0; i < WIN; i++) s += this.buf[i] * this.buf[i];
    this.level = Math.sqrt(s / WIN);
    const [hz, cl] = this.det.findPitch(this.buf, this.ctx.sampleRate);
    return cl >= 0.8 && hz > 70 && hz < 1100 ? hzToMidi(hz) : NaN;
  }
}
