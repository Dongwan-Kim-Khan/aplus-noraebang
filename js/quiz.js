// 퀴즈 모드: 두 보기 중 어느 쪽을 불렀는지 가리는 글자 맞춤(음성 인식 결과 → 보기) + 문제 만들기.
// 브라우저 안 음성 인식(SpeechRecognition)이 돌려준 글자를 자모로 쪼개서 두 보기와 견준다.
// 이 파일은 화면(DOM)을 쓰지 않아서 Node에서도 그대로 시험된다. tools/quiz_answers.py 의 파이썬 판과 같은 규칙이어야 함.

const L = ["ㄱ", "ㄲ", "ㄴ", "ㄷ", "ㄸ", "ㄹ", "ㅁ", "ㅂ", "ㅃ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅉ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];
const V = ["ㅏ", "ㅐ", "ㅑ", "ㅒ", "ㅓ", "ㅔ", "ㅕ", "ㅖ", "ㅗ", "ㅘ", "ㅙ", "ㅚ", "ㅛ", "ㅜ", "ㅝ", "ㅞ", "ㅟ", "ㅠ", "ㅡ", "ㅢ", "ㅣ"];
const T = ["", "ㄱ", "ㄲ", "ㄱㅅ", "ㄴ", "ㄴㅈ", "ㄴㅎ", "ㄷ", "ㄹ", "ㄹㄱ", "ㄹㅁ", "ㄹㅂ", "ㄹㅅ", "ㄹㅌ", "ㄹㅍ", "ㄹㅎ", "ㅁ", "ㅂ", "ㅂㅅ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];

// 비슷하게 들리는 소리는 반만 틀린 걸로(노래는 받침·된소리가 뭉개짐)
const SIM_GROUPS = [
  [0.35, ["ㅐ", "ㅔ"], ["ㅒ", "ㅖ"], ["ㅙ", "ㅞ", "ㅚ"], ["ㄱ", "ㅋ", "ㄲ"], ["ㄷ", "ㅌ", "ㄸ"], ["ㅂ", "ㅍ", "ㅃ"], ["ㅈ", "ㅊ", "ㅉ"], ["ㅅ", "ㅆ"]],
  [0.6, ["ㄴ", "ㅁ", "ㅇ"], ["ㅓ", "ㅗ"], ["ㅡ", "ㅜ"]],
];
const SIM = new Map();
for (const [cost, ...groups] of SIM_GROUPS) for (const g of groups) for (const a of g) for (const b of g) if (a !== b && !SIM.has(a + b)) SIM.set(a + b, cost);

// 글자 다듬기: 한글·영문·숫자만 남김(띄어쓰기·기호 없앰, 소문자)
export function normalize(s) { return String(s ?? "").normalize("NFC").toLowerCase().replace(/[^가-힣a-z0-9]/g, ""); }

// 한글 음절 → 자모 낱글자 배열. 소리 안 나는 첫소리 ㅇ은 뺀다(연음: '함정이' → ㅎㅏㅁㅈㅓㅇㅣ)
export function jamo(str) {
  const out = [];
  for (const ch of normalize(str)) {
    const c = ch.charCodeAt(0) - 0xac00;
    if (c < 0 || c > 11171) { out.push(ch); continue; }
    const a = Math.floor(c / 588), b = Math.floor((c % 588) / 28), t = c % 28;
    if (a !== 11) out.push(L[a]);
    out.push(V[b]);
    if (t) out.push(...T[t]);
  }
  return out;
}

const subCost = (a, b) => (a === b ? 0 : SIM.get(a + b) ?? 1);

// 보기(자모 o)가 들은 글(자모 h) 어디엔가 들어 있는 정도: 가장 비슷한 부분을 찾아 고친 횟수(앞뒤 여분은 공짜)
export function bestCost(o, h) {
  const m = o.length, n = h.length;
  if (!m) return 0;
  let prev = Array.from({ length: n + 1 }, () => 0); // 줄 0: h 어디서 시작해도 비용 0
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j - 1] + subCost(o[i - 1], h[j - 1]), prev[j] + 1, cur[j - 1] + 1);
    prev = cur;
  }
  return Math.min(...prev);
}

// 두 보기 점수 0~1: 들은 글 전체(공백 없이 이은 것) · 낱말 하나씩 · 부분 단어(보기 앞부분만 들림) 중 가장 좋은 것
export function similarity(option, heardTexts) {
  const o = jamo(option);
  if (!o.length) return 0;
  const texts = heardTexts.map((x) => String(x ?? "")).filter((x) => normalize(x));
  if (!texts.length) return 0;
  const cands = [texts.map(normalize).join("")];
  for (const t of texts) for (const w of t.split(/\s+/)) if (normalize(w)) cands.push(normalize(w));
  let best = 0;
  for (const c of cands) {
    const h = jamo(c);
    best = Math.max(best, 1 - bestCost(o, h) / o.length);
    // 보기 앞·가운데 조각만 들린 경우(디플레…): 5자모 이상 조각이 보기 안에 그대로 들어 있으면 길이에 비례해 인정
    if (h.length >= 5 && h.length < o.length && o.join("").includes(h.join(""))) best = Math.max(best, 0.5 + 0.5 * (h.length / o.length));
  }
  return Math.max(0, Math.min(1, best));
}

