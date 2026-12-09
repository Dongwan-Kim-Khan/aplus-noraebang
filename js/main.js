// 에쁠노래방 — 노래 시간 기준으로 가사·음정 바·점수·100점 화면을 그린다.
// 모든 화면은 render(t) 하나가 시간만 보고 그린다(CSS 애니메이션 없음) → 마이크로 부를 때·녹음 다시 재생·한 장씩 렌더가 똑같이 나온다.
import { HOP, analyzeBuffer, segmentNotes, MicPitch } from "./pitch.js";
import { Scorer, foldDistance } from "./score.js";
import { romanizeLine } from "./romanize.js";
import { layoutMachine, renderMachine } from "./machine.js";
import { isMine, listMySongs, getMySong, deleteMySong, decodeParts } from "./mysongs.js";
import { createMaker } from "./maker.js";
import { buildItems, decide } from "./quiz.js";
import { melodyNotes, melodyGain, bufferRms, scheduleMelody } from "./melody.js";

const $ = (s, el = document) => el.querySelector(s);
const qs = new URLSearchParams(location.search);
const MANUAL = qs.get("clock") === "manual";
const NO_BG = qs.get("bg") === "0"; // 배경 영상 없이 투명하게 (렌더 후 ffmpeg로 배경을 깔 때)
const ASPECTS = { "16:9": [1920, 1080], "9:16": [1080, 1920], "4:5": [1080, 1350], "3:4": [1080, 1440], "1:1": [1080, 1080] };
const IOS = /iP(ad|hone|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); // 아이패드는 맥처럼 보임
const TOUCH = matchMedia("(pointer: coarse)").matches; // 아이패드·폰: 숨은 입력칸에 저절로 초점 주면 화면 자판이 튀어나옴
// '화면 맞춤': 기기 화면 비율 그대로(아이패드 4:3, 폰 세로 등) — 가로면 너비 1920, 세로면 너비 1080 기준
function autoSize() {
  const r = innerWidth / Math.max(1, innerHeight);
  if (r >= 1) { const rr = Math.min(2.4, Math.max(1.2, r)); return [1920, Math.round(1920 / rr)]; }
  return [1080, Math.round(1080 / Math.max(0.42, r))];
}

let CFG, SONG, SONG_DIR, notes = [], refMidi, scorer, totalFrames;
let bars = null, NJ = null; // 악보 가이드(notes.json): bars = 화면에 그리는 모든 블록, notes = 그중 점수에 넣는 블록(같은 객체). notes.json이 없으면 bars=null → 예전 음정 막대
let W = 1920, H = 1080, L = {};
const audio = { ctx: null, buf: {}, nodes: [], t0: 0, playing: false, paused: false, outLat: 0 };
let mode = "live", userFrames = null, mic = null, rec = null, recChunks = [], recInfo = null, lastMicF = -1;
let manualT = 0, scorePhase = { scheduled: false, final: null }, takeBuf = null, takeName = "", takeOffset = 0;
let lineEls = [], pages = [];
// 노래방 기계 상태: idle(대기) → 번호/노래 찾기 → song(노래·점수) → 다음 예약곡 또는 idle
const M = { state: "idle", input: "", inputAt: 0, flash: null, popup: null, queue: [], search: null, current: null, busy: false };
let CATALOG = [], takeSong = null;
let ASPECT = "16:9", takeAudible = true, micId = "", micDevices = [], micLevel = 0, micWarned = false;
// 전체 화면: 아이패드 사파리는 webkit 접두어, 아이폰은 없음(홈 화면에 추가하면 처음부터 전체 화면)
const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
const fsReq = () => { const d = document.documentElement; const f = d.requestFullscreen || d.webkitRequestFullscreen; return f ? Promise.resolve(f.call(d)).catch(() => {}) : Promise.resolve(); };
const fsExit = () => { const f = document.exitFullscreen || document.webkitExitFullscreen; return f && fsEl() ? Promise.resolve(f.call(document)).catch(() => {}) : Promise.resolve(); };
const ST = { open: false, col: 0, cat: 0, item: 0, val: 0, num: 0 }; // 환경설정 화면
const songCache = new Map();
// 퀴즈 모드(가사 속 용어를 두 보기 중 맞는 쪽으로 부르기). on = 환경설정·주소(?quiz=1)·config. items = 지금 곡의 문제(곡을 읽을 때 만든다)
const QUIZ = { on: false, bank: null, items: [], heard: [], recog: null, wanted: false, state: "off", errs: 0, picks: null };
let SONG_ID = "";
let LISTEN = false; // 듣기 모드: 원곡 보컬 크게 + 반주, 가사·악보·퀴즈 정답만 흐름(마이크·점수·판정 없음). 처음 듣는 곡 익히기용
const SCORE_LAG = 0.15; // 마이크 점수는 이만큼 늦게 매김(초)
let SYNC_MS = 0; // 소리 지연 보정(밀리초): 화면(가사·악보)이 들리는 소리보다 빠르면 +. 이 기기에 저장
const INTRO = qs.get("intro") === "1"; // 한 장씩 렌더에서 t<0 = 번호 누르고 시작하는 장면

// ---------- 불러오기 ----------
async function loadJSON(u) { const r = await fetch(u); if (!r.ok) throw new Error(u + " " + r.status); return r.json(); }
async function loadAudio(u) {
  const r = await fetch(u);
  if (!r.ok) throw new Error(u + " " + r.status);
  return audio.ctx.decodeAudioData(await r.arrayBuffer());
}
// 상태 글: 숨은 #status(렌더 도구가 읽음) + '준비 중' 안내 상자가 떠 있으면 그 안에
function status(s) { $("#status").textContent = s; if (M.popup && M.popup.live) M.popup.body = s; }

async function init() {
  const boot = (s) => { window.__boot = s; }; // 첫 화면이 안 뜰 때 어느 단계에서 멈췄는지(splash.js가 보여 줌, 12/9 아이패드 검정 화면)
  const upTo = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]); // 기기에 따라 안 끝나는 대기(글꼴·저장소)는 시간 제한
  boot("글꼴");
  // 글꼴 하나가 실패해도(기기에 없는 글꼴 = Safari NetworkError) 멈추지 않음: 실패는 기본 글꼴로
  await upTo(Promise.all([['128px "BHS"', "가a"], ['700 50px "NotoKR", "Noto Sans KR"', "가a"], ['300 50px "NotoKR", "Noto Sans KR"', "가a"], ['500 50px "NotoKR", "Noto Sans KR"', "가a"], ['700 50px "Teko"', "0123456789"]].map(([f, tx]) => document.fonts.load(f, tx).catch((e) => console.warn("글꼴", f, e)))), 4000);
  boot("설정");
  CFG = await loadJSON("config.json");
  if (qs.get("force")) CFG.scoring.forceScore = Number(qs.get("force"));
  { // 퀴즈 모드 켜짐: 주소(?quiz=1·0) > 이 기기에 저장한 환경설정 > config.json
    let saved = null; try { saved = localStorage.getItem("aplus.quiz"); } catch (e) {}
    QUIZ.on = qs.has("quiz") ? qs.get("quiz") !== "0" : saved != null ? saved === "1" : !!CFG.quiz?.enabled;
    QUIZ.bank = await loadJSON("songs/quiz_bank.json").catch(() => null);
  }
  { // 멜로디 가이드(없음·악기·원곡 보컬)와 소리 지연 보정: 주소(?melody=) > 이 기기에 저장한 환경설정 > config.json
    let sv = null, sy = null; try { sv = localStorage.getItem("aplus.melody"); sy = localStorage.getItem("aplus.sync"); } catch (e) {}
    const m = qs.get("melody") || sv || CFG.melody?.mode || "instrument";
    const [mm, vv] = String(m).split(":");
    CFG.melodyMode = ["none", "instrument", "vocal"].includes(mm) ? mm : "instrument";
    if (vv && Number(vv) > 0) CFG.guideVocalVolume = Number(vv);
    if (!CFG.guideVocalVolume) CFG.guideVocalVolume = 0.3;
    CFG.melodyLevel = CFG.melody?.level ?? 1;
    SYNC_MS = qs.has("sync") ? Number(qs.get("sync")) || 0 : Number(sy) || 0;
  }
  boot("소리 장치");
  audio.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "interactive" });
  boot("곡 목록");
  let songs = ["demo"];
  try { songs = (await loadJSON("songs/index.json")).songs; } catch (e) {}
  // 곡 목록(번호·제목·가수): 각 곡 song.json에서
  CATALOG = (await Promise.all(songs.map(async (id) => {
    try { const j = await loadJSON(`songs/${id}/song.json`); return { id, no: String(j.number || ""), title: j.title, artist: j.artist || "", preview: j.preview ? `songs/${id}/${j.preview}` : null }; } catch (e) { return null; }
  }))).filter(Boolean);
  boot("내 노래");
  try { for (const r of (await upTo(listMySongs(), 3000)) || []) CATALOG.push(mineEntry(r)); } catch (e) { console.warn("내 노래를 못 읽음", e); }
  boot("화면");
  sortCatalog();
  const songId = qs.get("song") || CFG.defaultSong;
  mode = qs.get("mode") || "live";
  const asp = qs.get("aspect") || CFG.aspect;
  const take = qs.get("take");
  // 한 장씩 렌더·녹음 다시 재생·?song= 일 때만 곡을 미리 읽는다. 그냥 열면 곡 목록부터 바로(폰·아이패드에서 첫 화면이 빨리 뜨게)
  if (MANUAL || take || qs.get("song")) await loadSong(songId);
  else SONG = { title: "", subtitle: "", artist: "", info: [], lines: [], end: 1 };
  setAspect(asp);
  if (take) { takeName = take; takeSong = takeSongOf(take); takeBuf = await loadAudio(take); await prepareTake(); await loadQuizPicks(take); }
  if (qs.has("offset")) { takeOffset = Number(qs.get("offset")); if (takeBuf) await prepareTake(); }
  if (MANUAL && mode === "replay") quizReset(0); // 한 장씩 렌더: 녹음의 퀴즈 답을 미리 채워 둠
  maker = createMaker({
    ctx: () => audio.ctx,
    nextNumber: nextMineNumber,
    onSaved: (rec) => { // 저장한 곡을 목록에 넣고, 노래찾기에서 그 곡을 골라 둠(미리듣기 바로)
      const e = mineEntry(rec);
      CATALOG.push(e); sortCatalog();
      openSearch();
      M.search.sel = Math.max(0, searchRows().indexOf(e)); PV.touched = true;
      popup("내 노래 추가", `${e.no} ${e.title}\n노래찾기에 넣었어요`, 2.5);
    },
    onClose: () => { if (!M.search && M.state === "idle") openSearch(); },
  });
  maker.layout(W, H, L.land);
  bindUI();
  if (MANUAL) {
    M.state = "song"; M.current = CATALOG.find((c) => c.id === songId) || { id: songId, no: String(SONG.number || ""), title: SONG.title, artist: SONG.artist };
    await seekManual(Number(qs.get("t") || 0));
  } else { goIdle(); requestAnimationFrame(loop); }
  boot("ok");
  if (qs.get("debug") === "1") { // 기기 진단(아이패드 소리 등): 왼쪽 위에 소리 장치·소리 세션·마이크 상태
    const d = document.createElement("div");
    d.style.cssText = "position:fixed;left:8px;top:8px;z-index:99999;background:rgba(0,0,0,.75);color:#fff;font:14px/1.4 monospace;padding:6px 10px;border-radius:8px;pointer-events:none;white-space:pre";
    document.body.appendChild(d);
    setInterval(() => { d.textContent = `소리 장치: ${audio.ctx?.state}  ${audio.ctx?.sampleRate}Hz
소리 세션: ${navigator.audioSession ? navigator.audioSession.type : "없음"}
마이크: ${mic ? "켜짐 " + micLevel.toFixed(3) : "꺼짐"}  듣기: ${LISTEN}
아이패드: ${IOS}  t=${M.state === "song" ? songTime().toFixed(1) : "-"}`; }, 300);
  }
}

// 내 노래(이 기기에 저장한 곡) → 곡 목록 한 줄
function mineEntry(r) { return { id: r.id, no: String(r.song.number), title: r.song.title, artist: r.song.artist || "", preview: r.preview ? URL.createObjectURL(r.preview) : null, mine: true }; }
function sortCatalog() { CATALOG.sort((a, b) => Number(a.no) - Number(b.no)); }
const nextMineNumber = () => String(Math.max(90000, ...CATALOG.filter((c) => c.mine).map((c) => Number(c.no))) + 1);
let maker = null;
function openMaker() {
  if (M.state === "song") cancelSong();
  ST.open = false; closeSearch(); stopPreview();
  maker.open();
}
async function deleteMine(id) {
  M.popup = null;
  if (M.current?.id === id && M.state === "song") return popup("안내", "부르는 중인 곡은 지울 수 없어요", 2);
  try { await deleteMySong(id); } catch (e) { return popup("지우지 못했어요", String(e.message || e), 3); }
  const i = CATALOG.findIndex((c) => c.id === id);
  if (i >= 0) { if (CATALOG[i].preview) URL.revokeObjectURL(CATALOG[i].preview); CATALOG.splice(i, 1); }
  songCache.delete(id); PV.bufs.delete(id);
  M.queue = M.queue.filter((q) => q.id !== id);
  popup("내 노래 지우기", "지웠어요", 1.6);
}

// 곡 파일 읽기 + 원곡 보컬 음정 분석 (한 번 한 곡은 기억해 둠 → 번호를 다 누르면 미리 읽어서 시작이 바로 됨)
function fetchSong(id) {
  if (songCache.has(id)) return songCache.get(id);
  const p = (async () => {
    if (isMine(id)) { // 내 노래: 이 기기(IndexedDB)에서 — 반주 조각은 합쳐서, 음정은 저장할 때 분석해 둔 것
      const rec = await getMySong(id);
      if (!rec) throw new Error("내 노래를 찾을 수 없어요");
      const mr = await decodeParts(audio.ctx, rec.mr, (k, n) => status(`곡 읽는 중 ${k + 1}/${n}`));
      const vocal = rec.vocal ? await audio.ctx.decodeAudioData(await rec.vocal.arrayBuffer()) : null;
      const song = { ...rec.song, mr: "", vocal: rec.vocal ? "vocal" : "", background: null, end: rec.song.end || mr.duration };
      return { id, dir: `my/${id}/`, song, mr, vocal, notes: (rec.notes || []).map((n) => ({ ...n })), nj: null };
    }
    const dir = `songs/${id}/`;
    const song = await loadJSON(dir + "song.json");
    const [mr, vocal] = await Promise.all([loadAudio(dir + song.mr), song.vocal ? loadAudio(dir + song.vocal) : null]);
    song.end = song.end || mr.duration;
    let nts = [];
    if (song.pitch) nts = (await loadJSON(dir + song.pitch)).notes;
    else if (vocal) nts = segmentNotes(await analyzeBuffer(vocal, { onProgress: (pr) => status(`원곡 보컬 음정 분석 ${Math.round(pr * 100)}%`) }));
    const nj = song.notes ? await loadJSON(dir + song.notes).catch(() => null) : null; // 악보 가이드 음표(없으면 예전 음정 막대)
    return { id, dir, song, mr, vocal, notes: nts, nj };
  })();
  p.catch(() => songCache.delete(id));
  songCache.set(id, p);
  return p;
}

