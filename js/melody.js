// 악기 멜로디 가이드: 악보 가이드 음표(notes.json)를 부드러운 신디사이저 음으로 반주 위에 얹는다.
// 노래방 반주기가 멜로디를 신스·피아노 소리로 같이 들려주는 것처럼, 원곡 AI 보컬 없이도 멜로디를 귀로 따라갈 수 있게 한다.
// 앱 재생(AudioContext)과 렌더 도구(OfflineAudioContext)가 이 함수를 그대로 써서 두 소리가 같다. 외부 파일·CDN 없음(오실레이터만).

export const MELODY_REL_DB = -9;   // 반주(mr) 평균 소리 크기보다 몇 dB 작게 (음이 나는 구간의 평균이 이 값에 오게 맞춤)
const UNIT_RMS = 0.2545;           // 이득 1일 때 음이 나는 구간의 평균 소리 크기(RMS, 측정값: tools/measure_melody.py)

// 블록 → 연주할 음 [{s, e, m}] (어림 블록(플래그 2)은 뺌, 옥타브 이동 shift 적용)
export function melodyNotes(blocks, shift) {
  return blocks.filter((b) => b.fl !== 2).map((b) => ({ s: b.start, e: b.end, m: b.midi + shift }));
}

// 반주 버퍼 평균 소리 크기(RMS)
export function bufferRms(buf) {
  let x = 0, n = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i += 3) { x += d[i] * d[i]; n++; } }
  return Math.sqrt(x / Math.max(1, n));
}

// 멜로디 전체 이득: 반주 RMS보다 MELODY_REL_DB 작게. level = 환경설정에서 고른 배율(기본 1)
export function melodyGain(mrRms, level = 1) {
  return (mrRms * Math.pow(10, MELODY_REL_DB / 20) / UNIT_RMS) * level;
}

// 음 하나: 삼각파 + 톱니파(살짝 어긋나게)를 낮은 통과 거르개로 둥글게, 치자마자 줄어드는 소리(피아노·전자 피아노 느낌)
function playNote(ctx, dest, when, dur, midi) {
  const f = 440 * Math.pow(2, (midi - 69) / 12);
  const o1 = ctx.createOscillator(), o2 = ctx.createOscillator();
  o1.type = "triangle"; o1.frequency.value = f; o1.detune.value = 4;
  o2.type = "sawtooth"; o2.frequency.value = f; o2.detune.value = -4;
  const m2 = ctx.createGain(); m2.gain.value = 0.3;
  const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 0.5;
  lp.frequency.setValueAtTime(Math.min(6500, f * 7), when);
  lp.frequency.exponentialRampToValueAtTime(Math.min(2400, f * 3), when + 0.35); // 치고 나서 점점 둥글어짐
  const env = ctx.createGain();
  const peak = 0.55, sus = 0.32, end = when + dur, rel = 0.09;
  env.gain.setValueAtTime(0.0001, when);
  env.gain.linearRampToValueAtTime(peak, when + 0.008);         // 치는 소리
  env.gain.setTargetAtTime(sus, when + 0.008, 0.14);            // 길게 끌면 줄어들었다 일정하게
  env.gain.setTargetAtTime(0.0001, end, rel / 3);               // 음이 끝나면 부드럽게 끊김
  o1.connect(lp); o2.connect(m2).connect(lp); lp.connect(env).connect(dest);
  o1.start(when); o2.start(when);
  o1.stop(end + rel + 0.05); o2.stop(end + rel + 0.05);
  return [o1, o2];
}

// base = 곡 0초의 오디오 시각, fromT = 지금 곡 시각(그 뒤 음만 연주), 반환 = 멈출 때 쓸 노드들 + 마스터 이득
export function scheduleMelody(ctx, out, notes, { base, fromT = 0, gain }) {
  const master = ctx.createGain();
  master.gain.value = gain;
  master.connect(out);
  const nodes = [];
  const now = ctx.currentTime;
  for (const n of notes) {
    if (n.e <= fromT) continue;
    const s = Math.max(n.s, fromT);
    const when = Math.max(now, base + s);
    const dur = Math.max(0.07, (base + n.e - 0.025) - when); // 다음 음과 살짝 떼어 또박또박
    if (when + dur < now) continue;
    nodes.push(...playNote(ctx, master, when, dur, n.m));
  }
  return { master, nodes };
}