export const THRESHOLD = (m) => (m <= 3 ? 0.95 : m <= 5 ? 0.7 : 0.58); // 보기가 짧을수록 더 정확해야 함
export const MARGIN = 0.12; // 두 보기 점수 차이가 이만큼은 나야 고름
export const MARGIN_EXACT = 0.06; // 한 보기가 글자 그대로 들렸으면(점수 1) 차이가 이만큼만 나도 고름 — 인플레이션/디플레이션처럼 한 글자 다른 보기용
const gap = (best) => (best >= 0.999 ? MARGIN_EXACT : MARGIN);

// 판정: 'correct' | 'wrong' | null(못 들음)
export function decide(heardTexts, correct, wrong) {
  const sc = similarity(correct, heardTexts), sw = similarity(wrong, heardTexts);
  const mc = jamo(correct).length, mw = jamo(wrong).length;
  let pick = null;
  if (sc >= THRESHOLD(mc) && sc - sw >= gap(sc)) pick = "correct";
  else if (sw >= THRESHOLD(mw) && sw - sc >= gap(sw)) pick = "wrong";
  return { pick, sc: Math.round(sc * 1000) / 1000, sw: Math.round(sw * 1000) / 1000 };
}

// ---------- 문제 만들기 ----------
export const FIXED_SEED = 7; // 보기 순서 섞기 씨앗 — 다시 재생·렌더해도 같은 자리
export function hash(str) { let h = 2166136261 ^ FIXED_SEED; for (const ch of String(str)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); } return (h >>> 0); }

const sq = (s) => String(s).replace(/\s+/g, " ").trim();
// 곡 id에 맞는 문제 목록(은행 → 가사 줄 위치). lines: 가사 시각이 밀기까지 적용된 줄 배열
export function buildItems(bank, songId, lines) {
  const set = (bank?.sets || []).find((s) => s.songs.includes(songId));
  if (!set) return [];
  const items = [], seen = new Map(); // 줄 글자 → 지금까지 나온 횟수
  lines.forEach((ln, li) => {
    const text = ln.words.map((w) => w.text).join(" ");
    const key = sq(text);
    const nth = (seen.get(key) || 0) + 1;
    seen.set(key, nth);
    for (const it of set.items) {
      if (typeof it.line === "number" ? it.line !== li : sq(it.line) !== key) continue;
      if (it.occ && !it.occ.includes(nth)) continue;
      // 낱말 칸 범위: 정답 글자가 걸친 낱말들
      let cursor = 0, a = -1, b = -1, from = 0, to = 0;
      const at = text.indexOf(it.word);
      if (at < 0) { console.warn("퀴즈: 줄에서 정답 글자를 못 찾음", it.line, it.word); continue; }
      ln.words.forEach((w, i) => {
        const s0 = cursor, e0 = cursor + w.text.length;
        if (a < 0 && at < e0) { a = i; from = at - s0; }
        if (b < 0 && at + it.word.length <= e0) { b = i; to = at + it.word.length - s0; }
        cursor = e0 + 1;
      });
      if (a < 0 || b < 0) continue;
      const prefix = ln.words[a].text.slice(0, from), suffix = ln.words[b].text.slice(to);
      // 보기 순서: 정답이 왼쪽/오른쪽인지는 글자에서 정한 씨앗으로(곡을 여러 번 틀어도 같음)
      const flip = (hash(key + "|" + it.word) >> 3) & 1;
      const we = ln.words[b].end;
      items.push({
        id: "L" + li, li, a, b, prefix, suffix, correct: it.word, wrong: it.wrong, note: it.note || "",
        opts: flip ? [it.wrong, it.word] : [it.word, it.wrong], correctSide: flip ? 1 : 0,
        ws: ln.words[a].start, we, judgeAt: we + 1.8, duck: [ln.words[a].start - 0.15, we + 0.1],
        result: null, skipped: false,
      });
    }
  });
  return items;
}