async function loadSong(id) {
  status("곡 불러오는 중…");
  const c = await fetchSong(id);
  SONG_DIR = c.dir;
  SONG_ID = id;
  SONG = c.song;
  audio.buf.mr = c.mr; audio.buf.vocal = c.vocal;
  totalFrames = Math.ceil((SONG.end + 1) / HOP);
  const sc = CFG.scoreScreen;
  if (audio.buf.fanfare === undefined) {
    audio.buf.fanfare = sc.fanfare ? await loadAudio(sc.fanfare).catch(() => null) : null;
    for (const m of sc.messages) if (m.voice) m._buf = await loadAudio(m.voice).catch(() => null);
  }
  NJ = c.nj && Array.isArray(c.nj.blocks) && c.nj.blocks.length ? c.nj : null;
  if (NJ) { // 악보 가이드: 블록을 그리고, 점수도 같은 블록(어림 블록 제외)과 견준다
    bars = NJ.blocks.map(([s, e, m, t, fl]) => ({ start: s, end: e, midi: m, text: t, fl }));
    notes = bars.filter((b) => b.fl !== 2);
    const ms = bars.map((b) => b.midi).sort((a, b) => a - b);
    NJ.lo = ms[Math.floor(ms.length * 0.03)] - 1; NJ.hi = ms[Math.ceil(ms.length * 0.97) - 1] + 1;
    if (NJ.hi - NJ.lo < 9) { const mid = (NJ.hi + NJ.lo) / 2; NJ.lo = mid - 4.5; NJ.hi = mid + 4.5; }
    NJ.mrRms = bufferRms(c.mr);
  } else { bars = null; notes = c.notes; }
  scorer = new Scorer(notes, totalFrames, CFG.scoring, NJ ? pitchMask(c.notes, totalFrames) : null);
  userFrames = new Float32Array(totalFrames).fill(NaN);
  buildLyrics();
  const bg = $("#bg");
  if (NO_BG) { bg?.remove(); document.documentElement.style.background = "transparent"; document.body.style.background = "transparent"; $("#stage").style.background = "transparent"; }
  else if (MANUAL) setBackground(SONG.background ? SONG_DIR + SONG.background : CFG.background);
  $("#dim").style.opacity = CFG.backgroundDim || 0;
  status(`${SONG.title} · ${bars ? "악보 블록" : "음정 막대"} ${(bars || notes).length}개 · ${SONG.end.toFixed(1)}초`);
}
function setBackground(u) {
  const bg = $("#bg");
  if (!bg || NO_BG) return;
  const abs = new URL(u, location.href).href;
  if (bg.src !== abs) bg.src = abs;
}

// 채점할 칸: 예전 음정 막대(pitch.json = 마이크와 같은 pitchy 검출기가 원곡에서 음정을 잡은 칸)에 드는 칸만. 블록 전체를 채점하면 마이크가 못 잡는 자음·쉼 칸이 '못 불렀음'이 된다(score.js 설명)
function pitchMask(pn, frames) {
  if (!pn || !pn.length) return null;
  const m = new Uint8Array(frames);
  for (const n of pn) for (let f = Math.round(n.start / HOP); f < Math.round(n.end / HOP) && f < frames; f++) m[f] = 1;
  return m;
}

// ---------- 가사 준비 ----------
function buildLyrics() {
  const box = $("#lyrics");
  box.innerHTML = "";
  const off = SONG.lyricOffset || 0;
  const lines = SONG.lines.map((ln) => ({
    ...ln, start: ln.start + off, end: ln.end + off,
    words: ln.words.map((w) => ({ ...w, start: w.start + off, end: w.end + off })),
  }));
  // 퀴즈: 이 곡에 붙는 문제를 가사 줄에 연결(보기 폭을 재서 가사 칸 폭에 넣는다)
  QUIZ.items = QUIZ.on && SONG_ID ? buildItems(Array.isArray(SONG.quiz) ? { sets: [{ songs: [SONG_ID], items: SONG.quiz }] } : QUIZ.bank, SONG_ID, lines) : []; // 내 노래는 저장할 때 붙인 문제(song.quiz)
  QUIZ.heard = [];
  for (const q of QUIZ.items) { q.judgeAt = Math.min(q.judgeAt, SONG.end - 0.05); lines[q.li].q = q; const [wa, wb] = q.opts.map((o) => measureEm(o) * QO_SCALE + QO_PAD + QO_AB); q.wEm = [wa, wb]; q.em = Math.max(wa, wb) + 2 * QO_EDGE; } // 보기 둘을 위아래로 쌓음(12/9 사용자: 가로로 두 개면 둘 다 읽어야 하나 싶음) → 자리 폭 = 긴 보기 하나
  // 페이지: 5초 넘게 쉬면 새 페이지(위 칸부터 다시)
  pages = [];
  lines.forEach((ln, i) => {
    if (!i || ln.start - lines[i - 1].end > 5) pages.push({ lines: [] });
    pages[pages.length - 1].lines.push(ln);
  });
  const lead = CFG.lyrics.leadSeconds;
  const holdOf = (ln) => (ln.q ? Math.min(ln.q.judgeAt + QUIZ_HOLD, SONG.end) : 0);
  let prevEnd = -1;
  pages.forEach((pg, pi) => {
    const first = pg.lines[0];
    const lastEnd = pg.lines[pg.lines.length - 1].end;
    pg.show = Math.max(0, first.start - (pi === 0 ? Math.min(lead, 3.0) : lead), prevEnd + 0.4); // 첫 쪽: 3·2·1이 1초씩 보이게 3초 전
    pg.first = first.start;
    pg.lines.forEach((ln, k) => {
      ln.slot = k % 2;
      // 퀴즈 줄은 판정 결과가 보일 때까지(+QUIZ_HOLD초) 그 자리를 비우지 않는다
      ln.show = k < 2 ? pg.show : Math.min(Math.max(pg.lines[k - 2].end + 0.3, holdOf(pg.lines[k - 2])), ln.start - 0.4);
    });
    pg.lines.forEach((ln, k) => {
      ln.hide = pg.lines[k + 2] ? pg.lines[k + 2].show : Math.max(holdOf(ln), pi === pages.length - 1 ? Math.min(lastEnd + 1.2, SONG.end) : lastEnd + 0.5);
    });
    prevEnd = Math.max(lastEnd, ...pg.lines.map(holdOf));
  });
  lineEls = [];
  for (const ln of lines) {
    const el = document.createElement("div");
    el.className = "line" + (ln.slot ? " right" : "");
    const color = ln.color === "alt" ? CFG.lyrics.altColor : (ln.color || CFG.lyrics.sungColor);
    const q = ln.q || null;
    const parts = lineParts(ln, q);
    const qhtml = q ? `<div class="qbox">${q.opts.map((o, k) => `<span class="qo" data-k="${k}" style="width:${(Math.max(...q.wEm) / QO_SCALE).toFixed(4)}em"><b class="ab">${k ? "B" : "A"}</b><span class="qt">${esc(o)}</span><i class="mk"></i></span>`).join("")}</div>` : "";
    el.innerHTML = `<div class="kor"><span class="base">${parts.html}</span><span class="fill" style="color:${color}">${parts.html}</span>${qhtml}</div>` +
      (CFG.lyrics.romanization ? `<div class="rom">${esc(q ? romanizeLine(parts.tokens.filter(Boolean)) : ln.roman || romanizeLine(ln.words.map((w) => w.text)))}</div>` : "");
    el.style.visibility = "hidden";
    box.appendChild(el);
    lineEls.push({ el, ln, q, qbox: $(".qbox", el), qstate: "", fill: $(".fill", el), wordEls: [...el.querySelectorAll(".base .w")], kor: $(".kor", el) });
  }
}
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

// ---------- 퀴즈 가사 줄 ----------
const QUIZ_HOLD = 1.2; // 판정 뒤 결과를 더 보여 주는 시간(초)
const QO_SCALE = 0.76, QO_PAD = 0.34, QO_GAP = 0.1, QO_EDGE = 0.08, QO_AB = 0.66; // QO_AB: 보기 앞 A·B 딱지 자리(가사 em, 12/9 사용자: 둘 중 하나 고르는 거라는 걸 바로 알게) // 보기 글자 크기(가사 글자의 배)·보기 안 여백·보기 사이·바깥 여백(em)
let _qprobe = null;
function measureEm(text) { // 가사 글꼴 1em일 때 글자 폭
  if (!_qprobe) { _qprobe = document.createElement("span"); _qprobe.style.cssText = "position:absolute;visibility:hidden;font-family:BHS;font-size:100px;white-space:nowrap;letter-spacing:.01em"; document.body.appendChild(_qprobe); }
  _qprobe.textContent = text;
  return _qprobe.offsetWidth / 100;
}
// 가사 줄 → 낱말 칸 html. 퀴즈 줄은 정답 글자 자리에 빈 칸(.qph, 폭 q.em)을 넣고 보기 상자는 그 위에 얹는다.
// 낱말 칸(.w)은 그대로 하나씩 둬서 색 채우기 시각이 안 어긋난다(정답이 두 낱말에 걸치면 뒤 낱말 앞 띄어쓰기를 뺌).
function lineParts(ln, q) {
  const tokens = ln.words.map((w) => w.text);
  let html = "", text = "";
  const plain = tokens.map((tx, i) => {
    if (!q || i < q.a || i > q.b) return tx;
    if (i === q.a) return q.prefix + (q.a === q.b ? q.suffix : "");
    return i === q.b ? q.suffix : "";
  });
  tokens.forEach((tx, i) => {
    const inRange = q && i >= q.a && i <= q.b;
    let inner = esc(plain[i]);
    if (inRange && i === q.a) inner = esc(q.prefix) + `<i class="qph" style="width:${q.em}em"></i>` + (q.a === q.b ? esc(q.suffix) : "");
    const sep = i > 0 && !(q && i > q.a && i <= q.b) ? " " : "";
    html += sep + `<span class="w">${inner}</span>`;
    text += sep + plain[i];
  });
  return { html, tokens: plain, text }; // text = 정답 글자를 뺀 글(폭 재기용)
}

// ---------- 화면 배치 (1920×1080 설계 단위) ----------
function setAspect(a) {
  ASPECT = a;
  if (/^\d+x\d+$/.test(a)) [W, H] = a.split("x").map(Number);
  else if (a === "auto") [W, H] = autoSize();
  else [W, H] = ASPECTS[a] || ASPECTS["16:9"];
  const st = $("#stage");
  st.style.width = W + "px"; st.style.height = H + "px";
  layout();
  fit();
}
function fit() {
  const s = Math.min(innerWidth / W, innerHeight / H);
  const st = $("#stage");
  st.style.transform = `translate(${(innerWidth - W * s) / 2}px, ${(innerHeight - H * s) / 2}px) scale(${s})`;
}
let resizeTimer = 0;
addEventListener("resize", () => {
  fit();
  // 화면 맞춤이면 기기를 돌렸을 때 비율을 다시 잡는다
  if (ASPECT === "auto" && SONG) { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { const [w, h] = autoSize(); if (w !== W || h !== H) setAspect("auto"); }, 250); }
});

function px(el, o) { for (const k in o) el.style[k] = typeof o[k] === "number" ? o[k] + "px" : o[k]; }

function layout() {
  const land = W / H >= 1.2;
  const s = land ? Math.min(W / 1920, H / 1080) : W / 1080;
  const sx = W / 1920;
  L = { land, s };
  // 가사: 가장 긴 줄이 화면 안에 들어가게 글자 크기 결정
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;font-family:BHS;font-size:154px;white-space:nowrap";
  document.body.appendChild(probe);
  let maxW = 0;
  for (const { ln, q } of lineEls) { probe.textContent = q ? lineParts(ln, q).text : ln.words.map((w) => w.text).join(" "); maxW = Math.max(maxW, probe.offsetWidth + (q ? q.em * 154 : 0)); } // 퀴즈 줄은 보기 상자 폭까지 넣어서 화면 안에 맞춘다
  probe.remove();
  let k; // 154px(글자 높이 117px) 대비 배율
  if (land) k = Math.min(H / 1080, (W * 0.82) / Math.max(1, maxW));
  else k = Math.min(1.1 * W / 1080, (W * 0.88) / Math.max(1, maxW));
  const kor = 154 * k, rom = 63 * k;
  // 잰 값: 1줄 한글 윗선 417, 로마자 582, 2줄 한글 712, 로마자 871, 1줄 왼쪽 256, 2줄 오른쪽 끝 1685 (1080 높이 기준)
  const GK = 0.02, GR = 0.13; // 글자 상자 윗변 → 실제 글자 윗선 (BHS / Noto 굵게, 스크린샷 실측)
  let top0, x0, x1;
  // 퀴즈 곡(12/9 사용자: "글자가 너무 작아, 줄 간격을 늘리고"): 보기 상자를 가사 글자 가까이 키우고 위아래로 쌓으니 줄 사이·로마자 간격을 넓힌다.
  // 보기 상자는 글자 가운데(.40em) 기준 위로 .45em, 아래로 1.25em → 로마자 1.29em, 다음 줄 2.12em(퀴즈 없는 곡은 TJ 실측 그대로).
  const QZ = lineEls.some((le) => le.q);
  const RG = QZ ? 336 : 295, RO0 = QZ ? 210 : 165, RO1 = QZ ? 210 : 159;
  const laneBottom = H * ((land ? CFG.pitchLane.landscape : CFG.pitchLane.portrait).top + (land ? CFG.pitchLane.landscape : CFG.pitchLane.portrait).height);
  if (land) { top0 = QZ ? Math.max(417 * (H / 1080), laneBottom + 18 * (H / 1080) + 0.45 * kor) : 417 * (H / 1080); x0 = Math.max(256 * sx, (W - maxW * k) * 0.25); x1 = W - Math.max(235 * sx, (W - maxW * k) * 0.25); }
  else { top0 = QZ ? Math.max(H * 0.755 - 589 * k, laneBottom + 18 * (H / 1920) + 0.45 * kor) : H * 0.755 - 518 * k; x0 = W * 0.06; x1 = W * 0.94; }
  const rowY = [top0, top0 + RG * k];
  const romY = [top0 + RO0 * k, top0 + (RG + RO1) * k];
  L.lyr = { kor, rom, rowY, romY, x0, x1, k };
  for (const { el, ln, kor: korEl } of lineEls) {
    const slot = ln.slot;
    korEl.style.fontSize = kor + "px";
    const sh = Math.max(2, 4 * k);
    $(".base", el).style.textShadow = `${sh}px ${sh}px 0 rgba(25,25,30,.78), 0 0 ${2 * k}px rgba(0,0,0,.55)`;
    const r = $(".rom", el);
    if (r) { r.style.fontSize = rom + "px"; r.style.marginTop = (romY[slot] - rowY[slot] - kor * (1 - GK) - rom * GR + kor * 0) + "px"; r.style.textShadow = `${sh * .7}px ${sh * .7}px 0 rgba(25,25,30,.75)`; }
    const top = rowY[slot] - kor * GK;
    if (slot === 0) px(el, { left: x0, top, right: "auto" });
    else px(el, { left: "auto", right: W - x1, top });
  }
  // 낱말 위치 재기 (색 채우기용)
  for (const le of lineEls) {
    le.korW = le.kor.offsetWidth;
    le.wpos = le.wordEls.map((w) => [w.offsetLeft, w.offsetWidth]);
    if (le.q) { const ph = $(".base .qph", le.el); le.qbox.style.left = ph.offsetLeft + "px"; le.qbox.style.width = le.q.em + "em"; }
  }
  // 카운트다운 점
  const d = $("#dots");
  const ds = 22 * k;
  px(d, { left: x0, top: rowY[0] - ds * 2.2, gap: ds * 0.6 + "px" });
  d.querySelectorAll("i").forEach((i) => px(i, { width: ds, height: ds, background: CFG.lyrics.sungColor, boxShadow: `${2 * k}px ${2 * k}px 0 rgba(0,0,0,.5)` }));
  // 3·2·1 숫자: 가로 화면은 첫 줄 왼쪽 빈자리(가사 글자와 같은 높이), 세로 화면은 첫 줄 바로 위
  // Teko 굵게: 숫자 윗선 0.099em(NUM_TOP), 숫자 높이 약 0.6em / 가사 글자(BHS) 높이 = 글자 크기의 0.76
  const cn = $("#count span"), csh = Math.max(2, 4 * k);
  if (land) { const fz = kor * 1.3; px(cn, { fontSize: fz, left: "auto", right: W - (x0 - 80 * k), top: rowY[0] + kor * 0.38 - fz * 0.4 }); }
  else { const fz = kor * 1.8; px(cn, { fontSize: fz, left: x0, right: "auto", top: rowY[0] - 30 * k - fz * 0.69 }); }
  px(cn, { color: CFG.lyrics.sungColor, textShadow: `${csh}px ${csh}px 0 rgba(25,25,30,.78), 0 0 ${2 * k}px rgba(0,0,0,.55)` });

  // 음정 바 자리
  const pl = land ? CFG.pitchLane.landscape : CFG.pitchLane.portrait;
  L.lane = { top: H * pl.top, h: H * pl.height };
  const lane = $("#lane");
  lane.width = W; lane.height = Math.round(L.lane.h);
  px(lane, { top: L.lane.top, width: W, height: L.lane.h });
  lane.style.display = CFG.pitchLane.enabled ? "block" : "none";

  // 실시간 점수 창
  const ls = $("#livescore");
  const qOn = QUIZ.items.length > 0; // 퀴즈 모드: 점수 창 아래에 '퀴즈 n/m' 한 줄 더
  const lw = 190 * s, lh = (92 + (qOn ? 30 : 0)) * s;
  const barBottom = CFG.machine.nowBarDuringSong ? 138 * (land ? s : W / 1500) : 0; // 위쪽 '현재곡' 줄
  px(ls, { left: 30 * s, top: L.lane.top - lh - 12 * s, width: lw, height: lh, borderRadius: 10 * s + "px" });
  if (L.lane.top - lh - 12 * s < barBottom + 8) px(ls, { top: L.lane.top + (L.lane.h - lh) / 2, left: 24 * s }); // 자리 없으면 음정 바 안 왼쪽(지나간 자리)
  $(".lbl", ls).textContent = CFG.liveScore.label;
  px($(".lbl", ls), { fontSize: 22 * s });
  px($(".num", ls), { fontSize: 56 * s });
  px($(".qt", ls), { fontSize: 23 * s, marginTop: 2 * s, display: qOn ? "block" : "none" });
  ls.style.display = CFG.liveScore.enabled ? "flex" : "none";

  // 제목 카드: 잰 값 x180~1725, y246~614, 제목 글자 높이 ~110
  const tc = $("#titlecard .card");
  if (land) px(tc, { left: 180 * sx, top: 246 * s, width: 1545 * sx, height: 368 * s });
  else px(tc, { left: W * 0.05, top: H * 0.3, width: W * 0.9, height: W * 0.9 * 0.42 });
  const ts = land ? s : W / 1500;
  px($(".t", tc), { fontSize: 118 * ts });
  px($(".sub", tc), { fontSize: 46 * ts, marginTop: 10 * ts });
  px($(".artist", tc), { fontSize: 44 * ts, marginTop: 6 * ts });
  $(".t", tc).textContent = SONG.title; $(".sub", tc).textContent = SONG.subtitle || ""; $(".artist", tc).textContent = SONG.artist || "";
  const info = $("#titlecard .info");
  info.innerHTML = (SONG.info || []).map(([a, b]) => `<span><b>${esc(a)}</b>${esc(b)}</span>`).join("");
  const cardBox = tc.getBoundingClientRect ? { l: parseFloat(tc.style.left), t: parseFloat(tc.style.top), w: parseFloat(tc.style.width), h: parseFloat(tc.style.height) } : null;
  px(info, { left: cardBox.l, top: cardBox.t + cardBox.h + 26 * ts, width: cardBox.w, fontSize: 30 * ts, gap: 34 * ts + "px" });
  const lg = $("#logo");
  $(".name", lg).textContent = CFG.appName;
  px(lg, { fontSize: 34 * s, left: W / 2, top: land ? 960 * s : H * 0.9, transform: "translateX(-50%)" });
  px($(".mark", lg), { width: 40 * s, height: 40 * s, fontSize: 24 * s });

  layoutScore();
  layoutMachine(W, H, CFG.appName);
  maker?.layout(W, H, land);
}

