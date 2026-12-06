// 한글 → 노래방식 로마자(음절마다 띄우고 낱말 사이는 두 칸). 받침이 'ㅇ'으로 시작하는 다음 음절로 넘어가는 연음만 반영.
const INI = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const MED = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
const FIN = ["", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"];
// 연음될 때: [남는 받침, 다음 음절 첫소리]
const LINK = {
  1: ["", "g"], 2: ["", "kk"], 3: ["k", "s"], 4: ["", "n"], 5: ["n", "j"], 6: ["", "n"], 7: ["", "d"], 8: ["", "r"],
  9: ["l", "g"], 10: ["l", "m"], 11: ["l", "b"], 12: ["l", "s"], 13: ["l", "t"], 14: ["l", "p"], 15: ["", "r"],
  16: ["", "m"], 17: ["", "b"], 18: ["p", "s"], 19: ["", "s"], 20: ["", "s"], 22: ["", "j"], 23: ["", "ch"],
  24: ["", "k"], 25: ["", "t"], 26: ["", "p"], 27: ["", ""],
};

function split(ch) {
  const c = ch.charCodeAt(0) - 0xac00;
  if (c < 0 || c > 11171) return null;
  return [Math.floor(c / 588), Math.floor((c % 588) / 28), c % 28];
}

export function romanizeWord(word) {
  const syl = [...word].map((ch) => ({ ch, j: split(ch) }));
  const parts = [];
  let carry = null, latin = false;
  for (let i = 0; i < syl.length; i++) {
    const { ch, j } = syl[i];
    // 한글 아닌 글자(영어 낱말)는 이어 붙여 한 덩어리로: price → price (p r i c e 아님)
    if (!j) { const t = ch.replace(/[^\w~!?.,']/g, ""); if (latin && parts.length) parts[parts.length - 1] += t; else parts.push(t); latin = true; carry = null; continue; }
    latin = false;
    const [a, b, c] = j;
    let ini = carry !== null ? carry : INI[a];
    carry = null;
    let fin = FIN[c];
    const next = syl[i + 1] && syl[i + 1].j;
    if (c && next && next[0] === 11 && c !== 21 && LINK[c]) {
      fin = LINK[c][0];
      carry = LINK[c][1];
    } else if ((c === 27 || c === 6 || c === 15) && next) {
      // ㅎ 받침: 다음 ㄱ·ㄷ·ㅈ을 거센소리로 (하얗게 → ha ya ke)
      fin = c === 27 ? "" : c === 6 ? "n" : "l";
      carry = { 0: "k", 3: "t", 12: "ch" }[next[0]] ?? null;
    }
    parts.push(ini + MED[b] + fin);
  }
  return parts.filter(Boolean).join(" ");
}

export function romanizeLine(words) {
  return words.map((w) => romanizeWord(w)).join("  ");
}
