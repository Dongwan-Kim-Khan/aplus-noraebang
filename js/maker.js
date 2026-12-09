// 노래 추가 화면 (환경설정 → 내 노래 → 노래 추가): 곡 파일 + 제목 + 가사 → 박자 맞추기(누르고 있기) → 이 기기에 저장.
// 서버가 없어서 받아쓰기(whisper)는 못 돌린다 → 사람이 들으면서 줄마다 '부르는 동안 누르고 있기'로 시각을 잡는다. 시각이 붙은 가사(LRC)면 그 시각을 그대로.
import { unzip, isAudioName, looksVocal, decodeParts, parseLyrics, fillEnds, buildLines, tagParts, makePreview, putMySong } from "./mysongs.js";
import { analyzeBuffer, segmentNotes } from "./pitch.js";
import { quizPrompt, parseQuizText, hash } from "./quiz.js";

const $ = (s, el) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const TAP_LEAD = 0.08; // 누르는 손은 소리보다 조금 늦음 → 시작을 살짝 당김
const ROLE = { mr: "반주", vocal: "보컬", skip: "안 씀" };

export function createMaker(env) { // env: { ctx(), nextNumber(), onSaved(rec), onClose() }
  const root = document.getElementById("maker");
  const S = { open: false, step: "form", files: [], lines: [], lrc: false, idx: 0, marks: [], hold: null, src: [], t0: 0, playing: false, mr: null, vocal: null, decodedKey: "", busy: false, raf: 0 };
  const ctx = () => env.ctx();
  const outLat = () => { const c = ctx(); return c.outputLatency || c.baseLatency || 0; };
  const now = () => ctx().currentTime - S.t0 - outLat();

  root.innerHTML = `<div class="hd"></div><div class="bd"></div><div class="ft"></div>
    <input type="file" class="pick" multiple accept="audio/*,.zip,.m4a,.mp3,.wav,application/zip" hidden>`;
  const hd = $(".hd", root), bd = $(".bd", root), ft = $(".ft", root), pick = $(".pick", root);

  // ---------- 1. 파일·제목·가사 ----------
  function showForm() {
    S.step = "form"; stop();
    hd.textContent = "노래 추가";
    if (!$(".form", bd)) {
      panel("form", `
        <div class="row"><b class="n">1</b><span class="lb">곡 파일</span><button data-a="pick">파일 고르기</button><span class="hint">AI 작곡 앱에서 받은 zip 그대로 · 반주+보컬 파일 · 원곡 하나</span></div>
        <div class="files"></div>
        <div class="row"><b class="n">2</b><span class="lb">제목</span><input class="ti" maxlength="40" placeholder="예: 우리 사랑 필립스 곡선" autocomplete="off"></div>
        <div class="row"><b class="n">3</b><span class="lb">버전·가수</span><input class="ar" maxlength="30" placeholder="내 노래" autocomplete="off"></div>
        <div class="row"><b class="n">4</b><span class="lb">가사</span><span class="hint">화면에 나올 한 줄씩, 부르는 순서대로 (후렴을 세 번 부르면 세 번). 줄 앞에 [00:12.30]처럼 시각이 붙어 있으면 박자 맞추기를 건너뛰어요</span></div>
        <textarea class="ly" spellcheck="false"></textarea>
        <div class="msg"></div>`);
    } else panel("form");
    renderFiles();
    ft.innerHTML = `<button class="gray" data-a="cancel">취소</button><button data-a="next">다음</button>`;
    msg("");
  }
  function renderFiles() {
    const box = $(".files", bd);
    if (!box) return;
    if (!S.files.length) { box.innerHTML = `<div class="empty">아직 고른 파일이 없어요</div>`; return; }
    const hasV = S.files.some((f) => f.role === "vocal");
    box.innerHTML = S.files.map((f, i) => `<div class="f"><span class="role ${f.role}" data-a="role" data-i="${i}">${ROLE[f.role]}</span><span class="nm">${esc(f.file.name)}</span></div>`).join("") +
      `<div class="hint">${hasV ? "보컬 파일로 음정 막대와 점수를 만들어요." : "보컬 파일이 없으면 반주(원곡)만 틀고 가사·3·2·1만 나와요 (음정 막대·점수 없음)."} 이름 앞 칸을 누르면 반주 → 보컬 → 안 씀</div>`;
  }
  async function addFiles(list) {
    S.files = [];
    for (const f of list) {
      if (/\.zip$/i.test(f.name) || f.type === "application/zip") {
        try { for (const x of await unzip(f)) if (isAudioName(x.name)) S.files.push({ file: x }); }
        catch (e) { msg("zip을 풀 수 없어요: " + e.message); }
      } else if (isAudioName(f.name) || /^audio\//.test(f.type)) S.files.push({ file: f });
    }
    // 보컬은 이름으로(vocals.m4a 등). 파일이 하나면 그걸 반주(원곡)로
    S.files.forEach((f) => (f.role = S.files.length > 1 && looksVocal(f.file.name) ? "vocal" : "mr"));
    if (S.files.filter((f) => f.role === "vocal").length > 1) S.files.forEach((f, i) => { if (f.role === "vocal" && i > S.files.findIndex((g) => g.role === "vocal")) f.role = "mr"; });
    const ti = $(".ti", bd);
    if (ti && !ti.value && list[0]) ti.value = list[0].name.replace(/\.[^.]+$/, "").replace(/[_-]?stems?$/i, "").replace(/_/g, " ").trim().slice(0, 40);
    renderFiles();
    msg(S.files.length ? "" : "소리 파일을 못 찾았어요 (mp3·m4a·wav·zip)");
  }
  async function next() {
    const mrF = S.files.filter((f) => f.role === "mr").map((f) => f.file), vF = S.files.find((f) => f.role === "vocal")?.file || null;
    const title = $(".ti", bd).value.trim(), text = $(".ly", bd).value;
    S.title = title; S.artist = $(".ar", bd).value.trim();
    if (!mrF.length) return msg("곡 파일(반주)을 골라 주세요");
    if (!title) return msg("제목을 적어 주세요");
    const p = parseLyrics(text);
    if (!p.lines.length) return msg("가사를 적어 주세요");
    S.lines = p.lines; S.lrc = p.lrc;
    const key = [...mrF, vF].map((f) => f && f.name + f.size).join("|");
    if (key !== S.decodedKey) {
      S.busy = true;
      try {
        S.mr = await decodeParts(ctx(), mrF, (k, n) => msg(`곡 읽는 중… ${n > 1 ? `${k + 1}/${n}` : ""}`));
        msg("곡 읽는 중…");
        S.vocal = vF ? await ctx().decodeAudioData(await vF.arrayBuffer()) : null;
        S.decodedKey = key;
      } catch (e) { console.warn(e); S.busy = false; return msg("이 파일은 소리로 읽을 수 없어요 (mp3·m4a·wav)"); }
      S.busy = false;
    }
    S.mrBlobs = mrF; S.vocalBlob = vF;
    msg("");
    if (S.lrc) {
      const bad = S.lines.find((l) => l.start > S.mr.duration);
      if (bad) return msg(`가사에 적힌 시각이 곡 길이(${mmss(S.mr.duration)})보다 뒤에 있어요: ${bad.text}`);
      S.marks = S.lines.map((l) => ({ text: l.text, start: l.start, end: null }));
      return showDone();
    }
    S.marks = []; S.idx = 0;
    showSync();
  }

  // ---------- 2. 박자 맞추기 ----------
  function showSync() {
    S.step = "sync";
    hd.textContent = "박자 맞추기";
    panel("sync", `
      <div class="top"><span class="cnt"></span><span class="tm"></span></div>
      <div class="bar"><i></i></div>
      <div class="prev"></div><div class="cur"></div><div class="nxt"></div>
      <div class="hold">줄을 부르기 시작할 때 누르고, 다 부르면 떼세요<small>키보드는 Space를 누르고 있기</small></div>
      <div class="msg"></div>`);
    ft.innerHTML = `<button class="gray" data-a="back">가사 고치기</button><button class="gray" data-a="undo">한 줄 전으로</button><button class="gray" data-a="restart">처음부터</button><button data-a="play">시작</button>`;
    const hold = $(".hold", bd);
    hold.addEventListener("pointerdown", (e) => { e.preventDefault(); hold.setPointerCapture?.(e.pointerId); holdStart(); });
    for (const ev of ["pointerup", "pointercancel"]) hold.addEventListener(ev, () => holdEnd());
    msg("시작을 누르면 곡이 나와요. 가사 줄이 시작될 때 아래 칸을 누르고 있다가 그 줄이 끝나면 떼요");
    tick();
  }
  function play(from = 0) {
    stopSources();
    const c = ctx();
    c.resume();
    const when = c.currentTime + 0.1;
    for (const b of [S.mr, S.vocal]) {
      if (!b) continue;
      const s = c.createBufferSource(); s.buffer = b; s.connect(c.destination);
      if (from < b.duration) s.start(when, from);
      S.src.push(s);
    }
    S.src[0].onended = () => { if (S.src[0] && S.src[0].buffer === S.mr && S.playing) { S.playing = false; if (S.step === "sync" && S.idx < S.lines.length) msg(`곡이 끝났어요. 남은 줄 ${S.lines.length - S.idx}개 — '한 줄 전으로'나 '처음부터'`); } };
    S.t0 = when - from; S.playing = true;
    const pb = $('[data-a="play"]', ft); if (pb) pb.style.display = "none";
    msg("");
  }
  function stopSources() { for (const s of S.src) { s.onended = null; try { s.stop(); } catch (e) {} } S.src = []; S.playing = false; }
  function stop() { stopSources(); S.hold = null; }
  function holdStart() {
    if (S.step !== "sync" || S.hold || S.idx >= S.lines.length) return;
    if (!S.playing) { if (!S.marks.length && S.idx === 0) play(0); return; }
    S.hold = { start: Math.max(0, now() - TAP_LEAD) };
    $(".hold", bd)?.classList.add("on"); $(".cur", bd)?.classList.add("on");
  }
  function holdEnd() {
    if (!S.hold) return;
    const st = S.hold.start, en = now();
    S.hold = null;
    $(".hold", bd)?.classList.remove("on"); $(".cur", bd)?.classList.remove("on");
    S.marks.push({ text: S.lines[S.idx].text, start: st, end: en - st < 0.35 ? null : en }); // 톡 치기만 했으면 끝은 나중에 어림
    S.idx++;
    if (S.idx >= S.lines.length) setTimeout(() => { if (S.step === "sync") { stop(); showDone(); } }, 700);
  }
  function undo() {
    if (!S.marks.length) return play(0);
    const m = S.marks.pop(); S.idx--;
    play(Math.max(0, m.start - 3));
  }
  function restart() { S.marks = []; S.idx = 0; play(0); }
  function tick() {
    cancelAnimationFrame(S.raf);
    if (!S.open || S.step !== "sync") return;
    const n = S.lines.length, t = S.playing ? Math.max(0, now()) : (S.marks.at(-1)?.start || 0);
    const set = (sel, v) => { const el = $(sel, bd); if (el && el.textContent !== v) el.textContent = v; };
    set(".cnt", `${Math.min(S.idx + 1, n)} / ${n}줄`);
    set(".tm", `${mmss(t)} / ${mmss(S.mr.duration)}`);
    const bar = $(".bar i", bd); if (bar) bar.style.width = `${Math.min(100, (100 * t) / S.mr.duration)}%`;
    set(".prev", S.lines[S.idx - 1]?.text || "");
    set(".cur", S.lines[S.idx]?.text || "끝! 잠깐만요…");
    set(".nxt", S.lines[S.idx + 1]?.text || "");
    S.raf = requestAnimationFrame(tick);
  }

  // ---------- 3. 저장 ----------
  function showDone() {
    S.step = "done"; stop();
    hd.textContent = "거의 다 됐어요";
    const ai = (href, name) => `<a href="${href}" target="_blank" rel="noopener">${name}</a>`;
    panel("done", `
      <div class="sum"><i class="ck">✓</i><span>가사 ${S.lines.length}줄 ${S.lrc ? "시각을 그대로 썼어요" : "박자를 다 맞췄어요"}</span><span class="no">노래 번호 <b>${env.nextNumber()}</b></span></div>
      <section class="quiz">
        <header><div><h3>퀴즈도 넣을까요?</h3><p>가사 속 용어가 두 보기로 나오고, 맞는 쪽을 불러야 점수가 올라가요</p></div><span class="opt">안 넣어도 돼요</span></header>
        <div class="steps">
          <div class="st" data-s="1"><b class="n">1</b><div class="tx"><strong>부탁 글 복사</strong><small>이 노래 가사가 들어 있어요</small></div><button data-a="qcopy">복사하기</button></div>
          <div class="st" data-s="2"><b class="n">2</b><div class="tx"><strong>AI한테 보내기</strong><small>아무 AI 채팅에 붙여 넣고 보내요</small></div><div class="ais">${ai("https://chatgpt.com/", "ChatGPT")}${ai("https://gemini.google.com/app", "Gemini")}${ai("https://claude.ai/new", "Claude")}</div></div>
          <div class="st" data-s="3"><b class="n">3</b><div class="tx"><strong>답 붙여 넣기</strong><small>AI 답을 통째로 복사해 와요</small></div><button data-a="qpaste">붙여 넣기</button></div>
        </div>
        <textarea class="qprompt" readonly hidden></textarea>
        <textarea class="qin" spellcheck="false" hidden placeholder="여기를 길게 눌러(PC는 Ctrl+V) AI 답을 붙여 넣어요"></textarea>
        <div class="qres"></div>
      </section>
      <div class="msg"></div>`);
    const qin = $(".qin", bd);
    if (S.quizText) qin.value = S.quizText;
    qin.addEventListener("input", () => { S.quizText = qin.value; renderQuiz(); });
    renderQuiz();
    ft.innerHTML = `<span class="note">이 기기에만 저장돼요</span>` + (S.lrc ? `<button class="gray" data-a="back">가사 고치기</button><button data-a="save">저장</button>`
      : `<button class="gray" data-a="resync">다시 맞추기</button><button data-a="save">저장</button>`);
  }
  // 퀴즈: AI 답 → 문제 목록 미리 보기(저장할 때 그대로 song.quiz로)
  const PROMPT_HEAD = "아래는 내가 공부하려고 만든 노래";
  function quizParse() { return parseQuizText(S.quizText || "", S.lines.map((l) => l.text)); }
  function stepDone(n, on) { const st = $(`.st[data-s="${n}"]`, bd); if (!st) return; st.classList.toggle("done", !!on); $(".n", st).textContent = on ? "✓" : String(n); }
  function renderQuiz() {
    const box = $(".qres", bd);
    if (!box) return;
    const txt = (S.quizText || "").trim();
    stepDone(1, S.copied || !!txt);
    if (!txt) { stepDone(2, false); stepDone(3, false); box.innerHTML = `<div class="ph">AI 답을 붙여 넣으면 여기에 문제가 미리 보여요</div>`; return; }
    if (txt.startsWith(PROMPT_HEAD)) { stepDone(3, false); box.innerHTML = `<div class="bad">이건 부탁 글이에요. AI한테 보내고 받은 <b>답</b>을 복사해 와 주세요</div>`; return; }
    const { items, errors } = quizParse();
    stepDone(2, items.length > 0); stepDone(3, items.length > 0);
    if (!items.length) { box.innerHTML = `<div class="bad">문제를 못 찾았어요. AI 답을 통째로 복사했는지 봐 주세요 <button class="lnk" data-a="qedit">직접 고치기</button></div>`; return; }
    const sq = (x) => String(x).replace(/\s+/g, " ").trim();
    const li = items.map((q) => {
      const i = q.line.indexOf(q.word), flip = (hash(sq(q.line) + "|" + q.word) >> 3) & 1;
      const opts = flip ? [[q.wrong, 0], [q.word, 1]] : [[q.word, 1], [q.wrong, 0]];
      const box2 = `<span class="qm">${opts.map(([o, ok], k) => `<span class="${ok ? "ok" : ""}"><i>${k ? "B" : "A"}</i>${esc(o)}</span>`).join("")}</span>`;
      return `<li><span class="ln">${esc(q.line.slice(0, i))}</span>${box2}<span class="ln">${esc(q.line.slice(i + q.word.length))}</span></li>`;
    }).join("");
    box.innerHTML = `<div class="okh"><span><i class="ck">✓</i>문제 <b>${items.length}개</b>를 넣었어요 <small>초록 글씨가 정답</small></span><button class="lnk" data-a="qedit">답 고치기</button></div><ul class="ql">${li}</ul>` +
      (errors.length ? `<div class="skip">가사와 안 맞는 ${errors.length}개는 뺐어요 (${esc(errors[0].why)}${errors.length > 1 ? " 등" : ""})</div>` : "");
  }
  async function copyPrompt() {
    const text = quizPrompt(S.title, S.lines.map((l) => l.text));
    const ta = $(".qprompt", bd), b = $('[data-a="qcopy"]', bd);
    try { await navigator.clipboard.writeText(text); S.copied = true; msg(""); if (b) { b.textContent = "복사됐어요"; setTimeout(() => (b.textContent = "다시 복사"), 1800); } renderQuiz(); return; }
    catch (e) { // 복사가 막힌 브라우저: 글을 보여 주고 전체 선택
      if (ta) { ta.hidden = false; ta.value = text; ta.focus(); ta.select(); }
      S.copied = true; renderQuiz();
      msg("자동 복사가 안 되는 브라우저예요. 위 글을 길게 눌러 전체 선택 → 복사해 주세요");
    }
  }
  function showPasteBox(focus = true) { const qin = $(".qin", bd); if (!qin) return; qin.hidden = false; qin.value = S.quizText || ""; if (focus) qin.focus(); }
  async function pasteAnswer() {
    let t = "";
    try { t = await navigator.clipboard.readText(); } catch (e) {}
    if (!t || !t.trim()) { showPasteBox(); msg("여기를 길게 눌러(PC는 Ctrl+V) AI 답을 붙여 넣어 주세요"); return; }
    msg(""); S.quizText = t; const qin = $(".qin", bd); if (qin) qin.value = t; renderQuiz();
  }
  async function save() {
    if (S.busy) return;
    S.busy = true;
    try {
      const end = S.mr.duration;
      let notes = [];
      if (S.vocal) { msg("음정 분석 0%"); notes = segmentNotes(await analyzeBuffer(S.vocal, { onProgress: (p) => msg(`음정 분석 ${Math.round(p * 100)}%`) })); }
      msg("저장 중…");
      const items = fillEnds(S.marks.map((m) => ({ ...m })), end);
      const lines = tagParts(buildLines(items));
      const ch = lines.find((l) => l.part === "chorus");
      const t0 = Math.max(0, (ch ? ch.start : (lines[Math.floor(lines.length * 0.35)]?.start ?? end * 0.35)) - 0.8);
      const preview = await makePreview(S.mr, S.vocal, t0).catch(() => null);
      const rec = {
        id: "my_" + Date.now().toString(36),
        song: { number: Number(env.nextNumber()), title: S.title || "내 노래", artist: S.artist || "내 노래", info: [], lines, end: +end.toFixed(3), lyricOffset: 0, ...(quizParse().items.length ? { quiz: quizParse().items } : {}) },
        mr: S.mrBlobs, vocal: S.vocalBlob, notes, preview, created: Date.now(),
      };
      await putMySong(rec);
      navigator.storage?.persist?.().catch(() => {});
      S.busy = false;
      close();
      env.onSaved(rec);
    } catch (e) { console.error(e); S.busy = false; msg("저장하지 못했어요: " + (e.message || e)); }
  }

  // ---------- 공통 ----------
  function msg(s) { const m = S.panel && $(".msg", S.panel); if (m) m.textContent = s; }
  // 몸통 칸: form(입력은 그대로 남음) / sync / done 중 하나만 보임
  function panel(name, html) {
    let el = $(`:scope > .${name}`, bd);
    if (!el) { el = document.createElement("div"); el.className = name; bd.appendChild(el); }
    if (html != null) el.innerHTML = html;
    for (const c of bd.children) c.style.display = c === el ? "" : "none";
    S.panel = el;
    return el;
  }
  root.addEventListener("click", async (e) => {
    e.stopPropagation();
    const a = e.target.closest("[data-a]")?.dataset.a;
    if (!a || (S.busy && a !== "cancel")) return;
    if (a === "pick") pick.click();
    else if (a === "role") { const f = S.files[Number(e.target.dataset.i)]; f.role = f.role === "mr" ? "vocal" : f.role === "vocal" ? "skip" : "mr"; if (f.role === "vocal") S.files.forEach((g) => g !== f && g.role === "vocal" && (g.role = "mr")); renderFiles(); }
    else if (a === "cancel") close();
    else if (a === "next") next();
    else if (a === "play") play(0);
    else if (a === "undo") undo();
    else if (a === "restart") restart();
    else if (a === "back") showForm();
    else if (a === "resync") { showSync(); }
    else if (a === "save") save();
    else if (a === "qcopy") copyPrompt();
    else if (a === "qpaste") pasteAnswer();
    else if (a === "qedit") showPasteBox();
  });
  pick.addEventListener("change", async () => { const fs = [...pick.files]; pick.value = ""; if (fs.length) await addFiles(fs); });
  // 키: 입력칸에선 그대로 두고, 박자 맞추기에선 Space 누르고 있기 · Esc 한 단계 뒤로
  const onKey = (e) => {
    if (!S.open) return;
    e.stopImmediatePropagation();
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || "");
    if (e.type === "keydown" && e.key === "Escape") { e.preventDefault(); if (S.step === "sync") showForm(); else if (S.step === "done") (S.lrc ? showForm() : showSync()); else close(); return; }
    if (S.step === "sync" && e.code === "Space" && !typing) {
      e.preventDefault();
      if (e.type === "keydown" && !e.repeat) holdStart(); else if (e.type === "keyup") holdEnd();
    }
  };
  addEventListener("keydown", onKey, true);
  addEventListener("keyup", onKey, true);

  function open() {
    S.open = true; S.files = []; S.marks = []; S.idx = 0; S.decodedKey = ""; S.mr = S.vocal = null; S.quizText = ""; S.copied = false;
    bd.innerHTML = "";
    root.style.visibility = "visible";
    showForm();
  }
  function close() {
    stop(); cancelAnimationFrame(S.raf);
    S.open = false; S.mr = S.vocal = null;
    root.style.visibility = "hidden";
    document.activeElement?.blur?.();
    env.onClose && env.onClose();
  }
  function layout(W, H, land) {
    const u = land ? Math.min(W / 1920, H / 1080) : W / 1080;
    const pw = land ? Math.min(W - 160 * u, 1560 * u) : W * 0.94, ph = land ? H - 120 * u : H * 0.84;
    root.classList.toggle("land", land);
    Object.assign(root.style, { left: (W - pw) / 2 + "px", top: (H - ph) / 2 + "px", width: pw + "px", height: ph + "px", fontSize: 34 * u + "px" });
  }
  return { open, close, layout, isOpen: () => S.open, get step() { return S.step; }, get state() { return { step: S.step, idx: S.idx, marks: S.marks.length, lines: S.lines.length, playing: S.playing, t: S.playing ? now() : null, open: S.open, files: S.files.map((f) => [f.file.name, f.role]) }; } };
}