const NUM_TOP = 0.099; // Teko 굵게: 글자 상자 윗변 → 숫자 윗선 (실측)
function layoutScore() {
  const land = L.land, s = L.s, sx = W / 1920;
  const ss = $("#scorescreen");
  const neon = $("#neon");
  neon.width = W; neon.height = H;
  px(neon, { width: W, height: H });
  const sc = CFG.scoreScreen;
  // 자리(1920×1080): 위 띠 x310~1637 y47~122, 어두운 띠 y298~770, 숫자 오른쪽 끝 1630·높이 378~682, 멘트 오른쪽 끝 1005, 위 줄 495~575, 아래 줄 605~680
  if (land) {
    px($(".ticker", ss), { left: 310 * sx, top: 47 * s, width: 1327 * sx, height: 75 * s, fontSize: 44 * s, paddingLeft: 16 * s });
    px($(".tagline", ss), { left: 96 * sx, top: 96 * s, fontSize: 26 * s });
    px($(".band", ss), { top: 298 * s, height: 472 * s });
    px($(".glowline", ss), { left: 990 * sx, top: 768 * s, width: W - 990 * sx });
    px($(".num", ss), { left: 0, top: 0, width: 1630 * sx, height: H });
    L.num = { size: 475 * s, top: 378 * s - 475 * s * NUM_TOP, right: 1630 * sx };
    px($(".msg", ss), { left: 0, width: 1005 * sx, top: 495 * s - 84 * s * 0.17 });
    L.msgSize = 84 * s;
    px($(".qline", ss), { left: 0, width: 1005 * sx, top: 706 * s, fontSize: 38 * s, textAlign: "right" });
  } else {
    const u = W / 1080;
    px($(".ticker", ss), { left: W * 0.05, top: H * 0.12, width: W * 0.9, height: 72 * u, fontSize: 40 * u, paddingLeft: 16 * u });
    px($(".tagline", ss), { left: W * 0.05, top: H * 0.12 - 46 * u, fontSize: 26 * u });
    px($(".band", ss), { top: H * 0.3, height: H * 0.36 });
    px($(".glowline", ss), { left: W * 0.3, top: H * 0.66, width: W * 0.7 });
    L.num = { size: 560 * u, top: H * 0.33 - 560 * u * NUM_TOP, right: W * 0.5 };
    px($(".msg", ss), { left: 0, width: W, top: H * 0.52, textAlign: "center" });
    L.msgSize = 84 * u;
    px($(".qline", ss), { left: 0, width: W, top: H * 0.52 + 200 * u, fontSize: 40 * u, textAlign: "center" });
  }
  px($(".msg .l1", ss), { fontSize: L.msgSize });
  px($(".msg .l2", ss), { fontSize: L.msgSize, marginTop: 14 * s });
  for (const sp of ss.querySelectorAll(".num span")) px(sp, { fontSize: L.num.size });
  $(".tagline .tg", ss).textContent = CFG.tagline || "";
  $(".tagline .nm", ss).textContent = "♪";
  $(".ticker span", ss).textContent = sc.ticker.text;
}

// ---------- 시계 ----------
function songTime() {
  if (MANUAL) return manualT;
  if (!audio.playing) return audio.pausedAt || 0;
  return audio.ctx.currentTime - audio.t0 - audio.outLat;
}

// ---------- 재생 ----------
function stopSources() {
  for (const n of audio.nodes) { try { n.stop(); } catch (e) {} }
  audio.nodes = [];
  stopMelody(); // 악기 멜로디 가이드
}
function src(buf, gain, when, offset) {
  if (!buf) return;
  const s = audio.ctx.createBufferSource();
  s.buffer = buf;
  const g = audio.ctx.createGain();
  g.gain.value = gain;
  s.connect(g).connect(audio.ctx.destination);
  if (offset < 0) { when -= offset; offset = 0; }
  if (offset < buf.duration) s.start(when, offset);
  audio.nodes.push(s);
  return g;
}

async function start(fromT = 0, { keepScore = false, countTo = null } = {}) {
  const ctx = audio.ctx;
  stopPreview();
  audio.countTo = countTo; // 점프해 들어간 줄: 그 줄 앞에서도 3·2·1
  if (ctx.state !== "running") await waitUpTo(ctx.resume(), 700); // 아이패드: 누름 밖이면 안 끝남 → 아래 needTap
  stopSources();
  if (LISTEN) { audioSessionType("playback"); /* 듣기: 마이크·녹음 없음 */ } else if (mode === "live") {
    if (!mic) {
      audioSessionType("play-and-record");
      // 마이크를 막았거나 없는 기기: 노래는 그대로 틀고 점수만 빠진다
      try { await openMic(); } catch (e) { console.warn(e); audioSessionType("playback"); if (!micWarned) { micWarned = true; popup("마이크를 쓸 수 없어요", IOS ? "주소창 왼쪽 '가가' → 웹 사이트 설정 → 마이크 → 허용\n지금은 반주만 나와요" : "마이크를 허용하면 음정 막대와 점수가 나옵니다\n지금은 반주만 나와요", 5); } }
      if (ctx.state !== "running") await waitUpTo(ctx.resume(), 700); // 마이크를 열면 아이패드 소리 장치가 잠깐 멈출 수 있음
    }
    if (fromT === 0) { userFrames.fill(NaN); lastMicF = -1; startRecording(); }
  } else {
    if (!takeBuf) popup("안내", "녹음 파일이 없어서 음정 자취 없이 재생합니다\n환경설정(메뉴) → 녹음 → 녹음 파일 고르기", 3);
  }
  if (QUIZ.recog && (!quizActive() || LISTEN)) recogStop();
  if (keepScore && fromT > 0) scorer.skipTo(Math.round(fromT / HOP)); // 앞으로 점프: 부른 점수는 두고 건너뛴 칸만 뺀다
  else scorer.reset();
  scorePhase = { scheduled: false, final: null };
  const when = ctx.currentTime + 0.15;
  audio.outLatDev = ctx.outputLatency || ctx.baseLatency || 0;
  audio.outLat = audio.outLatDev + SYNC_MS / 1000; // 장치가 알려 준 소리 지연 + 사용자가 맞춘 보정(블루투스 등 장치가 거짓말할 때)
  audio.t0 = when - fromT;
  audio.guideGain = src(audio.buf.mr, 1, when, fromT) && src(audio.buf.vocal, vocalVol(), when, fromT);
  startMelody(fromT);
  if (LISTEN) applyGuide(fromT); // 듣기: 원곡 보컬 크게, 줄이기·음성 인식 없음
  else if (quizActive()) { quizReset(fromT); applyGuide(fromT); if (mode === "live") recogStart(); } // 퀴즈: 문제 정리·보컬 줄이기·음성 인식
  if (!LISTEN && mode === "replay" && takeBuf && takeAudible) src(takeBuf, 1, when, fromT - takeOffset);
  audio.playing = true; audio.paused = false;
  if (recInfo && fromT === 0) recInfo.t0 = audio.t0;
  const bg = $("#bg");
  if (bg) { if (bg.duration) bg.currentTime = fromT % bg.duration; bg.play().catch(() => {}); }
  if (M.popup?.pause) M.popup = null;
  needTap();
}

// ---------- 아이폰·아이패드 소리 (12/9: 아이패드에서 소리 안 남·마이크 권한 안 뜸) ----------
// 1) 웹 오디오는 기본이 '주변 소리' 취급이라 무음 모드면 안 들림 → 소리 세션을 '재생'(마이크 쓸 땐 '재생+녹음')으로
// 2) resume()은 손가락 누름 안에서만 풀림. 누름 밖에서 부르면 아이패드는 약속이 안 끝나 노래 시작(과 마이크 열기)이 멈췄음
//    → 누름 순간에 바로 깨우고, 시작할 땐 기다림에 시간 제한, 그래도 잠겨 있으면 '화면을 눌러 소리 켜기'
function audioSessionType(t) { try { if (navigator.audioSession && navigator.audioSession.type !== t) navigator.audioSession.type = t; } catch (e) {} }
function wakeAudio() { // 손가락 누름·클릭·키 처리 안에서 동기로 부를 것
  const ctx = audio.ctx;
  if (!ctx) return;
  audioSessionType(mic ? "play-and-record" : "playback");
  if (ctx.state !== "running") {
    ctx.resume().catch(() => {});
    try { const b = ctx.createBuffer(1, 1, 22050), s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0); } catch (e) {}
  }
}
const waitUpTo = (p, ms) => Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => setTimeout(r, ms))]);
function needTap() { // 소리 장치가 아직 잠김: 다음 누름이 일시정지로 가지 않고 소리만 켜게
  if (audio.ctx.state === "running") return;
  audio.needTap = true;
  M.popup = { head: "소리 켜기", body: "화면을 한 번 눌러 주세요", until: 0, tap: true };
}

function takeSongOf(name) { const m = /songs\/([^/]+)\//.exec(name) || /take_(.+?)_\d{8}_/.exec(name); return m ? m[1] : null; }

function togglePause() {
  const ctx = audio.ctx;
  if (M.state !== "song") return;
  if (!audio.playing && !audio.paused) return start(0);
  if (audio.paused) { wakeAudio(); ctx.resume(); audio.paused = false; audio.playing = true; $("#bg")?.play(); rec && rec.state === "paused" && rec.resume(); if (M.popup?.pause) M.popup = null; }
  else { ctx.suspend(); audio.paused = true; $("#bg")?.pause(); rec && rec.state === "recording" && rec.pause(); M.popup = pausePopup(); }
}

function seekBy(d) {
  const t = Math.max(0, songTime() + d);
  if (MANUAL) return seekManual(t);
  if (mode === "live") stopRecording(false);
  start(t, { keepScore: d > 0 });
}

// ---------- 후렴 점프 · 간주 점프 (노래방 리모컨 단추) ----------
const JUMP_LEAD = 3.2; // 뛴 곳에서 '3 2 1'을 보고 들어가게
// 후렴 시작 = song.json 줄의 part가 chorus이고 앞 줄과 다른 덩어리(sec)인 줄
function chorusStarts() {
  const ls = SONG.lines || [], off = SONG.lyricOffset || 0, out = [];
  ls.forEach((ln, i) => { if (ln.part === "chorus" && (i === 0 || ls[i - 1].part !== "chorus" || ls[i - 1].sec !== ln.sec)) out.push(ln.start + off); });
  return out;
}
function nextLineStart(t) { const off = SONG.lyricOffset || 0; const ln = (SONG.lines || []).find((l) => l.start + off > t); return ln ? ln.start + off : null; }
function inGap(t) { const n = nextLineStart(t); return n != null && n - t > JUMP_LEAD + 2.5 ? n : null; } // 지금이 전주·간주(가사까지 한참)면 다음 가사 시각
function jumpTo(target, label) { // target = 들어갈 가사 줄 시작. 그 3.2초 전으로 가서 3·2·1
  if (M.state !== "song" || MANUAL) return;
  if (mode === "live") stopRecording(false);
  M.popup = null;
  start(Math.max(0, target - JUMP_LEAD), { keepScore: true, countTo: target });
  if (M.current) flash(label, M.current, 1.8); // 위 띠에 잠깐(가운데 안내 상자는 가사를 가려서)
}
function jumpChorus() {
  if (M.state !== "song") return;
  const now = songTime(), cs = chorusStarts();
  if (!cs.length) return popup("안내", "이 곡은 후렴 정보가 없습니다", 1.8);
  const next = cs.find((c) => c - JUMP_LEAD > now + 0.5);
  if (next == null) return popup("안내", "남은 후렴이 없습니다", 1.8);
  jumpTo(next, "후렴 점프");
}
function jumpInterlude() {
  if (M.state !== "song") return;
  const n = inGap(songTime());
  if (n == null) return popup("안내", "지금은 간주가 아닙니다", 1.5);
  jumpTo(n, "간주 점프");
}

// ---------- 마이크 ----------
async function openMic() {
  const id = micId;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { deviceId: id ? { exact: id } : undefined, echoCancellation: CFG.mic.echoCancellation, noiseSuppression: CFG.mic.noiseSuppression, autoGainControl: CFG.mic.autoGainControl, channelCount: 1 },
  });
  mic = new MicPitch(audio.ctx, stream);
  mic.stream = stream;
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "audioinput");
  micDevices = devs.filter((d) => d.deviceId !== "default" && d.deviceId !== "communications");
}

function startRecording() {
  if (!mic) return;
  stopRecording(false);
  recChunks = [];
  if (typeof MediaRecorder === "undefined") return;
  const mt = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((t) => MediaRecorder.isTypeSupported(t)); // 사파리는 mp4
  rec = new MediaRecorder(mic.stream, mt ? { mimeType: mt } : {});
  recInfo = { startCtx: null };
  rec.onstart = () => { recInfo.startCtx = audio.ctx.currentTime; };
  rec.ondataavailable = (e) => e.data.size && recChunks.push(e.data);
  rec.onstop = () => {};
  rec.start(500);
}
function stopRecording(keep = true) {
  if (rec && rec.state !== "inactive") { if (!keep) rec.onstop = null; rec.stop(); }
}
function saveTake() {
  if (!recChunks.length || !recInfo) { popup("안내", "저장할 녹음이 없습니다\n노래를 한 곡 부르면 저장할 수 있어요", 2.5); return; }
  // 녹음 t_rec = 노래 t + (t0 + 출력지연 + 마이크지연 - 녹음시작) → 다시 재생 때 쓸 밀기 값
  const inLat = CFG.mic.latency;
  const off = -(recInfo.startCtx - recInfo.t0 - audio.outLat - inLat);
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  const type = (rec && rec.mimeType) || "audio/webm";
  const ext = /mp4/.test(type) ? "m4a" : "webm";
  const name = `take_${SONG_DIR.split("/")[1]}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}_off${off.toFixed(3)}.${ext}`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(recChunks, { type: type.split(";")[0] }));
  a.download = name; a.click();
  status(`저장: ${name}`);
  popup("녹음 저장", `다운로드 폴더에 저장했습니다\n${name}`, 4);
}

