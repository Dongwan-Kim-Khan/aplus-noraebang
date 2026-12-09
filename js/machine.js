// 노래방 기계 화면: 위쪽 곡 줄(선곡·현재곡·예약), 안내 상자, 노래 찾기.
// 1920×1080 설계 단위로 잡은 자리.
// 그리기는 view 객체 하나만 보고 한다 → 마이크로 부를 때와 한 장씩 렌더(인트로)가 똑같이 나온다.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
function px(el, o) { for (const k in o) el.style[k] = typeof o[k] === "number" ? o[k] + "px" : o[k]; }

let G = { W: 1920, H: 1080, k: 1, land: true, rows: 9 };

export function layoutMachine(W, H, appName) {
  const land = W / H >= 1.2;
  const k = land ? Math.min(W / 1920, H / 1080) : W / 1500;
  const sx = land ? W / 1920 : k;
  G = { W, H, k, land, rows: 9 };
  const root = $("#machine");
  px(root, { width: W, height: H });

  // 위쪽 곡 줄: 높이 138, 남색 칸 x0~350, 번호 x372, 제목 x555 (글자 높이 45 → 58px)
  const bar = $("#nowbar");
  px(bar, { left: 0, top: 0, width: W, height: 138 * k, fontSize: 58 * k });
  px($(".lab", bar), { width: 350 * k, height: 138 * k, paddingTop: 72 * k, paddingRight: 10 * k, gap: 4 * k + "px" });
  px($(".lab .k", bar), { fontSize: 46 * k, height: 56 * k, padding: `0 ${12 * k}px`, borderRadius: 3 * k + "px" });
  px($(".lab .key", bar), { fontSize: 50 * k, height: 56 * k, minWidth: 108 * k, borderRadius: 3 * k + "px" });
  px($(".txt", bar), { left: 372 * k, top: 66 * k, right: (land ? 330 : 30) * k, gap: (land ? 46 : 30) * k + "px" });
  const brand = $("#brand");
  $(".name", brand).textContent = appName;
  // 세로 화면은 곡 줄이 좁아서 앱 이름을 줄 아래로
  px(brand, { right: (land ? 110 : 30) * sx, top: (land ? 82 : 160) * k, fontSize: 40 * k, gap: 10 * k + "px" });
  px($(".mark", brand), { width: 62 * k, height: 62 * k, fontSize: 36 * k });
  px($("#home"), { left: 0, top: 0, width: W, height: H, fontSize: Math.min(W, H) / 1080 * 40 }); // 대기 화면 = 로고 첫 화면(12/9)
  px($("#queuechip"), { right: (land ? 110 : 30) * sx, top: (land ? 150 : 236) * k, fontSize: 30 * k, padding: `${4 * k}px ${14 * k}px`, borderRadius: 6 * k + "px" });

  // 안내 상자: x540~1357, y323~612, 머리 82
  const pop = $("#popup");
  const pw = land ? 817 * sx : W * 0.86;
  px(pop, { left: (W - pw) / 2, top: land ? 323 * k : H * 0.36, width: pw, borderWidth: Math.max(1, 2 * k) + "px" });
  px($(".hd", pop), { height: 82 * k, fontSize: 52 * k });
  px($(".bd", pop), { padding: `${34 * k}px ${40 * k}px ${30 * k}px`, fontSize: 42 * k, minHeight: 200 * k });

  // 노래 찾기: 머리띠 x120~1785 y172~285, 목록 줄 간격 73 (9줄), 아래 띠 y925~1010
  const sr = $("#search");
  const x0 = land ? 120 * sx : W * 0.03, x1 = land ? 1785 * sx : W * 0.97, wS = x1 - x0;
  const top = land ? 172 * k : H * 0.2;
  const rowH = 73 * k;
  px(sr, { left: x0, top, width: wS, height: 113 * k + rowH * 9 + 22 * k + 85 * k });
  const hd = $(".head", sr);
  px(hd, { height: 113 * k, paddingLeft: 170 * k, gap: 18 * k + "px", borderRadius: `0 ${14 * k}px 0 0` });
  px($(".icon", hd), { left: 20 * k, top: 0, width: 130 * k, height: 113 * k });
  px($(".ttl", hd), { fontSize: 70 * k, marginRight: 30 * k });
  hd.querySelectorAll(".tab").forEach((t) => px(t, { fontSize: 42 * k, height: 68 * k, padding: `0 ${18 * k}px`, borderRadius: 6 * k + "px" }));
  px($(".q", hd), { fontSize: 44 * k, height: 68 * k, padding: `0 ${22 * k}px`, borderRadius: 6 * k + "px", gap: 10 * k + "px", marginRight: 0 });
  px($(".q i", hd), { width: 50 * k, height: 50 * k, fontSize: 40 * k });
  const list = $(".list", sr);
  px(list, { top: 113 * k, height: rowH * 9 + 22 * k, paddingTop: 0 });
  G.col = { num: 188 * k, title: land ? 350 * k : 240 * k, artist: wS * (land ? 0.665 : 0.64), rowH, font: 56 * k, numFont: 60 * k };
  px($(".foot", sr), { top: 113 * k + rowH * 9 + 22 * k - 12 * k, height: 85 * k, fontSize: 40 * k, paddingLeft: 300 * k * (land ? 1 : 0.5), paddingRight: 260 * k * (land ? 1 : 0.4), borderRadius: 42 * k + "px" });
  // 환경설정: 1920×1080 설계 단위를 화면에 맞춰 줄임 (세로 화면은 가로폭 기준, 위아래 가운데)
  const fs = land ? Math.min(W / 1920, H / 1080) : W / 1920;
  px($("#settings .frame"), { transform: `scale(${fs})`, left: (W - 1920 * fs) / 2, top: (H - 1080 * fs) / 2 });
  $(".foot", sr).querySelectorAll("kbd").forEach((b) => px(b, { fontSize: 34 * k, padding: `${4 * k}px ${16 * k}px`, borderRadius: 5 * k + "px", marginRight: 10 * k }));

}

