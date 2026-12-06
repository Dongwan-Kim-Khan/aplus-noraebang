// 내 노래: 사용자가 기기에서 직접 넣은 곡. 서버 없이 이 브라우저(IndexedDB)에만 저장한다.
// 기록 하나 = { id: "my_…", song: {number,title,artist,info,lines,end,lyricOffset}, mr: [Blob…](반주 조각, 합쳐서 틂), vocal: Blob|null, notes: [음정], preview: Blob|null(미리듣기 wav), created }
const DB = "aplus-mysongs", STORE = "songs";
export const isMine = (id) => String(id).startsWith("my_");

function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "id" });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function run(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(STORE, mode), st = t.objectStore(STORE);
    const req = fn(st);
    t.oncomplete = () => { res(req && req.result); d.close(); };
    t.onerror = t.onabort = () => { rej(t.error); d.close(); };
  });
}
export const listMySongs = () => run("readonly", (st) => st.getAll()).then((a) => a || []);
export const getMySong = (id) => run("readonly", (st) => st.get(id));
export const putMySong = (rec) => run("readwrite", (st) => st.put(rec));
export const deleteMySong = (id) => run("readwrite", (st) => st.delete(id));

// ---------- zip 풀기 (Flow Music '스템' zip: 저장만 된 zip / 압축 zip 둘 다) ----------
export async function unzip(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let e = buf.length - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("zip 파일이 아니에요");
  const n = dv.getUint16(e + 10, true);
  let p = dv.getUint32(e + 16, true);
  const out = [], dec = new TextDecoder();
  for (let i = 0; i < n && dv.getUint32(p, true) === 0x02014b50; i++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + xl + cl;
    if (name.endsWith("/") || /(^|\/)(__MACOSX|\.)/.test(name)) continue;
    const s = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
    const data = buf.slice(s, s + csize);
    let b;
    if (method === 0) b = new Blob([data]);
    else if (method === 8 && typeof DecompressionStream !== "undefined") b = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
    else continue;
    out.push(new File([b], name.split("/").pop(), { type: mimeOf(name) }));
  }
  return out;
}
const mimeOf = (n) => ({ mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac", webm: "audio/webm" }[(n.split(".").pop() || "").toLowerCase()] || "");
export const isAudioName = (n) => /\.(mp3|m4a|aac|wav|ogg|oga|flac|webm|mp4)$/i.test(n);
export const looksVocal = (n) => /vocal|voice|acapella|a_cappella|보컬|목소리/i.test(n);

// ---------- 소리 읽기: 조각 여러 개면 더해서 하나로 (한 번에 하나씩 풀어서 메모리 아낌) ----------
export async function decodeParts(ctx, blobs, onStep) {
  let acc = null;
  for (let k = 0; k < blobs.length; k++) {
    onStep && onStep(k, blobs.length);
    const b = await ctx.decodeAudioData(await blobs[k].arrayBuffer());
    if (!acc) {
      if (blobs.length === 1) return b;
      acc = new AudioBuffer({ numberOfChannels: Math.max(2, b.numberOfChannels), length: b.length, sampleRate: b.sampleRate });
    }
    if (b.length > acc.length) { // 더 긴 조각: 늘린 새 버퍼로 옮김
      const big = new AudioBuffer({ numberOfChannels: acc.numberOfChannels, length: b.length, sampleRate: acc.sampleRate });
      for (let c = 0; c < acc.numberOfChannels; c++) big.getChannelData(c).set(acc.getChannelData(c));
      acc = big;
    }
    for (let c = 0; c < acc.numberOfChannels; c++) {
      const o = acc.getChannelData(c), x = b.getChannelData(Math.min(c, b.numberOfChannels - 1));
      for (let i = 0; i < x.length; i++) o[i] += x[i];
    }
  }
  return acc;
}

// ---------- 가사 ----------
// LRC([01:23.45]가사) 이면 줄마다 시작 시각을 그대로 쓴다. 시각 붙은 줄이 절반 넘어야 LRC로 봄
export function parseLyrics(text) {
  const rows = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const tag = /^\[(\d{1,2}):(\d{1,2}(?:[.:]\d{1,3})?)\]\s*/;
  const timed = rows.filter((r) => tag.test(r));
  if (timed.length >= Math.max(1, rows.length / 2)) {
    const out = [];
    for (const r of timed) {
      const m = tag.exec(r), t = Number(m[1]) * 60 + Number(m[2].replace(":", ".")), txt = r.replace(tag, "").replace(/<\d+:\d+(?:\.\d+)?>/g, "").trim();
      if (txt) out.push({ text: txt, start: t });
    }
    return { lrc: true, lines: out.sort((a, b) => a.start - b.start) };
  }
  return { lrc: false, lines: rows.filter((r) => !/^\[[a-z]+:.*\]$/i.test(r)).map((text) => ({ text })) };
}
const chars = (s) => Math.max(1, (s.match(/[가-힣A-Za-z0-9]/g) || []).length);
// 끝 시각이 없는 줄: 다음 줄 바로 앞까지, 글자 수로 어림(한 자 0.32초, 최소 1.2초)
export function fillEnds(items, songEnd) {
  items.forEach((it, i) => {
    if (it.end != null && it.end > it.start + 0.15) return;
    const guess = it.start + Math.max(1.2, chars(it.text) * 0.32);
    const next = items[i + 1] ? items[i + 1].start - 0.12 : songEnd - 0.2;
    it.end = Math.max(it.start + 0.3, Math.min(guess, next));
  });
  return items;
}
// 줄 [{text,start,end}] → song.json 줄(낱말 시각은 글자 수대로 나눔)
export function buildLines(items) {
  return items.map(({ text, start, end }) => {
    const ws = text.trim().split(/\s+/), n = ws.map(chars), tot = n.reduce((a, b) => a + b, 0);
    let t = start;
    const words = ws.map((w, i) => { const d = (end - start) * n[i] / tot; const o = { text: w, start: +t.toFixed(3), end: +(t + d).toFixed(3) }; t += d; return o; });
    return { start: words[0].start, end: words.at(-1).end, words };
  });
}
// 후렴 찾기: 같은 줄이 곡 안에 두 번 넘게 나오고, 그런 줄이 2줄 넘게 이어지면 후렴 덩어리 (part/sec — 후렴 점프·미리듣기용)
export function tagParts(lines) {
  const key = (ln) => ln.words.map((w) => w.text).join("").replace(/[^가-힣A-Za-z0-9]/g, "");
  const cnt = new Map();
  lines.forEach((ln) => cnt.set(key(ln), (cnt.get(key(ln)) || 0) + 1));
  const rep = lines.map((ln) => cnt.get(key(ln)) > 1);
  const isCh = rep.map((r, i) => r && (rep[i - 1] || rep[i + 1]));
  let sec = -1, chFirst = null;
  lines.forEach((ln, i) => {
    const part = isCh[i] ? "chorus" : "verse", k = key(ln), prev = lines[i - 1];
    // 새 덩어리: 첫 줄 / 후렴↔절이 바뀜 / 5초 넘게 쉼 / 후렴 첫 줄이 다시 나옴(후렴 두 번 연달아)
    if (!prev || part !== prev.part || ln.start - prev.end > 5 || (part === "chorus" && k === chFirst)) { sec++; if (part === "chorus") chFirst = k; }
    ln.part = part; ln.sec = sec;
  });
  return lines;
}

// ---------- 미리듣기 wav (20초, 22kHz 스테레오 16비트 ≈ 1.7MB) ----------
export async function makePreview(mr, vocal, t0, dur = 20) {
  dur = Math.max(3, Math.min(dur, mr.duration - t0));
  const sr = 22050, oc = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
  const g = oc.createGain();
  g.gain.setValueAtTime(0, 0); g.gain.linearRampToValueAtTime(1, 0.3);
  const fo = Math.min(2.5, dur * 0.15);
  g.gain.setValueAtTime(1, dur - fo); g.gain.linearRampToValueAtTime(0, dur);
  g.connect(oc.destination);
  for (const b of [mr, vocal]) { if (!b) continue; const s = oc.createBufferSource(); s.buffer = b; s.connect(g); s.start(0, t0, dur); }
  const out = await oc.startRendering();
  // 소리 크기 맞추기(제일 큰 소리를 -3dB 쯤으로)
  let peak = 1e-6;
  for (let c = 0; c < 2; c++) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i])); }
  return wavBlob(out, Math.min(4, 0.7 / peak));
}
function wavBlob(buf, gain = 1) {
  const ch = buf.numberOfChannels, n = buf.length, ab = new ArrayBuffer(44 + n * ch * 2), v = new DataView(ab);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n * ch * 2, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, buf.sampleRate, true); v.setUint32(28, buf.sampleRate * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * ch * 2, true);
  const data = [...Array(ch)].map((_, c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const x = Math.max(-1, Math.min(1, data[c][i] * gain)); v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); o += 2; }
  return new Blob([ab], { type: "audio/wav" });
}