// 마이크 프레임 → 10ms 칸에 기록
function micStep(t) {
  if (LISTEN || !mic || mode !== "live" || !audio.playing || audio.paused) return;
  const m = mic.read();
  micLevel = mic.level;
  if (t < 0 || t > SONG.end) return;
  const f = Math.floor((t - CFG.mic.latency) / HOP);
  if (f < 0 || f >= totalFrames) return;
  const from = lastMicF >= 0 && f - lastMicF <= 6 ? lastMicF + 1 : f;
  for (let i = from; i <= f; i++) userFrames[i] = m;
  lastMicF = f;
}

// ---------- 녹음 파일 다시 재생 ----------
async function prepareTake() {
  const mm = /off(-?\d+\.\d+)/.exec(takeName);
  if (mm && !qs.has("offset") && takeOffset === 0) takeOffset = Number(mm[1]);
  if (!MANUAL) M.popup = { head: "녹음 불러오는 중", body: "녹음 음정 분석 중…", live: true, until: 0 };
  status("녹음 음정 분석 중…");
  const midi = await analyzeBuffer(takeBuf, { clarity: 0.8, minDb: -48, onProgress: (p) => status(`녹음 음정 분석 ${Math.round(p * 100)}%`) });
  userFrames = new Float32Array(totalFrames).fill(NaN);
  const sh = Math.round(takeOffset / HOP);
  for (let f = 0; f < midi.length; f++) { const g = f + sh; if (g >= 0 && g < totalFrames) userFrames[g] = midi[f]; }
  scorer.reset();
  status(`녹음 준비됨: ${takeName} (밀기 ${takeOffset.toFixed(2)}초)`);
  if (!MANUAL) popup("녹음 준비됨", `${takeName}\n곡을 고르고 시작하면 이 녹음으로 다시 재생합니다`, 3);
}

// ---------- 퀴즈 모드 ----------
// 가사 줄 안 정답 자리에 두 보기 상자. 판정 순서: ① 보기를 눌렀거나 1·2 키(바로 판정) ② 음성 인식 글(낱말이 끝나고 1.8초 뒤) ③ 다시 재생이면 녹음에서 받은 답.
// 결과는 q.result = { pick: "correct"|"wrong"|null, at: 화면에 보여 주는 시각, src, heard } — 화면은 시각만 보고 그린다(되감아도 같음).
const quizActive = () => QUIZ.items.length > 0;
function quizStats(t) { // t까지 판정된 것만 센다(실시간 표시). total = 건너뛰지 않은 문제 수
  const its = QUIZ.items.filter((q) => !q.skipped);
  const done = its.filter((q) => q.result && q.result.at <= t);
  return { total: its.length, judged: done.length, correct: done.filter((q) => q.result.pick === "correct").length };
}
// 12/9 사용자: "고른 거에 핑크색으로 부른 게 체크되게, 라이브로 채점되게" → 고른 칸이 가사처럼 분홍으로 차오르고(fillFrom~fillTo) 바로 판정(at).
function pickResult(q, pick, t0, t1, extra = {}) {
  const side = pick === "correct" ? q.correctSide : pick === "wrong" ? 1 - q.correctSide : null;
  return { pick, side, fillFrom: t0, fillTo: Math.max(t1, t0 + 0.2), at: Math.max(t1, t0 + 0.2) + 0.1, ...extra };
}
function quizHeardTexts(q) { return QUIZ.heard.filter((h) => h.t >= q.ws - 0.3 && h.t <= q.we + 1.8).map((h) => h.text); }
function quizJudge(q, at = q.judgeAt) { // 끝까지 확실히 못 들은 문제: 판정 시각에 마지막으로 한 번 더 보고, 없으면 못 들음
  const texts = quizHeardTexts(q);
  const d = decide(texts, q.correct, q.wrong);
  q.result = d.pick ? pickResult(q, d.pick, at, at + 0.25, { src: "voice", heard: texts.join(" / ") }) : { pick: null, side: null, at, src: "voice", heard: texts.join(" / ") };
}
function quizLive(t) { // 인식 글이 들어올 때마다: 열린 문제에서 확실하면 바로 분홍 → 판정
  for (const q of QUIZ.items) {
    if (q.result || q.skipped || t < q.ws - 0.3 || t > q.we + 1.8) continue;
    const texts = quizHeardTexts(q);
    const d = decide(texts, q.correct, q.wrong);
    if (d.pick) q.result = pickResult(q, d.pick, t, Math.max(t + 0.25, Math.min(q.we, t + 0.6)), { src: "voice", heard: texts.join(" / ") });
  }
}
function quizTick(t) { // 시간이 판정 시각을 지난 문제를 판정
  if (!quizActive() || mode !== "live" || LISTEN) return;
  for (const q of QUIZ.items) if (!q.result && !q.skipped && t >= q.judgeAt) quizJudge(q);
}
function quizPick(q, side, t) { // 사람이 보기를 직접 고름(음성 인식이 안 될 때·고쳐 줄 때). side 0 = 왼쪽, 1 = 오른쪽
  if (!q || q.result || q.skipped || mode !== "live" || LISTEN) return false;
  q.result = pickResult(q, side === q.correctSide ? "correct" : "wrong", t, t + 0.25, { src: "manual", heard: "" });
  return true;
}
function quizOpen(t) { return QUIZ.items.find((q) => !q.result && !q.skipped && t >= q.ws - 1.5 && t < q.judgeAt); }
function quizKey(side) { const q = quizOpen(songTime()); return q ? quizPick(q, side, songTime()) : false; }
// 새로 시작·되감기·점프할 때: 앞쪽은 지우고, 건너뛴 문제는 점수에서 뺀다(음정 점수와 같음). 다시 재생이면 녹음의 답을 채운다.
function quizReset(fromT) {
  for (const q of QUIZ.items) {
    if (fromT <= 0 || q.ws >= fromT) { q.result = null; q.skipped = false; }
    else if (!q.result) q.skipped = true;
  }
  if (fromT <= 0) QUIZ.heard = [];
  if (mode === "replay") for (const q of QUIZ.items) if (!q.result && !q.skipped) q.result = replayPick(q);
}
const takeIsOriginal = () => !!(takeName && SONG.vocal && takeName.replace(/\\/g, "/").endsWith(SONG_DIR + SONG.vocal)); // 원곡 보컬을 '부른 소리'로 쓴 경우(렌더 --fake-take)
function replayPick(q) {
  const p = QUIZ.picks?.find((x) => x.id === q.id);
  let pick = null, heard = p?.heard || "";
  if (p) pick = p.pick === "correct" || p.pick === q.correct ? "correct" : p.pick === "wrong" || p.pick === q.wrong ? "wrong" : null;
  else if (takeIsOriginal()) { pick = "correct"; heard = q.correct; } // 원곡 보컬은 진짜 가사를 부름
  const src = p ? "sidecar" : takeIsOriginal() ? "original" : "none";
  return pick ? pickResult(q, pick, q.ws, q.we, { src, heard }) : { pick: null, side: null, at: q.judgeAt, src, heard }; // 녹음이 부르는 시각에 맞춰 차오름
}
async function loadQuizPicks(name) { // 녹음 옆 <녹음>.quiz.json ([{id, heard, pick}])
  QUIZ.picks = null;
  if (!/[\\/]/.test(name || "")) return;
  for (const u of [name.replace(/\.[^./\\]+$/, "") + ".quiz.json", name + ".quiz.json"]) {
    try { const r = await fetch(u); if (r.ok) { QUIZ.picks = await r.json(); status(`퀴즈 답 ${QUIZ.picks.length}개: ${u}`); return; } } catch (e) {}
  }
}
function quizFinalize() { if (mode === "live") for (const q of QUIZ.items) if (!q.result && !q.skipped) quizJudge(q); }
function finalScore(commit = true) { // 음정 50% + 퀴즈 50%. 퀴즈가 없거나 force 점수면 음정 점수 그대로. commit=false면 아직 안 끝난 문제를 판정하지 않고 틀린 것으로 셈(시험용)
  const p = scorer.score, its = QUIZ.items.filter((q) => !q.skipped);
  if (!its.length || CFG.scoring.forceScore != null) return p;
  if (commit) quizFinalize();
  return Math.round(0.5 * p + 0.5 * (100 * its.filter((q) => q.result?.pick === "correct").length) / its.length);
}
// 보기 상자 색: 맞힘 = 고른 쪽 초록 + 표시, 다른 쪽 흐림 / 틀림 = 고른 쪽 빨강, 정답 초록 / 못 들음 = 정답이 회색
function quizPaint(le, t) {
  const q = le.q, r = q.result;
  if (LISTEN) { // 듣기: 정답 쪽을 처음부터 초록으로(판정 없음)
    if (le.qstate === "listen") return;
    le.qstate = "listen"; le.qbox.className = "qbox correct";
    for (let k = 0; k < 2; k++) { le.qbox.children[k].style.removeProperty("--p"); le.qbox.children[k].className = k === q.correctSide ? "qo ok" : "qo"; }
    return;
  }
  let st = "idle";
  if (r && t >= r.at) st = r.pick || "miss";
  else if (r && r.side != null && t >= r.fillFrom) st = "sung";
  else if (t >= q.ws - 0.3 && t < q.judgeAt) st = "live";
  if (st === "sung" || (r && r.side != null && st !== "idle" && st !== "live")) { // 고른 칸 분홍 채움(판정 뒤에도 고른 칸 글자는 분홍 그대로)
    const p = st === "sung" ? Math.min(1, Math.max(0, (t - r.fillFrom) / (r.fillTo - r.fillFrom))) : 1;
    le.qbox.children[r.side].style.setProperty("--p", (p * 100).toFixed(1) + "%");
  }
  if (st === le.qstate) return;
  le.qstate = st;
  le.qbox.className = "qbox " + st;
  const os = le.qbox.children, cs = q.correctSide;
  for (let k = 0; k < 2; k++) {
    let c = "qo";
    if (st === "correct") c += k === cs ? " ok" : " dim";
    else if (st === "wrong") c += k === cs ? " ok" : " bad";
    else if (st === "miss") c += k === cs ? " miss" : " dim";
    if (r && r.side === k && st !== "idle" && st !== "live") c += " sung";
    if (!(r && r.side === k)) os[k].style.removeProperty("--p");
    os[k].className = c;
  }
}
// 노래 부르는 동안 낱말이 나오는 구간은 원곡 보컬(멜로디)을 0으로: 정답이 새지 않게(반주는 그대로)
function duckWins() {
  const w = QUIZ.items.map((q) => q.duck.slice()).sort((a, b) => a[0] - b[0]), out = [];
  for (const x of w) { const l = out.at(-1); if (l && x[0] <= l[1] + 0.05) l[1] = Math.max(l[1], x[1]); else out.push(x); }
  return out;
}
function scheduleDuck(param, vol, base, nowT, wins) { // base = 곡 0초의 오디오 시각, nowT = 지금 곡 시각
  param.cancelScheduledValues(0);
  param.setValueAtTime(vol, 0);
  for (const [a, b] of wins) {
    if (b <= nowT) continue;
    if (a <= nowT) param.setValueAtTime(0, base + nowT);
    else { param.setValueAtTime(vol, base + a - 0.02); param.linearRampToValueAtTime(0, base + a); }
    param.setValueAtTime(0, base + b); param.linearRampToValueAtTime(vol, base + b + 0.03);
  }
}
function applyGuide(nowT) { // 원곡 보컬 크기 + 퀴즈 구간 0 (악기 멜로디는 곡 음만 알려 줄 뿐 정답 낱말을 말하지 않으니 퀴즈 구간에도 그대로 둔다)
  const g = audio.guideGain; if (!g) return;
  if (quizActive() && !LISTEN) scheduleDuck(g.gain, vocalVol(), audio.t0, nowT, duckWins());
  else g.gain.value = vocalVol();
}
// ---------- 멜로디 가이드: 없음 · 악기 · 원곡 보컬 ----------
const vocalVol = () => (LISTEN ? LISTEN_VOCAL : CFG.melodyMode === "vocal" ? CFG.guideVocalVolume : 0);
const LISTEN_VOCAL = 0.9; // 듣기: 원곡 보컬 크게(반주는 1)
// 끝에 점수 화면: 부르기 모드, 또는 듣기 모드라도 주소에 ?force=점수 가 있으면(릴스 촬영용: 마이크 없이 원곡 듣고 그 점수로 끝남)
const scoreAtEnd = () => !!notes.length && (!LISTEN || CFG.scoring.forceScore != null);
const melodyOn = () => !LISTEN && CFG.melodyMode === "instrument" && !!bars && NJ && !!audio.buf.mr;
function stopMelody() { const m = audio.melody; audio.melody = null; if (!m) return; for (const n of m.nodes) { try { n.stop(); } catch (e) {} } try { m.master.disconnect(); } catch (e) {} }
function startMelody(fromT) { // fromT = 곡 시각(초). 이 시각부터의 음을 걸어 둔다
  stopMelody();
  if (!melodyOn()) return;
  audio.melody = scheduleMelody(audio.ctx, audio.ctx.destination, melodyNotes(bars, NJ.shift || 0), { base: audio.t0, fromT, gain: melodyGain(NJ.mrRms, CFG.melodyLevel || 1) });
}
function applyMelody() { // 환경설정에서 바꾼 즉시 반영: 재생 중이면 지금 오디오 위치부터 다시 걸음
  stopMelody();
  if (audio.playing && !audio.paused) startMelody(audio.ctx.currentTime - audio.t0 + 0.02);
  applyGuide(songTime());
}
// 음성 인식(브라우저 안 SpeechRecognition): 글을 받은 곡 시각을 같이 적어 둔다. 끊기면 다시 켠다.
function recogStart() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { QUIZ.state = "none"; return; }
  if (QUIZ.recog || QUIZ.state === "denied") return;
  QUIZ.wanted = true;
  let r;
  try { r = new SR(); } catch (e) { QUIZ.state = "none"; return; }
  r.lang = "ko-KR"; r.continuous = true; r.interimResults = true; r.maxAlternatives = 3;
  r.onstart = () => { QUIZ.state = "on"; QUIZ.errs = 0; };
  r.onresult = (e) => {
    const t = songTime();
    for (let i = e.resultIndex; i < e.results.length; i++) for (let k = 0; k < e.results[i].length; k++) QUIZ.heard.push({ t, text: e.results[i][k].transcript, final: e.results[i].isFinal });
    quizLive(t);
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") { QUIZ.state = "denied"; QUIZ.wanted = false; popup("음성 인식을 쓸 수 없어요", "보기를 눌러 고르거나 1(왼쪽)·2(오른쪽) 키로 고르세요", 4); }
    else if (e.error === "network" && ++QUIZ.errs >= 4) { QUIZ.state = "denied"; QUIZ.wanted = false; popup("음성 인식 연결 안 됨", "인터넷이 필요해요. 보기를 눌러 고르거나 1·2 키를 쓰세요", 4); }
  };
  r.onend = () => { if (QUIZ.recog === r) QUIZ.recog = null; if (QUIZ.wanted && M.state === "song" && audio.playing) setTimeout(() => QUIZ.wanted && recogStart(), 250); };
  QUIZ.recog = r;
  try { r.start(); } catch (e) { QUIZ.recog = null; }
}
function recogStop() {
  QUIZ.wanted = false;
  const r = QUIZ.recog; QUIZ.recog = null;
  if (r) { r.onend = null; try { r.abort(); } catch (e) {} }
  if (QUIZ.state === "on") QUIZ.state = "off";
}

