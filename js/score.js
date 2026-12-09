// 점수: 원곡 음정 바가 있는 10ms 칸마다 부른 음정을 견준다(옥타브 무시). 대충 맞으면 높게 나오게 너그럽게.
import { HOP } from "./pitch.js";

export function foldDistance(user, target) {
  // 옥타브를 무시한 반음 거리 (-6 ~ +6)
  return ((((user - target) % 12) + 18) % 12) - 6;
}

export class Scorer {
  // mask(선택): 칸마다 1 = 마이크 검출기(pitchy)도 원곡에서 음정을 잡는 칸. 악보 블록은 음절 전체(자음·쉼 포함)를 덮어서, 마이크가 음정을 못 잡는 조용한 칸까지 채점하면
  // 정확히 불러도 절반이 '못 불렀음'이 된다(12/9 sunk_cost 가짜 마이크 측정: 블록 전체 맞힘 83% → 그런 칸만 92%, 못 잡은 칸 14% → 6%). 마스크 밖 칸은 채점하지 않고, 막대 색은 앞 칸을 따른다.
  constructor(notes, totalFrames, cfg, mask = null) {
    this.cfg = cfg;
    this.mask = mask;
    this.target = new Float32Array(totalFrames).fill(NaN);
    for (const n of notes) {
      n.hit = new Uint8Array(Math.max(1, Math.round((n.end - n.start) / HOP)));
      for (let f = Math.round(n.start / HOP); f < Math.round(n.end / HOP) && f < totalFrames; f++) this.target[f] = n.midi;
    }
    this.notes = notes;
    this.reset();
  }
  reset() {
    this.upto = 0;
    this.sum = 0;
    this.count = 0;
    for (const n of this.notes) n.hit.fill(0);
  }
  // 앞으로 건너뛰기(후렴·간주 점프): 건너뛴 칸은 점수에 넣지 않는다(안 부른 걸로 깎지 않음)
  skipTo(frame) { if (frame > this.upto) this.upto = Math.min(frame, this.target.length); }
  // user: Float32Array(칸별 MIDI). frame까지 점수를 쌓는다.
  advance(user, frame) {
    if (frame < this.upto) this.reset();
    const { toleranceSemitones: tol, offCredit } = this.cfg;
    const end = Math.min(frame, this.target.length);
    for (let f = this.upto; f < end; f++) {
      const t = this.target[f];
      if (Number.isNaN(t)) continue;
      if (this.mask && !this.mask[f]) { if (this.lastMark === 2) this.markNote(f, 2); continue; }
      this.count++;
      const u = user[f];
      let mark = 0;
      if (!Number.isNaN(u)) {
        if (Math.abs(foldDistance(u, t)) <= tol) { this.sum += 1; mark = 2; } else { this.sum += offCredit; mark = 1; }
      }
      this.lastMark = mark;
      if (mark) this.markNote(f, mark);
    }
    this.upto = Math.max(this.upto, end);
  }
  markNote(f, mark) {
    const t = f * HOP;
    // 노트는 시간순 → 마지막으로 찾은 자리부터
    let i = this._ni || 0;
    if (!this.notes[i] || this.notes[i].start > t) i = 0;
    while (i < this.notes.length && this.notes[i].end <= t) i++;
    this._ni = i;
    const n = this.notes[i];
    if (n && n.start <= t) {
      const k = Math.floor((t - n.start) / HOP);
      if (k < n.hit.length) n.hit[k] = mark;
    }
  }
  get score() {
    if (this.cfg.forceScore != null) return this.cfg.forceScore;
    if (!this.count) return 0;
    return Math.max(0, Math.min(100, Math.round((100 * (this.sum / this.count)) / this.cfg.fullAt)));
  }
  // 진행 중 표시용 (아직 안 부른 칸은 빼고)
  get liveScore() {
    if (!this.count) return 0;
    return Math.max(0, Math.min(100, Math.round((100 * (this.sum / this.count)) / this.cfg.fullAt)));
  }
}