// ---------- 내 노래 퀴즈: 아무 AI 채팅(ChatGPT·Gemini·Claude)에 붙여 넣을 부탁 글 → 그 답을 붙여 넣으면 문제 목록 (12/9) ----------
// 서버·API 키 없이 쓰는 사람의 AI로 만든다. 답 모양은 줄마다 "가사 줄 | 정답 | 오답 | 설명", JSON 배열도 받는다.
const nospace = (s) => String(s ?? "").normalize("NFC").replace(/\s+/g, "");
const cleanCell = (c) => String(c ?? "").normalize("NFC").replace(/\*\*|__|`/g, "").replace(/^["'“”‘’「」『』\s]+|["'“”‘’「」『』\s]+$/g, "").replace(/\s+/g, " ").trim();

export function quizPrompt(title, lyricLines) {
  const uniq = [...new Set(lyricLines.map(sq).filter(Boolean))];
  return `아래는 내가 공부하려고 만든 노래 「${title || "내 노래"}」의 가사야. 이 가사로 노래방 퀴즈를 만들어 줘.
노래방 화면에서 가사 속 낱말 하나가 두 보기(정답·오답)로 바뀌어 나오고, 부르는 사람이 맞는 쪽을 불러야 점수가 올라가.

규칙
- 시험에 나올 핵심 용어·개념이 들어간 줄을 4~8개 고른다. 한 줄에 문제는 하나만.
- 정답: 그 줄에 있는 글자 그대로(띄어쓰기도 똑같이). 낱말 하나나 두 낱말.
- 오답: 헷갈리기 쉬운 반대말이나 비슷한 용어. 정답과 글자 수가 비슷하게. 왜 틀렸는지 분명해야 한다.
- 가사 줄은 아래 가사에서 한 글자도 바꾸지 말고 그대로 옮긴다.
- 답은 아래 모양으로만, 한 문제에 한 줄씩 쓴다. 표·번호·다른 설명은 쓰지 않는다.
가사 줄 | 정답 | 오답 | 왜 오답인지 한 줄

모양 예시 (다른 노래)
짧게 보면 우하향 우리 사랑 필립스 곡선 | 우하향 | 우상향 | 단기 필립스 곡선은 오른쪽 아래로 내려간다

가사
${uniq.join("\n")}`;
}

// 정답 글자를 줄 안에서 찾기: 그대로 → 띄어쓰기만 다른 것(줄의 원래 글자로 돌려줌)
function findInLine(line, word) {
  if (line.includes(word)) return word;
  const target = nospace(word);
  if (!target) return null;
  for (let i = 0; i < line.length; i++) {
    if (/\s/.test(line[i])) continue;
    let k = 0, j = i;
    while (j < line.length && k < target.length) { if (!/\s/.test(line[j])) { if (line[j] !== target[k]) break; k++; } j++; }
    if (k === target.length) return line.slice(i, j);
  }
  return null;
}

// text: AI 답 통째로, lyricLines: 이 곡 가사 줄 글자들 → { items: [{line, word, wrong, note}], errors: [{raw, why}] }
export function parseQuizText(text, lyricLines) {
  const byKey = new Map();
  for (const l of lyricLines) { const k = nospace(l); if (k && !byKey.has(k)) byKey.set(k, sq(l)); }
  const s = String(text || "").normalize("NFC");
  let rows = [];
  const js = s.match(/\[\s*\{[\s\S]*\}\s*\]/);
  if (js) try {
    const arr = JSON.parse(js[0]);
    if (Array.isArray(arr)) rows = arr.filter((o) => o && typeof o === "object").map((o) => ({ raw: JSON.stringify(o), f: [o.line ?? o["가사"], o.word ?? o.answer ?? o["정답"], o.wrong ?? o["오답"], o.note ?? o["설명"]].map(cleanCell) }));
  } catch (e) {}
  if (!rows.length) for (const r of s.split(/\r?\n/)) {
    const raw = r.trim();
    if (!raw.includes("|")) continue;
    const f = raw.replace(/^(?:[-*•>]|\d+[.)])\s*/, "").replace(/^\|/, "").replace(/\|$/, "").split("|").map(cleanCell);
    if (f.length < 3 || /^[-:\s]*$/.test(f.join(""))) continue; // 표 구분선
    if (/^가사/.test(f[0]) && /^정답/.test(f[1])) continue; // 머리줄
    rows.push({ raw, f });
  }
  const items = [], errors = [], used = new Set();
  for (const { raw, f } of rows) {
    const [l0, w0, x0, note = ""] = f;
    const line = byKey.get(nospace(l0));
    if (!line) { errors.push({ raw, why: "가사에 없는 줄이에요" }); continue; }
    if (used.has(line)) { errors.push({ raw, why: "한 줄에 문제는 하나만 돼요" }); continue; }
    const word = w0 && findInLine(line, w0);
    if (!word) { errors.push({ raw, why: `정답 '${w0 || ""}'이 그 줄에 없어요` }); continue; }
    if (!x0 || nospace(x0) === nospace(word)) { errors.push({ raw, why: "오답이 비었거나 정답과 같아요" }); continue; }
    if (x0.length > 20) { errors.push({ raw, why: "오답이 너무 길어요(20자까지)" }); continue; }
    used.add(line);
    items.push({ line, word, wrong: x0, note: note.slice(0, 200) });
  }
  return { items, errors };
}