// ---------- 그리기 ----------
function render(t) {
  const end = SONG.end;
  // 점수 계산 (노래 끝까지만)
  // 마이크로 부르는 중에는 부른 음정이 (마이크 지연 + 한 프레임) 늦게 칸에 적힌다 → 그 칸을 '지금'에 바로 채점하면 늘 빈 칸으로 보고 0점이 된다(12/9 실제 마이크 시험에서 음정 0).
  // 그래서 마이크 칸이 채워진 뒤인 SCORE_LAG초 전까지만 채점하고, 노래가 끝나면 끝까지 채점한다.
  const adv = mode === "live" && audio.playing && t < end ? t - SCORE_LAG : t;
  scorer.advance(userFrames, Math.max(0, Math.floor(Math.min(adv, end) / HOP)));

  // 제목 카드 + 로고
  const titleOn = pages.length ? t < pages[0].show - 0.05 : t < 4;
  $("#titlecard").style.visibility = titleOn ? "visible" : "hidden";
  $("#logo").style.visibility = titleOn ? "visible" : "hidden";

  // 가사
  for (const le of lineEls) {
    const { ln } = le;
    const vis = t >= ln.show && t < ln.hide && t < end;
    le.el.style.visibility = vis ? "visible" : "hidden";
    if (!vis) continue;
    let x = 0;
    for (let i = 0; i < ln.words.length; i++) {
      const w = ln.words[i], [wl, ww] = le.wpos[i];
      if (t >= w.end) x = wl + ww;
      else if (t >= w.start) { x = wl + ww * (t - w.start) / Math.max(0.01, w.end - w.start); break; }
      else break;
    }
    le.fill.style.clipPath = `inset(-40% ${Math.max(0, le.korW - x)}px -40% -20px)`;
    if (le.q) quizPaint(le, t);
  }
  // 가사 들어가기 전 카운트다운: 숫자 3·2·1(기본) 또는 점 4개
  const cdStyle = CFG.lyrics.countdown || (CFG.lyrics.countdownDots ? "dots" : "off");
  const dots = $("#dots");
  let nd = 0, num = 0;
  if (cdStyle !== "off") for (const pg of pages) {
    if (t >= pg.show && t < pg.first && pg.first - pg.show >= 1.8) {
      if (cdStyle === "dots") { const span = Math.min(2.4, pg.first - pg.show); nd = t < pg.first - span ? 4 : Math.ceil((4 * (pg.first - t)) / span); }
      else if (pg.first - t <= 3) num = Math.ceil(pg.first - t);
    }
  }
  // 후렴·간주 점프로 들어간 줄(쪽 가운데 줄일 수도 있음)
  // 단, 앞 줄을 아직 부르는 중이면 숫자는 안 띄움(어느 줄을 부를지 헷갈리지 않게)
  if (cdStyle === "number" && audio.countTo != null && t < audio.countTo && audio.countTo - t <= 3 && !lineEls.some(({ ln }) => t >= ln.start - 0.1 && t < ln.end)) num = Math.ceil(audio.countTo - t);
  dots.style.visibility = nd ? "visible" : "hidden";
  dots.querySelectorAll("i").forEach((i, k) => (i.style.visibility = k < nd ? "inherit" : "hidden"));
  const cnt = $("#count");
  cnt.style.visibility = num && t < end ? "visible" : "hidden";
  if (num) { const sp = cnt.firstElementChild, tx = String(num); if (sp.textContent !== tx) sp.textContent = tx; }

  drawLane(t);
  let live = scorer.liveScore;
  if (QUIZ.items.length && !LISTEN) { const st = quizStats(t); $("#livescore .qt").textContent = `퀴즈 ${st.correct}/${st.judged}`; if (st.judged) live = Math.round(0.5 * live + 0.5 * (100 * st.correct) / st.judged); } // 라이브 채점: 판정된 문제까지 바로 반영
  $("#livescore .num").textContent = String(live).padStart(2, "0");
  const laneOn = t < end && !titleOn && notes.length > 0; // 보컬 없이 넣은 내 노래: 음정 막대·점수 없음
  $("#livescore").style.visibility = laneOn && !LISTEN ? "visible" : "hidden";
  $("#lane").style.visibility = laneOn ? "visible" : "hidden";

  renderScore(scoreAtEnd() ? t - end : -1);
}

// ---------- 악보 가이드 (노래방 기계처럼 음표 블록 + 음절 글자) ----------
// 블록 = 가사 음절 하나(notes.json). 오른쪽에서 왼쪽으로 흘러 지금 선(왼쪽 25%)을 지나는 순간이 그 음절을 부르는 때.
// 안 부른 블록은 밝은 바탕에 남색 글자, 지금 선에 걸린 블록은 분홍 테두리로 빛남, 지나간 부분은 맞힌 칸만 분홍으로 채워짐(점수 피드백).
const BAR_FONT = '"BHS", "NotoKR", "Noto Sans KR", sans-serif';
function drawGuide(t) {
  const c = $("#lane"), g = c.getContext("2d");
  const w = c.width, h = c.height, s = L.s;
  g.clearRect(0, 0, w, h);
  const bgG = g.createLinearGradient(0, 0, 0, h);
  bgG.addColorStop(0, "rgba(6,14,60,0.58)"); bgG.addColorStop(1, "rgba(4,10,40,0.46)");
  g.fillStyle = bgG; g.fillRect(0, 0, w, h);
  g.fillStyle = "rgba(120,195,255,0.75)";
  g.fillRect(0, 0, w, Math.max(2, 2 * s)); g.fillRect(0, h - Math.max(2, 2 * s), w, Math.max(2, 2 * s));
  const pl = L.land ? CFG.pitchLane.landscape : CFG.pitchLane.portrait;
  const secs = pl.seconds || CFG.pitchLane.secondsVisible;
  const pps = w / secs, nowX = w * CFG.pitchLane.nowLine;
  const X = (tt) => nowX + (tt - t) * pps;
  const t0 = t - nowX / pps, t1 = t + (w - nowX) / pps;
  const { lo, hi } = NJ;
  const bh = Math.max(30 * s, Math.min(h * 0.27, pl.barHeight ? pl.barHeight * s : 1e9)); // 블록 높이
  const pad = Math.max(4 * s, h * 0.05);
  const y = (m) => pad + bh / 2 + (h - 2 * pad - bh) * (1 - (Math.max(lo, Math.min(hi, m)) - lo) / (hi - lo));
  // 반음 줄(옅게)
  g.lineWidth = 1; g.strokeStyle = "rgba(160,200,255,0.10)";
  for (let m = Math.ceil(lo); m <= hi; m++) { const yy = Math.round(y(m)) + 0.5; g.beginPath(); g.moveTo(0, yy); g.lineTo(w, yy); g.stroke(); }
  const color = CFG.lyrics.sungColor;
  const rr = (x, yy, ww, hh) => { g.beginPath(); g.roundRect(x, yy - hh / 2, ww, hh, hh * 0.42); };
  const GAP = 1.5 * s; // 이웃 블록과 살짝 떼어 또박또박
  const tx = []; // 글자 나중에 그림(블록 위에)
  for (const b of bars) {
    if (b.end < t0 || b.start > t1) continue;
    const tie = b.fl === 1; // 앞 음절에서 이어지는 음(글자 없음): 앞 블록에 붙여 그림
    const x = X(b.start) + (tie ? -bh * 0.2 : GAP / 2), ww = Math.max(bh * 0.5, (b.end - b.start) * pps - (tie ? -bh * 0.2 + GAP / 2 : GAP)), yy = y(b.midi);
    const cur = t >= b.start && t < b.end, past = t >= b.end, est = b.fl === 2;
    rr(x, yy, ww, bh);
    if (est) { g.fillStyle = "rgba(210,225,255,0.38)"; g.fill(); g.setLineDash([6 * s, 5 * s]); g.lineWidth = Math.max(1.5, 2 * s); g.strokeStyle = "rgba(225,240,255,0.7)"; g.stroke(); g.setLineDash([]); }
    else if (past) { g.fillStyle = "rgba(185,205,235,0.34)"; g.fill(); g.lineWidth = Math.max(1.5, 2 * s); g.strokeStyle = "rgba(210,225,250,0.5)"; g.stroke(); }
    else {
      g.save(); g.shadowColor = cur ? color : "rgba(0,0,0,0.45)"; g.shadowBlur = (cur ? 16 : 6) * s; g.shadowOffsetY = cur ? 0 : 2 * s;
      g.fillStyle = "#EEF6FF"; g.fill(); g.restore();
      rr(x, yy, ww, bh); g.lineWidth = Math.max(2, (cur ? 4 : 2.5) * s); g.strokeStyle = cur ? color : "rgba(70,120,215,0.95)"; g.stroke();
    }
    // 지나간 부분: 맞힌 칸만 분홍으로 채움(지금 선 왼쪽만)
    if (!est && LISTEN && (cur || past)) { // 듣기: 지나간 부분을 채점 없이 모두 분홍으로(가사 색 채우기처럼)
      g.save(); rr(x, yy, ww, bh); g.clip(); g.fillStyle = color; g.fillRect(x - 2, yy - bh, Math.min(nowX, x + ww) - x + 2, bh * 2); g.restore();
      if (cur) { rr(x, yy, ww, bh); g.lineWidth = Math.max(2, 4 * s); g.strokeStyle = "#fff"; g.stroke(); }
    } else if (!est && (cur || past) && b.hit) {
      g.save(); rr(x, yy, ww, bh); g.clip();
      g.fillStyle = color;
      let k = 0;
      const lim = Math.min(b.hit.length, Math.max(0, Math.floor((t - b.start) / HOP)));
      while (k < lim) {
        if (b.hit[k] !== 2) { k++; continue; }
        let j = k; while (j < lim && b.hit[j] === 2) j++;
        g.fillRect(X(b.start) + k * HOP * pps - 1, yy - bh, (j - k) * HOP * pps + 2, bh * 2);
        k = j;
      }
      g.restore();
      if (cur) { rr(x, yy, ww, bh); g.lineWidth = Math.max(2, 4 * s); g.strokeStyle = "#fff"; g.stroke(); }
    }
    if (b.text) tx.push([b, x + ww / 2, yy, ww, past, est]);
  }
  // 글자: 블록 한가운데. 블록이 글자보다 좁으면 글자를 조금 줄임(최소 블록 높이의 절반)
  g.textAlign = "center"; g.textBaseline = "middle";
  let lastR = -1e9;
  for (const [b, cx, yy, ww, past, est] of tx) {
    let fs = Math.max(bh * 0.5, Math.min(bh * 0.74, ww * 0.95));
    g.font = `${fs}px ${BAR_FONT}`;
    const tw = g.measureText(b.text).width;
    const ty = yy + fs * 0.07;
    if (cx - tw / 2 < lastR - 2) { fs = Math.max(bh * 0.42, fs * 0.82); g.font = `${fs}px ${BAR_FONT}`; }
    lastR = cx + g.measureText(b.text).width / 2;
    g.lineJoin = "round"; g.lineWidth = Math.max(2, fs * 0.09);
    if (past || est) { g.strokeStyle = "rgba(10,18,50,0.55)"; g.strokeText(b.text, cx, ty); g.fillStyle = "rgba(255,255,255,0.85)"; g.fillText(b.text, cx, ty); }
    else { g.fillStyle = "#14264f"; g.fillText(b.text, cx, ty); }
  }
  g.textAlign = "start"; g.textBaseline = "alphabetic";
  drawUserLine(g, t, t0, X, y, lo, hi, w, h, s);
  // 지금 선
  g.fillStyle = "rgba(255,255,255,0.7)";
  g.fillRect(nowX - s, 0, Math.max(2, 2 * s), h);
  g.fillStyle = "rgba(255,255,255,0.9)";
  g.beginPath(); g.moveTo(nowX - 9 * s, 0); g.lineTo(nowX + 9 * s, 0); g.lineTo(nowX, 12 * s); g.closePath(); g.fill();
  if (lastUserY !== null) {
    g.beginPath(); g.arc(nowX, lastUserY, 10 * s, 0, Math.PI * 2);
    g.fillStyle = color; g.shadowColor = color; g.shadowBlur = 16 * s; g.fill(); g.shadowBlur = 0;
    g.lineWidth = 3 * s; g.strokeStyle = "#fff"; g.stroke();
  }
}
let lastUserY = null;
// 부른 음정 자취(지금까지만, 옥타브는 목표 음에 맞춰 접음). 악보 가이드·예전 음정 막대가 같이 씀
function drawUserLine(g, t, t0, X, y, lo, hi, w, h, s) {
  const color = CFG.lyrics.sungColor;
  const fNow = Math.floor(t / HOP), fA = Math.max(0, Math.floor(t0 / HOP));
  g.lineWidth = 5 * s; g.lineCap = "round"; g.lineJoin = "round";
  g.strokeStyle = "rgba(255,255,255,0.95)"; g.shadowColor = color; g.shadowBlur = 10 * s;
  g.beginPath();
  let pen = false, lastY = null, lastFold = null, curY = null;
  for (let f = fA; f <= fNow && f < totalFrames; f++) {
    const u = userFrames[f];
    if (Number.isNaN(u)) { pen = false; continue; }
    const tg = scorer.target[f];
    const ref = !Number.isNaN(tg) ? tg : (lastFold ?? (lo + hi) / 2);
    let m = ref + foldDistance(u, ref);
    m = Math.max(lo, Math.min(hi, m));
    lastFold = m;
    const xx = X(f * HOP), yy = y(m);
    if (!pen || (lastY !== null && Math.abs(yy - lastY) > h * 0.35)) { g.moveTo(xx, yy); pen = true; } else g.lineTo(xx, yy);
    lastY = yy;
    if (f > fNow - 4) curY = yy;
  }
  g.stroke();
  g.shadowBlur = 0;
  lastUserY = curY;
}

function drawLane(t) {
  if (!CFG.pitchLane.enabled) return;
  if (bars) return drawGuide(t);
  const c = $("#lane"), g = c.getContext("2d");
  const w = c.width, h = c.height, s = L.s;
  g.clearRect(0, 0, w, h);
  const bgG = g.createLinearGradient(0, 0, 0, h);
  bgG.addColorStop(0, "rgba(6,14,60,0.50)"); bgG.addColorStop(1, "rgba(4,10,40,0.38)");
  g.fillStyle = bgG; g.fillRect(0, 0, w, h);
  g.fillStyle = "rgba(120,195,255,0.75)";
  g.fillRect(0, 0, w, Math.max(2, 2 * s)); g.fillRect(0, h - Math.max(2, 2 * s), w, Math.max(2, 2 * s));
  if (!notes.length) return;
  let lo = Infinity, hi = -Infinity;
  for (const n of notes) { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); }
  lo -= 2; hi += 2;
  if (hi - lo < 10) { const m = (hi + lo) / 2; lo = m - 5; hi = m + 5; }
  const pad = h * 0.1;
  const y = (m) => pad + (h - 2 * pad) * (1 - (m - lo) / (hi - lo));
  const bh = Math.min(30 * s, ((h - 2 * pad) / (hi - lo)) * 1.7);
  const pps = w / CFG.pitchLane.secondsVisible;
  const nowX = w * CFG.pitchLane.nowLine;
  const X = (tt) => nowX + (tt - t) * pps;
  const t0 = t - nowX / pps, t1 = t + (w - nowX) / pps;
  const color = CFG.lyrics.sungColor;
  const rr = (x, yy, ww, hh) => { g.beginPath(); g.roundRect(x, yy - hh / 2, Math.max(hh * 0.6, ww), hh, hh / 2); };
  for (const n of notes) {
    if (n.end < t0 || n.start > t1) continue;
    const x = X(n.start), ww = (n.end - n.start) * pps, yy = y(n.midi);
    rr(x, yy, ww, bh);
    g.fillStyle = "rgba(255,255,255,0.26)"; g.fill();
    g.lineWidth = Math.max(1.5, 2 * s); g.strokeStyle = "rgba(225,240,255,0.9)"; g.stroke();
    // 맞힌 부분 칠하기
    g.save(); rr(x, yy, ww, bh); g.clip();
    g.fillStyle = color; g.shadowColor = color; g.shadowBlur = 12 * s;
    let k = 0;
    while (k < n.hit.length) {
      if (n.hit[k] !== 2) { k++; continue; }
      let j = k; while (j < n.hit.length && n.hit[j] === 2) j++;
      g.fillRect(x + k * HOP * pps, yy - bh, (j - k) * HOP * pps + 1, bh * 2);
      k = j;
    }
    g.restore();
  }
  // 부른 음정 자취 (지금까지만)
  const fNow = Math.floor(t / HOP);
  const fA = Math.max(0, Math.floor(t0 / HOP));
  g.lineWidth = 5 * s; g.lineCap = "round"; g.lineJoin = "round";
  g.strokeStyle = "rgba(255,255,255,0.95)"; g.shadowColor = color; g.shadowBlur = 10 * s;
  g.beginPath();
  let pen = false, lastY = null, lastFold = null, curY = null;
  for (let f = fA; f <= fNow && f < totalFrames; f++) {
    const u = userFrames[f];
    if (Number.isNaN(u)) { pen = false; continue; }
    const tg = scorer.target[f];
    const ref = !Number.isNaN(tg) ? tg : (lastFold ?? (lo + hi) / 2);
    let m = ref + foldDistance(u, ref);
    m = Math.max(lo, Math.min(hi, m));
    lastFold = m;
    const xx = X(f * HOP), yy = y(m);
    if (!pen || (lastY !== null && Math.abs(yy - lastY) > h * 0.35)) { g.moveTo(xx, yy); pen = true; } else g.lineTo(xx, yy);
    lastY = yy;
    if (f > fNow - 4) curY = yy;
  }
  g.stroke();
  g.shadowBlur = 0;
  // 지금 선
  g.fillStyle = "rgba(255,255,255,0.55)";
  g.fillRect(nowX - s, 0, Math.max(2, 2 * s), h);
  if (curY !== null) {
    g.beginPath(); g.arc(nowX, curY, 10 * s, 0, Math.PI * 2);
    g.fillStyle = color; g.shadowColor = color; g.shadowBlur = 16 * s; g.fill(); g.shadowBlur = 0;
    g.lineWidth = 3 * s; g.strokeStyle = "#fff"; g.stroke();
  }
}