// view = { bar: {label, key?, no, title, artist, caret?} | null, popup: {head, body, chip?} | null,
//          search: {rows:[{no,title,artist}], sel, query, pv(고른 곡 미리듣기 중)} | null, brand: bool, queue: n }
export function renderMachine(v) {
  const bar = $("#nowbar");
  if (v.bar) {
    bar.style.visibility = "visible";
    const b = v.bar;
    $(".lab .k", bar).textContent = b.label;
    const key = $(".lab .key", bar);
    key.style.display = b.key ? "inline-flex" : "none";
    key.textContent = b.key || "";
    $(".no", bar).innerHTML = esc(b.no) + (b.caret ? `<span class="caret">_</span>` : "");
    $(".ti", bar).textContent = b.title || "";
    $(".ar", bar).textContent = b.artist ? "- " + b.artist : "";
    $(".ti", bar).classList.toggle("warn", !!b.warn);
  } else bar.style.visibility = "hidden";
  $("#brand").style.visibility = v.brand && !v.home ? "visible" : "hidden";
  $("#home").classList.toggle("on", !!v.home); // 곡 목록·설정이 닫힌 대기 화면 = 로고 화면
  $("#brand").classList.toggle("onbar", !!v.bar && G.land); // 흰 곡 줄 위에선 회색 글자
  const qc = $("#queuechip");
  qc.style.visibility = v.queue ? "visible" : "hidden";
  qc.textContent = `예약 ${v.queue}곡`;

  const pop = $("#popup");
  if (v.popup) {
    pop.style.visibility = "visible";
    $(".hd", pop).textContent = v.popup.head;
    // chips: [[단추 글자, 설명, 동작, 색?], ...] — 누를 수 있음(data-act)
    const chips = v.popup.chips || (v.popup.chip ? [[v.popup.chip[0], v.popup.chip[1], "", "red"]] : []);
    const html = esc(v.popup.body).replace(/\n/g, "<br>") + (chips.length ? `<div class="chipline">${chips.map(([k, t, act, col]) => `<span data-act="${act || ""}"><kbd class="${col || "blue"}">${esc(k)}</kbd>${esc(t)}</span>`).join("")}</div>` : "");
    pop.style.pointerEvents = chips.length ? "auto" : "none"; // 단추 없는 안내는 클릭을 막지 않음
    const bd = $(".bd", pop);
    if (bd._html !== html) { bd.innerHTML = html; bd._html = html; }
  } else pop.style.visibility = "hidden";

  renderSettings(v.settings);

  const sr = $("#search");
  if (v.search) {
    sr.style.visibility = "visible";
    const { rows, sel, query, pv } = v.search;
    $(".q .qt", sr).textContent = query || "";
    const c = G.col;
    const page = Math.floor(Math.max(0, sel) / G.rows);
    const vis = rows.slice(page * G.rows, page * G.rows + G.rows);
    const list = $(".list", sr);
    const html = vis.map((r, i) => {
      const on = page * G.rows + i === sel;
      return `<div class="row${on ? " on" : ""}" data-i="${page * G.rows + i}" style="top:${i * c.rowH + 2}px;height:${c.rowH}px">` +
        `<span class="n" style="width:${c.num}px;font-size:${c.numFont}px">${esc(r.no)}</span>` +
        `<span class="t" style="left:${c.title}px;width:${c.artist - c.title - 20}px;font-size:${c.font}px">${hl(r.title, query)}</span>` +
        `<span class="a" style="left:${c.artist}px;right:20px;font-size:${c.font}px">${hl(r.artist, query)}</span>` +
        (on && pv ? `<span class="pv" style="font-size:${c.font * 0.8}px;right:${c.font * 0.45}px">♪</span>` : "") + `</div>`; // 미리듣기 나오는 중
    }).join("") + (rows.length ? "" : `<div class="row empty" style="top:2px;height:${c.rowH}px"><span class="t" style="left:${c.title}px;font-size:${c.font}px">찾는 노래가 없습니다</span></div>`);
    if (list._html !== html) { list.innerHTML = html; list._html = html; } // 바뀔 때만 다시 그림(마우스 클릭이 끊기지 않게)
  } else sr.style.visibility = "hidden";

}