// ---------- 100점 화면 (네온 배경 → 숫자 굴러가다 멈춤 → 멘트 두 줄 + 위 띠) ----------
function rand(seed) { let x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); }
function messageFor(score) { return CFG.scoreScreen.messages.find((m) => score >= m.min) || CFG.scoreScreen.messages.at(-1); }

function renderScore(ts) {
  const ss = $("#scorescreen");
  if (ts < 0) { ss.style.opacity = 0; ss.style.visibility = "hidden"; return; }
  ss.style.visibility = "visible";
  ss.style.opacity = Math.min(1, ts / 0.25);
  const sc = CFG.scoreScreen;
  if (scorePhase.final == null) scorePhase.final = finalScore();
  const final = scorePhase.final;
  if (!MANUAL && !scorePhase.scheduled && audio.playing) scheduleScoreAudio(ts, final);
  drawNeon(ts);
  const T1 = 0.3, T2 = T1 + sc.countupSeconds, T3 = T2 + 0.12;
  const num = $(".num", ss);
  let shown = null, pop = 1;
  if (ts >= T1 && ts < T2) shown = Math.floor(rand(Math.floor((ts - T1) / 0.06) + 1) * 99);
  else if (ts >= T2) { shown = final; pop = 1 + 0.12 * Math.max(0, 1 - (ts - T2) / 0.15); }
  num.style.visibility = shown == null ? "hidden" : "visible";
  if (shown != null) {
    const txt = String(shown).padStart(2, "0");
    for (const sp of num.querySelectorAll("span")) sp.textContent = txt;
    const n = L.num;
    if (L.land) px(num, { left: 0, top: n.top, width: n.right, height: n.size, transform: `skewX(-7deg) scale(${pop})`, transformOrigin: `${n.right}px 50%` });
    else {
      for (const sp of num.querySelectorAll("span")) { sp.style.right = "auto"; sp.style.left = "50%"; sp.style.transform = "translateX(-50%)"; }
      px(num, { left: 0, top: n.top, width: W, height: n.size, transform: `skewX(-7deg) scale(${pop})`, transformOrigin: "50% 50%" });
    }
  }
  const showMsg = ts >= T3;
  const m = messageFor(final);
  $(".msg", ss).style.visibility = showMsg ? "visible" : "hidden";
  $(".msg .l1", ss).textContent = m.line1; $(".msg .l2", ss).textContent = m.line2;
  const tk = sc.ticker;
  $(".ticker", ss).style.visibility = showMsg && tk.enabled && final >= tk.minScore ? "visible" : "hidden";
  const ql = $(".qline", ss), qst = quizStats(Infinity);
  ql.style.visibility = showMsg && QUIZ.items.length && qst.total ? "visible" : "hidden";
  if (QUIZ.items.length) ql.textContent = `음정 ${scorer.score} · 퀴즈 ${qst.correct}/${qst.total}`;
}

function scheduleScoreAudio(ts, final) {
  scorePhase.scheduled = true;
  const sc = CFG.scoreScreen;
  const now = audio.ctx.currentTime;
  const base = now - ts; // ts=0 인 오디오 시각 (출력 지연은 songTime에서 이미 뺌)
  const T2 = 0.3 + sc.countupSeconds;
  const m = messageFor(final);
  const play = (buf, at) => { if (!buf) return; const t = base + at; if (t + buf.duration < now) return; src(buf, 1, Math.max(now, t), Math.max(0, now - t)); };
  play(audio.buf.fanfare, T2);
  play(m._buf, T2 + 0.15);
  stopRecording(true);
}

function drawNeon(ts) {
  const c = $("#neon"), g = c.getContext("2d");
  const w = c.width, h = c.height, u = Math.min(w, h) / 1080;
  const bg = g.createLinearGradient(0, 0, w * 0.4, h);
  bg.addColorStop(0, "#1a0b46"); bg.addColorStop(0.5, "#120734"); bg.addColorStop(1, "#05082a");
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  const blob = (x, y, r, col, a) => { const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, col.replace("A", a)); gr.addColorStop(1, col.replace("A", 0)); g.fillStyle = gr; g.fillRect(x - r, y - r, 2 * r, 2 * r); };
  const d = (k) => Math.sin(ts * 0.6 + k) * 30 * u;
  blob(w * 0.12 + d(1), h * 0.1, 420 * u, "rgba(20,200,220,A)", 0.55);
  blob(w * 0.62 + d(2), h * 0.2, 380 * u, "rgba(255,40,220,A)", 0.85);
  blob(w * 0.78 + d(3), h * 0.12, 300 * u, "rgba(200,60,255,A)", 0.7);
  blob(w * 0.25 + d(4), h * 0.55, 380 * u, "rgba(120,40,200,A)", 0.45);
  blob(w * 0.55 + d(5), h * 0.95, 500 * u, "rgba(40,60,255,A)", 0.6);
  // 하트·음표 빛
  const heart = (x, y, sz, col) => {
    g.save(); g.translate(x, y); g.scale(sz, sz); g.beginPath();
    g.moveTo(0, 0.3); g.bezierCurveTo(0, 0, -0.5, 0, -0.5, 0.3); g.bezierCurveTo(-0.5, 0.6, 0, 0.75, 0, 1);
    g.bezierCurveTo(0, 0.75, 0.5, 0.6, 0.5, 0.3); g.bezierCurveTo(0.5, 0, 0, 0, 0, 0.3);
    g.fillStyle = col; g.fill(); g.restore();
  };
  g.filter = `blur(${10 * u}px)`;
  g.globalAlpha = 0.55;
  heart(w * 0.66 + d(6) * 0.5, h * 0.06, 300 * u, "rgba(255,70,230,0.8)");
  heart(w * 0.56 - d(7) * 0.5, h * 0.12, 220 * u, "rgba(255,120,240,0.6)");
  g.globalAlpha = 1;
  g.font = `${260 * u}px "Segoe UI Symbol", sans-serif`;
  g.textBaseline = "alphabetic";
  const notesG = [["♪", 0.3, 0.98, "rgba(60,90,255,0.55)"], ["♫", 0.5, 1.0, "rgba(80,70,255,0.5)"], ["♬", 0.72, 0.95, "rgba(150,60,255,0.5)"],
    ["♪", 0.9, 0.9, "rgba(200,60,255,0.45)"], ["♩", 0.08, 0.86, "rgba(40,140,255,0.4)"], ["♫", 0.18, 0.4, "rgba(40,200,230,0.25)"]];
  g.filter = `blur(${4 * u}px)`;
  notesG.forEach(([ch, x, y, col], k) => { g.fillStyle = col; g.fillText(ch, w * x + d(k + 8), h * y + Math.sin(ts * 0.8 + k) * 12 * u); });
  g.filter = "none";
}

// ---------- 곡 미리듣기: 노래찾기에서 고른 곡(마우스를 올리거나 한 번 누른 곡)의 후렴 20초 ----------
// 소리는 Web Audio로(아이폰·아이패드는 <audio> 음량을 못 바꿔서 서서히 키우고 줄이기가 안 됨)
const PV = { want: null, since: 0, id: null, node: null, gain: null, bufs: new Map(), loading: null, blocked: false, touched: false };
const PV_WAIT = 0.3, PV_VOL = 0.85;
async function previewBuf(entry) {
  if (PV.bufs.has(entry.id)) return PV.bufs.get(entry.id);
  const b = await loadAudio(entry.preview);
  PV.bufs.set(entry.id, b);
  if (PV.bufs.size > 4) PV.bufs.delete(PV.bufs.keys().next().value); // 최근 4곡만 들고 있음(아이패드 메모리)
  return b;
}
function stopPreview(fade = 0) {
  const { node, gain } = PV;
  PV.node = PV.gain = PV.id = null;
  if (!node) return;
  const ctx = audio.ctx, t = ctx.currentTime;
  if (fade > 0) { gain.gain.cancelScheduledValues(t); gain.gain.setValueAtTime(gain.gain.value, t); gain.gain.linearRampToValueAtTime(0, t + fade); try { node.stop(t + fade + 0.02); } catch (e) {} }
  else { try { node.stop(); } catch (e) {} }
}
async function playPreview(entry) {
  const ctx = audio.ctx;
  if (ctx.state !== "running") { PV.blocked = true; return; } // 아직 한 번도 누르지 않음(브라우저가 소리를 막음)
  PV.blocked = false;
  stopPreview(0.25);
  PV.id = entry.id;
  const id = entry.id;
  let buf;
  try { buf = await previewBuf(entry); } catch (e) { console.warn(e); return; }
  if (PV.id !== id || PV.want !== id) return; // 받는 동안 다른 곡으로 옮김
  const s = ctx.createBufferSource(), g = ctx.createGain(), t = ctx.currentTime + 0.02;
  s.buffer = buf;
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(PV_VOL, t + 0.4);
  s.connect(g).connect(ctx.destination);
  s.start(t);
  s.onended = () => { if (PV.node === s) { PV.node = PV.gain = null; } }; // 끝까지 들으면 그대로 조용히(PV.id는 남겨 다시 안 틂)
  PV.node = s; PV.gain = g;
}
// 매 프레임: 지금 들려줄 곡 = 노래찾기가 열려 있고, 사람이 직접 고른(마우스·손가락·화살표) 곡
function syncPreview(now) {
  const on = M.search && M.state !== "song" && !ST.open && !M.busy && PV.touched;
  const entry = on ? searchRows()[M.search.sel] : null;
  const want = entry && entry.preview ? entry.id : null;
  if (want !== PV.want) { PV.want = want; PV.since = now; if (!want) stopPreview(0.3); }
  if (want && PV.id !== want && now - PV.since >= PV_WAIT && !(PV.blocked && audio.ctx.state !== "running")) playPreview(entry);
}
function touchSel(i) { if (!M.search) return; PV.touched = true; if (i != null) M.search.sel = i; }

// ---------- 루프 ----------
function loop() {
  const now = performance.now() / 1000;
  syncPreview(now);
  if (audio.needTap && audio.ctx.state === "running") { audio.needTap = false; if (M.popup?.tap) M.popup = null; }
  if (M.state === "song") {
    const t = songTime();
    micStep(t);
    if (quizActive()) { quizTick(t); if (QUIZ.recog && t > SONG.end) recogStop(); }
    render(t);
    if (audio.playing && !audio.paused && t > SONG.end + (scoreAtEnd() ? CFG.machine.scoreHoldSeconds : 0.8)) finishSong();
  }
  $("#songview").style.display = M.state === "song" ? "" : "none"; // visibility는 안의 visible이 이겨서 display로
  renderMachine(machineView(now));
  requestAnimationFrame(loop);
}

// ---------- 노래방 기계: 화면 상태 → view ----------
const findNo = (no) => CATALOG.find((c) => c.no === no);
function machineView(now) {
  const mc = CFG.machine;
  const v = { bar: null, popup: null, search: null, brand: true, queue: M.queue.length };
  if (M.input && now - M.inputAt > mc.inputTimeoutSeconds) M.input = "";
  if (M.flash && now > M.flash.until) M.flash = null;
  if (M.popup && M.popup.until && now > M.popup.until) M.popup = null;
  if (M.input) {
    const hit = findNo(M.input);
    v.bar = { label: "선곡", no: M.input, caret: !hit && Math.floor(now * 2) % 2 === 0, title: hit ? hit.title : (M.input.length >= 5 ? "없는 곡 번호입니다" : ""), artist: hit?.artist, warn: !hit && M.input.length >= 5 };
  } else if (M.flash) v.bar = M.flash.bar;
  else if (M.state === "song" && M.current && mc.nowBarDuringSong && songTime() < SONG.end) v.bar = { label: "현재곡", no: M.current.no, title: M.current.title, artist: M.current.artist };
  else if (M.state === "idle" && M.queue.length) v.bar = { label: "예약곡", no: M.queue[0].no, title: M.queue[0].title, artist: M.queue[0].artist };
  if (M.state === "song" && songTime() >= SONG.end && !v.bar) v.brand = false; // 점수 화면엔 자기 위 띠가 있음
  if (M.popup) v.popup = M.popup;
  if (M.search) { const rows = searchRows(); v.search = { rows, sel: M.search.sel, query: M.search.query, pv: !!PV.node && PV.id === rows[M.search.sel]?.id }; }
  if (ST.open) { v.settings = settingsView(); v.popup = M.popup && !M.popup.pause ? M.popup : null; }
  v.home = M.state === "idle" && !M.search && !ST.open && !(maker && maker.isOpen()); // 노래찾기를 닫은 대기 화면 = 로고 첫 화면(12/9 사용자)
  return v;
}
function searchRows() {
  const q = (M.search?.query || "").trim().toLowerCase();
  return q ? CATALOG.filter((c) => c.title.toLowerCase().includes(q) || c.artist.toLowerCase().includes(q) || c.no.startsWith(q)) : CATALOG;
}
function flash(label, entry, secs = 2.5) {
  M.flash = { bar: { label, no: entry.no, title: entry.title, artist: entry.artist }, until: performance.now() / 1000 + secs };
}
function popup(head, body, secs = 2.2, chip) { M.popup = { head, body, chip, until: secs ? performance.now() / 1000 + secs : 0 }; }

function goIdle() {
  recogStop();
  M.state = "idle"; M.current = null;
  stopSources(); audio.playing = false; audio.paused = false; audio.pausedAt = 0;
  setBackground(CFG.machine.idleBackground || CFG.background);
  const bg = $("#bg"); if (bg) { bg.loop = true; bg.play().catch(() => {}); }
  status("대기 중");
  if (CFG.machine.idleShowsList) openSearch(); // 리모컨이 없으니 대기 화면엔 곡 목록부터 (Esc로 닫으면 빈 대기 화면, 화면 누르면 다시)
}

// 시작 버튼: 이 곡을 지금 부른다 (부르는 중이면 끊고 바꿈 — 노래방 기계와 같음)
async function startSong(entry, { listen = false } = {}) {
  if (M.busy) return;
  wakeAudio(); // 누름 안(첫 await 전)
  LISTEN = listen;
  M.busy = true; M.input = ""; closeSearch();
  try {
    if (M.state === "song") { stopRecording(true); stopSources(); audio.playing = false; recogStop(); }
    const slow = setTimeout(() => popup("곡 준비 중", "잠시만 기다려 주세요", 0), 250);
    await loadSong(entry.id);
    clearTimeout(slow); M.popup = null;
    if (takeBuf && mode === "replay") await prepareTake();
    $("#songview").style.display = ""; // 낱말 위치를 재려면 보이는 상태여야 함
    layout();
    setBackground(SONG.background ? SONG_DIR + SONG.background : CFG.background);
    M.current = entry; M.state = "song";
    if (listen) flash("듣기 모드", entry, 3); // 위 띠에 잠깐 알림
    await start(0);
  } catch (e) { console.error(e); popup("곡을 열 수 없습니다", String(e.message || e), 3); M.state = "idle"; }
  finally { M.busy = false; }
}
function reserve(entry) {
  M.queue.push(entry); M.input = ""; closeSearch();
  flash("예약", entry);
  fetchSong(entry.id).catch(() => {});
}
// 노래 + 점수 화면이 끝나면 다음 예약곡, 없으면 대기 화면
function finishSong() {
  stopRecording(true);
  if (M.queue.length) startSong(M.queue.shift());
  else goIdle();
}
// 취소(Esc): 노래방 기계처럼 부르던 곡을 멈추고 대기 화면으로 (점수 없음)
function cancelSong() {
  stopRecording(true);
  goIdle();
}

function pressDigit(d) {
  const now = performance.now() / 1000;
  M.input = (M.input + d).slice(0, 5);
  M.inputAt = now;
  const hit = findNo(M.input);
  if (hit) fetchSong(hit.id).catch(() => {}); // 미리 읽기
}
function pressStart() {
  if (M.search) { const r = searchRows()[M.search.sel]; if (r) startSong(r); return; }
  if (M.input) {
    const hit = findNo(M.input);
    if (hit) startSong(hit); else { popup("안내", "없는 곡 번호입니다"); M.input = ""; }
    return;
  }
  if (M.state === "idle" && M.queue.length) return startSong(M.queue.shift());
  if (M.state === "idle") popup("안내", "곡 번호를 누르고 시작을 눌러 주세요\n번호를 모르면 노래찾기(Tab)", 2.5);
}
function pressListen() { // 듣기로 시작: 고른 곡(노래찾기)·누른 번호 / 부르는 중이면 듣기↔부르기 바꾸기
  if (M.search) { const r = searchRows()[M.search.sel]; if (r) startSong(r, { listen: true }); return; }
  if (M.input) {
    const hit = findNo(M.input);
    if (hit) startSong(hit, { listen: true }); else { popup("안내", "없는 곡 번호입니다"); M.input = ""; }
    return;
  }
  if (M.state === "song") return toggleListen();
  popup("안내", "곡 번호를 누르고 L, 또는 노래찾기(Tab)에서 듣기를 눌러 주세요", 2.5);
}
function toggleListen() { // 지금 시각에서 듣기 ↔ 부르기 바꾸기 (부르기로 바꾸면 그 뒤부터 채점)
  if (M.state !== "song" || MANUAL) return;
  const t = songTime();
  LISTEN = !LISTEN; M.popup = null;
  flash(LISTEN ? "듣기 모드" : "부르기 모드", M.current, 1.8);
  start(Math.max(0, t), { keepScore: true });
}
function pressReserve() {
  if (M.search) { const r = searchRows()[M.search.sel]; if (r) reserve(r); return; }
  if (!M.input) return;
  const hit = findNo(M.input);
  if (hit) reserve(hit); else { popup("안내", "없는 곡 번호입니다"); M.input = ""; }
}
function openSearch() {
  M.input = "";
  M.search = { sel: 0, query: "" };
  PV.touched = false; // 목록을 막 열었을 땐 조용히 — 직접 고른 뒤부터 미리듣기
  const si = $("#searchInput"); si.value = "";
  if (!TOUCH) si.focus(); // 터치 기기는 검색칸을 눌렀을 때만 자판
}
function searchPage(d) { // 한 쪽(9곡)씩 넘기기 — 리모컨 쪽 넘김 / 화면 밀기 / 마우스 휠
  if (!M.search) return;
  const n = searchRows().length, per = 9;
  if (n <= per) return;
  const pages = Math.ceil(n / per), cur = Math.floor(M.search.sel / per);
  const next = (cur + d + pages) % pages;
  touchSel(Math.min(n - 1, next * per));
}
function closeSearch() { M.search = null; $("#searchInput").blur(); }

// ---------- 일시정지 안내 상자 (누를 수 있음) ----------
function pausePopup() {
  const t = songTime();
  const chips = [["시작", "계속 부르기", "resume"], ["처음부터", "다시", "restart"]];
  if (inGap(t) != null) chips.push(["간주", "건너뛰기", "interlude"]); // 전주·간주 중일 때만
  if (chorusStarts().some((c) => c - JUMP_LEAD > t + 0.5)) chips.push(["후렴", "바로 가기", "chorus"]);
  chips.push([LISTEN ? "듣기" : "부르기", LISTEN ? "부르기로 바꾸기" : "듣기로 바꾸기", "listen"], ["취소", "그만 부르기", "stop", "red"], ["메뉴", "환경설정", "menu"]);
  return { head: "일시정지", body: "", pause: true, until: 0, chips };
}
function popupAct(act) {
  if (act.startsWith("del:")) return deleteMine(act.slice(4));
  if (act === "dismiss") { M.popup = null; return; }
  if (act === "resume") { if (audio.paused) togglePause(); }
  else if (act === "chorus") jumpChorus();
  else if (act === "interlude") jumpInterlude();
  else if (act === "restart") { M.popup = null; stopRecording(false); start(0); }
  else if (act === "stop") { M.popup = null; cancelSong(); }
  else if (act === "listen") toggleListen();
  else if (act === "menu") openSettings();
}

// ---------- 환경설정 (분류 → 항목 → 값) ----------
const MELODY = [["없음", "none"], ["악기", "instrument"], ["원곡 보컬 작게", "vocal", 0.12], ["원곡 보컬 표준", "vocal", 0.3], ["원곡 보컬 크게", "vocal", 0.6]]; // 멜로디 가이드 고르기
const SYNCS = [-100, -50, 0, 50, 100, 150, 200, 250, 300, 400];
const short = (s, n = 22) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
function settingsModel() {
  return [
    { name: "화면 설정", items: [
      { name: "화면비", values: () => ["화면 맞춤", ...Object.keys(ASPECTS)], get: () => (ASPECT === "auto" ? "화면 맞춤" : ASPECT), set: (v) => setAspect(v === "화면 맞춤" ? "auto" : v) },
      { name: "전체 화면", values: () => ["끄기", "켜기"], get: () => (fsEl() ? "켜기" : "끄기"), set: (v) => (v === "켜기" ? fsReq() : fsExit()) },
    ] },
    { name: "마이크/음악 설정", items: [
      { name: "마이크", values: () => ["기본", ...micDevices.map((d, i) => short(d.label || `마이크 ${i + 1}`))],
        get: () => { const i = micDevices.findIndex((d) => d.deviceId === micId); return i < 0 ? "기본" : short(micDevices[i].label || `마이크 ${i + 1}`); },
        set: async (v, i) => { micId = i ? micDevices[i - 1].deviceId : ""; if (mic) { mic.stream.getTracks().forEach((t) => t.stop()); mic = null; await openMic(); } } },
      { name: "멜로디", values: () => MELODY.map((g) => g[0]), get: () => (CFG.melodyMode === "none" ? "없음" : CFG.melodyMode === "instrument" ? "악기" : MELODY.slice(2).reduce((b, g) => (Math.abs(g[2] - CFG.guideVocalVolume) < Math.abs(b[2] - CFG.guideVocalVolume) ? g : b))[0]),
        set: (v, i) => { const g = MELODY[i]; CFG.melodyMode = g[1]; if (g[1] === "vocal") CFG.guideVocalVolume = g[2]; try { localStorage.setItem("aplus.melody", g[1] === "vocal" ? `vocal:${g[2]}` : g[1]); } catch (e) {} applyMelody(); },
        note: () => (bars ? "악기 = 반주 위에 멜로디를 피아노 소리로 들려줘요(기본). 원곡 보컬 = 원래 노래를 작게 같이 틀어요" : "이 곡은 악보 가이드가 없어 악기 멜로디를 쓸 수 없어요(원곡 보컬만)") },
      { name: "소리 지연 보정", values: () => SYNCS.map((x) => (x ? `${x > 0 ? "+" : "−"}${Math.abs(x)}ms` : "0ms")), get: () => (SYNC_MS ? `${SYNC_MS > 0 ? "+" : "−"}${Math.abs(SYNC_MS)}ms` : "0ms"),
        set: (v, i) => { SYNC_MS = SYNCS[i]; try { localStorage.setItem("aplus.sync", String(SYNC_MS)); } catch (e) {} if (audio.playing) audio.outLat = audio.outLatDev + SYNC_MS / 1000; },
        note: "화면(가사·악보)이 들리는 소리보다 빠르면 +, 느리면 −. 블루투스 이어폰·스피커는 소리가 늦게 나와서 +100~+250ms가 필요할 수 있어요" },
      { name: "퀴즈 모드", values: () => ["끄기", "켜기"], get: () => (QUIZ.on ? "켜기" : "끄기"),
        set: (v) => { QUIZ.on = v === "켜기"; try { localStorage.setItem("aplus.quiz", QUIZ.on ? "1" : "0"); } catch (e) {} if (M.state === "song") popup("퀴즈 모드", "다음 곡부터 적용돼요", 2.2); },
        note: "가사 속 용어를 두 보기 중 맞는 쪽으로 불러야 점수가 올라가요" },
      { name: "마이크 입력", meter: true },
    ] },
    { name: "녹음", items: [
      { name: "내 녹음 저장", action: saveTake, note: () => (recChunks.length ? "방금 부른 노래를 다운로드 폴더에 저장 (Enter)" : "아직 녹음이 없습니다. 노래를 한 곡 부르면 저장할 수 있어요") },
      { name: "부르기 방식", values: () => ["마이크로 부르기", "녹음 다시 재생"], get: () => (mode === "live" ? "마이크로 부르기" : "녹음 다시 재생"),
        set: (v, i) => { mode = i ? "replay" : "live"; userFrames = new Float32Array(totalFrames).fill(NaN); if (mode === "replay") { if (takeBuf) prepareTake(); else $("#takeFile").click(); } } },
      { name: "녹음 파일 고르기", action: () => $("#takeFile").click(), note: () => (takeName ? `지금: ${short(takeName.split("/").pop(), 40)}` : "저장해 둔 녹음(webm)을 고릅니다 (Enter)") },
      { name: "녹음 밀기", num: { get: () => takeOffset, step: 0.01, set: async (x) => { takeOffset = x; if (takeBuf) await prepareTake(); } },
        hint: "↑↓ 0.01초, Enter 적용 — 녹음이 반주보다 늦으면 −" },
      { name: "녹음 소리", values: () => ["켜기", "끄기"], get: () => (takeAudible ? "켜기" : "끄기"), set: (v) => { takeAudible = v === "켜기"; } },
    ] },
    { name: "내 노래", items: [
      { name: "노래 추가", action: openMaker, note: () => "AI 작곡 앱에서 받은 곡 파일과 가사로 내 노래를 만들어요. 퀴즈도 넣을 수 있어요. 이 기기에만 저장돼요 (Enter)" },
      { name: "내 노래 지우기", values: () => { const m = CATALOG.filter((c) => c.mine); return m.length ? ["지울 곡 고르기", ...m.map((c) => short(`${c.no} ${c.title}`, 26))] : ["넣은 곡이 없어요"]; },
        get: () => (CATALOG.some((c) => c.mine) ? "지울 곡 고르기" : "넣은 곡이 없어요"),
        set: (v, i) => { if (!i) return; const c = CATALOG.filter((x) => x.mine)[i - 1]; if (!c) return;
          M.popup = { head: "내 노래 지우기", body: `${c.no} ${c.title}\n이 기기에서 지울까요?`, until: 0, confirm: `del:${c.id}`, chips: [["지우기", "", `del:${c.id}`, "red"], ["취소", "", "dismiss"]] }; } },
    ] },
  ];
}
const curItem = () => settingsModel()[ST.cat].items[ST.item];
function settingsView() {
  const model = settingsModel(), cat = model[ST.cat], item = cat.items[ST.item];
  let right = null;
  if (item.values) { const vals = item.values(); right = { kind: "values", values: vals, cur: vals.indexOf(item.get()), sel: ST.val }; }
  else if (item.action) right = { kind: "note", text: item.note() };
  else if (item.num) { const x = ST.col === 2 ? ST.num : item.num.get(); right = { kind: "num", text: `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(2)}초`, hint: item.hint }; }
  else if (item.meter) right = { kind: "meter", level: micLevel, text: mic ? "소리를 내 보세요" : "노래를 시작하면 마이크가 켜집니다" };
  return { col: ST.col, cat: ST.cat, item: ST.item, cats: model.map((c) => c.name), items: cat.items.map((x) => ({ name: x.name })), right };
}
function openSettings() {
  if (M.state === "song" && audio.playing && !audio.paused) togglePause(); // 부르는 중이면 멈추고 연다
  ST.open = true; ST.col = 0;
  $("#searchInput").blur();
}
function closeSettings() {
  ST.open = false;
  if (M.search && !TOUCH) $("#searchInput").focus();
}
function settingsEnter() {
  const item = curItem();
  if (ST.col === 0) { ST.col = 1; ST.item = 0; return; }
  if (ST.col === 1) {
    if (item.action) return item.action();
    if (item.values) { ST.col = 2; ST.val = Math.max(0, item.values().indexOf(item.get())); return; }
    if (item.num) { ST.col = 2; ST.num = item.num.get(); return; }
    return;
  }
  if (item.values) { const vals = item.values(); item.set(vals[ST.val], ST.val); }
  else if (item.num) item.num.set(Math.round(ST.num * 100) / 100);
  ST.col = 1;
}
function settingsMove(d) {
  const model = settingsModel();
  if (ST.col === 0) { ST.cat = (ST.cat + d + model.length) % model.length; ST.item = 0; }
  else if (ST.col === 1) { const n = model[ST.cat].items.length; ST.item = (ST.item + d + n) % n; }
  else { const item = curItem(); if (item.values) { const n = item.values().length; ST.val = (ST.val + d + n) % n; } else if (item.num) ST.num -= d * item.num.step; }
}
function settingsBack() { if (ST.col > 0) ST.col--; else closeSettings(); }

// 한 장씩 렌더의 인트로(t<0): 대기 화면 → 곡 번호를 한 자씩 누름 → 제목이 뜸 → 시작
function introView(t) {
  const mc = CFG.machine, I = mc.introSeconds;
  const e = M.current, no = e.no;
  const tt = t + I; // 인트로 시작부터 지난 시간
  const v = { bar: null, popup: null, search: null, brand: true, queue: 0 };
  const typeAt = 0.8, step = 0.22, startAt = I - 0.6;
  const n = Math.max(0, Math.min(no.length, Math.floor((tt - typeAt) / step) + 1));
  if (tt >= startAt) v.bar = { label: "현재곡", no, title: e.title, artist: e.artist };
  else if (n > 0) { const done = n >= no.length; v.bar = { label: "선곡", no: no.slice(0, n), caret: !done, title: done ? e.title : "", artist: done ? e.artist : "" }; }
  return { v, song: tt >= startAt };
}

// 한 장씩 렌더(영상용): ?clock=manual → window.karaoke.seek(t)
async function seekManual(t) {
  manualT = t;
  if (t < SONG.end) scorePhase = { scheduled: true, final: null };
  let mv = { bar: CFG.machine.nowBarDuringSong && t < SONG.end ? { label: "현재곡", no: M.current.no, title: M.current.title, artist: M.current.artist } : null, brand: t < SONG.end, queue: 0 }, songOn = true;
  if (t < 0 && INTRO) { const iv = introView(t); mv = iv.v; songOn = iv.song; }
  if (quizActive()) quizTick(t);
  $("#songview").style.display = songOn ? "" : "none";
  renderMachine(mv);
  const bg = $("#bg");
  if (NO_BG) { render(t); await new Promise((r) => requestAnimationFrame(() => r())); return; }
  if (bg.readyState < 1) await new Promise((r) => bg.addEventListener("loadedmetadata", r, { once: true }));
  const vt = t % (bg.duration || 1);
  if (Math.abs(bg.currentTime - vt) > 0.001) { await new Promise((r) => { bg.addEventListener("seeked", r, { once: true }); setTimeout(r, 1500); bg.currentTime = vt; }); }
  render(t);
  await new Promise((r) => requestAnimationFrame(() => r()));
}