// 찾는 글자는 하늘색 테두리 글자로
function hl(s, q) {
  s = String(s ?? "");
  if (!q) return esc(s);
  const i = s.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return esc(s);
  return esc(s.slice(0, i)) + `<b class="hit">${esc(s.slice(i, i + q.length))}</b>` + esc(s.slice(i + q.length));
}

// 환경설정 세 칸: 분류 → 항목 → 값
// st = { col, cat, item, cats:[이름], items:[{name, off}], right:{kind:'values'|'note'|'num'|'meter', values, cur, sel, text, hint, level} }
function renderSettings(st) {
  const el = $("#settings");
  if (!st) { el.style.visibility = "hidden"; return; }
  el.style.visibility = "visible";
  const it = (txt, cls, attr) => `<div class="it ${cls}" ${attr}>${esc(txt)}</div>`;
  const c0 = st.cats.map((c, i) => it(c, i === st.cat ? (st.col === 0 ? "focus" : "path") : "", `data-c0="${i}"`)).join("");
  const c1 = st.items.map((c, i) => it(c.name, (st.col >= 1 && i === st.item ? (st.col === 1 ? "focus" : "path") : "") + (c.off ? " off" : ""), `data-c1="${i}"`)).join("");
  let c2 = "";
  const r = st.right;
  if (st.col >= 1 && r) {
    if (r.kind === "values") c2 = r.values.map((x, i) => it(x, (i === r.cur ? "cur " : "") + (st.col === 2 && i === r.sel ? "focus" : ""), `data-c2="${i}"`)).join("");
    else if (r.kind === "note") c2 = `<div class="note">${esc(r.text)}</div>`;
    else if (r.kind === "num") c2 = `<div class="it${st.col === 2 ? " focus" : " cur"}" data-c2="0">${esc(r.text)}</div><div class="note">${esc(r.hint || "")}</div>`;
    else if (r.kind === "meter") c2 = `<div class="meter"><i></i></div><div class="note">${esc(r.text || "")}</div>`;
  }
  for (const [sel, html] of [[".c0", c0], [".c1", c1], [".c2", c2]]) {
    const box = $(sel, el);
    if (box._html !== html) { box.innerHTML = html; box._html = html; }
  }
  const m = $(".meter i", el);
  if (m) m.style.width = Math.min(100, (r.level || 0) * 400) + "%";
}