// ---------- 조작 (리모컨 = 키보드, 마우스로도 누를 수 있음) ----------
function bindUI() {
  let curTimer = 0;
  addEventListener("mousemove", () => {
    document.body.classList.remove("hidecursor");
    clearTimeout(curTimer);
    curTimer = setTimeout(() => { if (M.state === "song" && !audio.paused && !ST.open) document.body.classList.add("hidecursor"); }, 2500);
  });
  // 노래찾기: 곡 누르면 고름 → 한 번 더 누르면 시작, 아래 띠 예약·시작·닫기·환경설정
  $("#search").addEventListener("click", (e) => {
    e.stopPropagation();
    if (!M.search) return;
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "start") return pressStart();
    if (act === "listen") return pressListen();
    if (act === "reserve") return pressReserve();
    if (act === "close") return closeSearch();
    if (act === "menu") return openSettings();
    if (act === "page") return searchPage(1);
    const row = e.target.closest(".row[data-i]");
    if (row) {
      const i = Number(row.dataset.i);
      // 고른 곡을 한 번 더 누르면 시작. 단, 브라우저가 소리를 막아 미리듣기를 아직 못 들었으면(PC에서 처음 누름) 이번엔 미리듣기만
      if (i === M.search.sel && PV.touched && !PV.blocked) pressStart();
      else { PV.blocked = false; touchSel(i); PV.since = 0; }
    }
    if (!TOUCH || e.target.closest(".q")) $("#searchInput").focus(); // 터치 기기는 검색칸(한글 가)을 눌러야 자판
  });
  if (TOUCH) { const pg = $("#search .foot .pg"); if (pg) pg.textContent = "쪽 넘김"; }
  // 마우스를 곡 위에 올리면 그 곡을 고르고 미리듣기 (손가락 누름이 흉내 내는 마우스 움직임은 빼야 '한 번 누르면 고름'이 안 깨짐)
  $("#search").addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse" || !M.search) return;
    const row = e.target.closest(".row[data-i]");
    if (row && (Number(row.dataset.i) !== M.search.sel || !PV.touched)) touchSel(Number(row.dataset.i)); // 처음 칠해진 첫 줄도 올리면 미리듣기
  });
  // 곡 목록 쪽 넘김: 마우스 휠, 화면 위아래로 밀기
  let wheelAt = 0;
  $("#search").addEventListener("wheel", (e) => { e.preventDefault(); const now = performance.now(); if (now - wheelAt < 250 || Math.abs(e.deltaY) < 8) return; wheelAt = now; searchPage(e.deltaY > 0 ? 1 : -1); }, { passive: false });
  let swipeY = null;
  $("#search").addEventListener("touchstart", (e) => { swipeY = e.touches[0].clientY; }, { passive: true });
  $("#search").addEventListener("touchend", (e) => {
    if (swipeY == null) return;
    const dy = e.changedTouches[0].clientY - swipeY; swipeY = null;
    if (Math.abs(dy) > 60) { e.preventDefault(); searchPage(dy < 0 ? 1 : -1); }
  });
  // 아이폰·아이패드: 소리는 손가락으로 누른 그 순간에만 켤 수 있다 → 처음 누를 때 소리 장치를 깨워 둔다
  const unlock = (e) => {
    if (audio.needTap && e.type !== "keydown") { audio.needTap = false; audio.swallowClick = true; if (M.popup?.tap) M.popup = null; }
    wakeAudio();
  };
  for (const ev of ["pointerdown", "touchend", "click", "keydown"]) addEventListener(ev, unlock, true);
  // 퀴즈 보기 누르기 = 그 보기로 답함 (일시정지 눌림으로 안 넘어가게 여기서 끊음)
  $("#lyrics").addEventListener("click", (e) => {
    const o = e.target.closest(".qo");
    if (!o) return;
    e.stopPropagation();
    const le = lineEls.find((x) => x.el === o.closest(".line"));
    if (le?.q) quizPick(le.q, Number(o.dataset.k), songTime());
  });
  $("#popup").addEventListener("click", (e) => {
    e.stopPropagation(); audio.swallowClick = false;
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act) popupAct(act);
  });
  $("#settings").addEventListener("click", (e) => {
    e.stopPropagation();
    const t = e.target.closest("[data-c0],[data-c1],[data-c2],[data-act]");
    if (!t) return;
    if (t.dataset.act === "close") return closeSettings();
    if (t.dataset.act === "back") return settingsBack();
    if (t.dataset.c0 != null) { ST.cat = Number(t.dataset.c0); ST.col = 1; ST.item = 0; return; }
    if (t.dataset.c1 != null) { ST.item = Number(t.dataset.c1); ST.col = 1; return settingsEnter(); }
    if (t.dataset.c2 != null) { const item = curItem(); if (item.values) { ST.col = 2; ST.val = Number(t.dataset.c2); settingsEnter(); } else if (item.num) settingsEnter(); }
  });
  // 빈 화면 누르기: 대기 화면이면 노래찾기, 부르는 중이면 일시정지, 점수 화면이면 넘기기
  $("#stage").addEventListener("click", () => {
    if (audio.swallowClick) { audio.swallowClick = false; return; } // 소리 켜기 누름
    if (ST.open || maker.isOpen()) return;
    if (M.state === "idle" && !M.search) return openSearch();
    if (M.state === "song") { if (songTime() > SONG.end) finishSong(); else togglePause(); }
  });
  $("#takeFile").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    takeName = f.name; takeSong = takeSongOf(f.name); takeOffset = 0; QUIZ.picks = null;
    takeBuf = await audio.ctx.decodeAudioData(await f.arrayBuffer());
    mode = "replay";
    await prepareTake();
    e.target.value = "";
  };
  const si = $("#searchInput");
  si.addEventListener("input", () => { if (M.search) { M.search.query = si.value; M.search.sel = 0; } });
  const isMenuKey = (e) => e.key === "m" || e.key === "M" || e.key === "F2" || e.key === "ContextMenu" || e.key === "ㅡ";
  addEventListener("keydown", (e) => {
    if (maker.isOpen()) return; // 노래 추가 화면은 자기 키를 씀(글자 입력·Space 누르고 있기)
    if (M.popup?.confirm) { // '지울까요?' 상자: Enter 예, Esc 아니오
      if (e.key === "Enter") { e.preventDefault(); popupAct(M.popup.confirm); return; }
      if (e.key === "Escape" || e.key === "Backspace") { e.preventDefault(); M.popup = null; return; }
    }
    if (e.key === "f" || e.key === "F" || e.key === "ㄹ") { if (!(M.search && document.activeElement === si)) { e.preventDefault(); fsEl() ? fsExit() : fsReq(); return; } }
    // 환경설정
    if (ST.open) {
      e.preventDefault();
      if (e.key === "ArrowDown") settingsMove(1);
      else if (e.key === "ArrowUp") settingsMove(-1);
      else if (e.key === "ArrowRight" || e.key === "Enter") settingsEnter();
      else if (e.key === "ArrowLeft" || e.key === "Escape" || e.key === "Backspace") settingsBack();
      else if (isMenuKey(e)) closeSettings();
      return;
    }
    if (e.key === "F2") { e.preventDefault(); return openSettings(); }
    // 노래 찾기: 글자는 숨은 입력칸으로(한글 조합), 나머지 키는 리모컨처럼
    if (M.search) {
      const rows = searchRows();
      if (e.key === "ArrowDown") { e.preventDefault(); touchSel(Math.min(rows.length - 1, M.search.sel + 1)); }
      else if (e.key === "ArrowUp") { e.preventDefault(); touchSel(Math.max(0, M.search.sel - 1)); }
      else if (e.key === "PageDown") { e.preventDefault(); touchSel(Math.min(rows.length - 1, M.search.sel + 9)); }
      else if (e.key === "PageUp") { e.preventDefault(); touchSel(Math.max(0, M.search.sel - 9)); }
      else if (e.key === "Enter" && e.shiftKey && !e.isComposing) { e.preventDefault(); pressListen(); } // Shift+Enter = 듣기
      else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); pressStart(); }
      else if ((e.key === "+" || e.code === "NumpadAdd") && !e.isComposing) { e.preventDefault(); pressReserve(); }
      else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeSearch(); }
      else if (e.key.length === 1 && document.activeElement !== si) si.focus();
      return;
    }
    if (isMenuKey(e)) { e.preventDefault(); return openSettings(); }
    if (M.state === "song" && quizActive() && (e.key === "1" || e.key === "2") && quizKey(Number(e.key) - 1)) return; // 퀴즈: 1 = A(위) 보기, 2 = B(아래) 보기
    if (M.state !== "song" && M.input && (e.key === "l" || e.key === "L" || e.key === "ㅣ")) { e.preventDefault(); return pressListen(); } // 번호 누르고 L = 듣기로 시작
    if (/^[0-9]$/.test(e.key)) { pressDigit(e.key); return; }
    if (e.key === "Backspace") { M.input = M.input.slice(0, -1); M.inputAt = performance.now() / 1000; return; }
    if (e.key === "Enter") { e.preventDefault(); if (M.state === "song" && audio.paused && !M.input) togglePause(); else pressStart(); return; }
    if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") { e.preventDefault(); pressReserve(); return; }
    if (e.key === "Tab") { e.preventDefault(); openSearch(); return; }
    if (e.key === "Escape") { if (M.input) M.input = ""; else if (M.state === "song") { M.popup = null; cancelSong(); } else if (M.popup) M.popup = null; return; }
    if (M.state !== "song") { if (e.code === "Space") { e.preventDefault(); pressStart(); } return; }
    if (e.code === "Space") { e.preventDefault(); togglePause(); }
    else if (e.key === "r" || e.key === "R" || e.key === "ㄱ") { M.popup = null; stopRecording(false); start(0); }
    else if (e.key === "s" || e.key === "S" || e.key === "ㄴ") { stopRecording(true); start(SONG.end - 0.05); }
    else if (e.key === "l" || e.key === "L" || e.key === "ㅣ") toggleListen();
    else if (e.key === "c" || e.key === "C" || e.key === "ㅊ") jumpChorus();
    else if (e.key === "j" || e.key === "J" || e.key === "ㅓ") jumpInterlude();
    else if (e.key === "ArrowRight") seekBy(5);
    else if (e.key === "ArrowLeft") seekBy(-5);
  });
  // 마이크 목록 (이름은 마이크를 한 번 허용한 뒤에 보임)
  navigator.mediaDevices?.enumerateDevices().then((d) => { micDevices = d.filter((x) => x.kind === "audioinput" && x.deviceId !== "default" && x.deviceId !== "communications"); }).catch(() => {});
}

window.__quizHear = (text) => { const t = songTime(); QUIZ.heard.push({ t, text: String(text), final: true }); if (mode === "live") quizLive(t); return QUIZ.heard.length; }; // 시험용: 지금 곡 시각에 이 글을 인식한 것처럼
window.karaoke = {
  ready: null,
  seek: (t) => seekManual(t),
  get score() { return scorer && scorer.score; },
  get song() { return SONG; },
  get notes() { return notes; },
  get machine() { return { state: M.state, input: M.input, queue: M.queue.map((q) => q.no), search: M.search, current: M.current?.no, settings: ST.open ? { ...ST } : null, paused: audio.paused, mode, guide: vocalVol(), melody: CFG.melodyMode, sync: SYNC_MS, aspect: ASPECT }; },
  key: (k) => dispatchEvent(new KeyboardEvent("keydown", { key: k, code: k === " " ? "Space" : "" })),
  get time() { return songTime(); },
  get ctx() { return audio.ctx; },
  get maker() { return maker && maker.state; },
  get catalog() { return CATALOG.map((c) => ({ id: c.id, no: c.no, title: c.title, mine: !!c.mine })); },
  get preview() { return { want: PV.want, id: PV.id, playing: !!PV.node, blocked: PV.blocked, ctx: audio.ctx?.state }; },
  get countdown() { const c = $("#count"); return c.style.visibility === "visible" ? c.textContent : ""; },
  get choruses() { return chorusStarts(); },
  get scoreFrames() { return scorer ? { upto: scorer.upto, count: scorer.count } : null; },
  get quiz() { // 시험용: 문제·판정·점수 한눈에
    return { on: QUIZ.on, active: quizActive(), recog: QUIZ.state, heard: QUIZ.heard.length, stats: quizStats(Infinity), final: scorer ? finalScore(false) : null,
      items: QUIZ.items.map((q) => ({ id: q.id, line: q.li, correct: q.correct, wrong: q.wrong, opts: q.opts, ws: q.ws, we: q.we, judgeAt: q.judgeAt, duck: q.duck, skipped: q.skipped, result: q.result })) };
  },
  hear: (text) => window.__quizHear(text),
  get userMidi() { return userFrames ? Array.from(userFrames, (x) => (Number.isNaN(x) ? null : Math.round(x * 100) / 100)) : null; }, // 시험용
  get targetMidi() { return scorer ? Array.from(scorer.target, (x) => (Number.isNaN(x) ? null : x)) : null; }, // 시험용
  get listen() { return LISTEN; }, // 시험용
  startListen: (no) => { const e = findNo(String(no)); return e ? startSong(e, { listen: true }) : null; }, // 시험용
  get micInfo() { let v = 0; if (userFrames) for (let i = 0; i < userFrames.length; i++) if (!Number.isNaN(userFrames[i])) v++; return { open: !!mic, level: micLevel, voicedFrames: v, ctx: audio.ctx?.state }; }, // 시험용: 마이크 상태와 부른 음정 칸 수
  get guideGain() { return audio.guideGain ? audio.guideGain.gain.value : null; }, // 시험용: 지금 멜로디(원곡 보컬) 이득
  setGuide(v) { CFG.guideVocalVolume = v; if (v > 0) CFG.melodyMode = "vocal"; applyGuide(songTime()); },
  get melody() { return { mode: CFG.melodyMode, on: melodyOn(), shift: NJ?.shift, notes: bars ? bars.length : 0, scheduled: audio.melody ? audio.melody.nodes.length : 0 }; },
  async renderMelody(sr = 44100, unit = false) { // 렌더 도구용: 악기 멜로디만 한 곡 길이로 구워 16비트 모노 wav(base64)로
    if (!bars) return null;
    const n = Math.ceil(sr * (SONG.end + 1.5)), off = new OfflineAudioContext(1, n, sr);
    scheduleMelody(off, off.destination, melodyNotes(bars, NJ.shift || 0), { base: 0, fromT: 0, gain: unit ? 1 : melodyGain(NJ.mrRms, CFG.melodyLevel || 1) });
    const d = (await off.startRendering()).getChannelData(0), pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(d[i] * 32767)));
    let bin = ""; const u8 = new Uint8Array(pcm.buffer); for (let i = 0; i < u8.length; i += 32768) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 32768));
    return { sr, b64: btoa(bin), mrRms: NJ.mrRms, gain: unit ? 1 : melodyGain(NJ.mrRms, CFG.melodyLevel || 1), active: bars.filter((b) => b.fl !== 2).map((b) => [b.start, b.end]) };
  },
  async duckTest(vol = 0.6) { // 원곡 보컬에 곡 안의 보컬 줄이기를 그대로 입혀 소리 크기를 잼(OfflineAudioContext)
    const buf = audio.buf.vocal, sr = buf.sampleRate;
    const off = new OfflineAudioContext(1, Math.ceil(sr * buf.duration), sr);
    const s = off.createBufferSource(), g = off.createGain();
    s.buffer = buf; g.gain.value = vol; s.connect(g).connect(off.destination); s.start(0);
    scheduleDuck(g.gain, vol, 0, 0, duckWins());
    const d = (await off.startRendering()).getChannelData(0);
    const rms = (a, b) => { const i0 = Math.max(0, Math.floor(a * sr)), i1 = Math.min(d.length, Math.floor(b * sr)); let x = 0; for (let i = i0; i < i1; i++) x += d[i] * d[i]; return Math.sqrt(x / Math.max(1, i1 - i0)); };
    return QUIZ.items.map((q) => ({ id: q.id, word: [q.ws, q.we], duck: q.duck, inside: rms(q.ws, q.we), before: rms(q.ws - 0.6, q.ws - 0.2), after: rms(q.duck[1] + 0.05, q.duck[1] + 0.45) }));
  },
  setUserFrames(fn) { for (let f = 0; f < totalFrames; f++) userFrames[f] = fn(f * HOP, scorer.target[f]); scorer.reset(); },
};
// 홈 화면 앱(PWA): 부른 곡은 기기에 남겨 둠. 렌더(한 장씩)·파일로 열 때는 안 씀
if ("serviceWorker" in navigator && !MANUAL && /^https?:$/.test(location.protocol) && qs.get("sw") !== "0") navigator.serviceWorker.register("sw.js").catch(() => {});
window.karaoke.ready = document.fonts.ready.then(init).then(() => true).catch((e) => { console.error(e); status("오류: " + e.message); throw e; });
