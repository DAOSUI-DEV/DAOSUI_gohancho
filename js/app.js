/* ごはん帖：画面
   - 記録：写真 → スマホの中のAIが料理の候補を出す／料理を探す／自分で入力 → 誰がどれだけ食べたか
   - 共有：sync.js（暗号化して公開MQTTサーバーで届け合う）。LINEへはリンク（文字）か、写真つきの共有 */
import { MEMBERS as M, MN, SLOTS, DEF_TARGET, SHARES as SH } from './conf.js';
import * as db from './db.js';
import { Group, NET, newKey, keyFromText, inviteUrl, appUrl, randomId, markOf } from './sync.js';
import * as foods from './foods.js';
import * as ai from './ai.js';
import * as cl from './claude.js';

/* ---- 小さな道具 ---- */
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const hm = d => pad(d.getHours()) + ':' + pad(d.getMinutes());
const pd = s => { const a = s.split('-').map(Number); return new Date(a[0], a[1] - 1, a[2]); };
const addD = (s, n) => { const d = pd(s); d.setDate(d.getDate() + n); return ymd(d); };
const md = s => { const d = pd(s); return (d.getMonth() + 1) + '/' + d.getDate() + '(' + '日月火水木金土'[d.getDay()] + ')'; };
const today = () => ymd(new Date());
const fmt = n => Math.round(+n || 0).toLocaleString('ja-JP');
const r1 = n => (Math.round((+n || 0) * 10) / 10).toLocaleString('ja-JP');
const rr = n => Math.round((+n || 0) * 10) / 10;
const num = (x, d) => { const n = parseFloat(String(x == null ? '' : x).replace(/,/g, '')); return Number.isFinite(n) && n >= 0 ? +n.toFixed(d || 0) : 0; };
const shL = v => { for (const [x, l] of SH) if (Math.abs(x - v) < 0.01) return l; return Math.round(v * 100) + '%'; };
const av = id => '<span class="av" style="--mc:var(--m-' + (MN[id] ? id : 'saito') + ')">' + (MN[id] ? MN[id][0] : '?') + '</span>';
const IC = {
  heart: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20z"/>',
  line: '<path d="M12 4c5 0 9 3.1 9 7s-4 7-9 7c-.8 0-1.6-.1-2.3-.2L5 20l.9-3.5C4.1 15.2 3 13.2 3 11c0-3.9 4-7 9-7z"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  share: '<path d="M12 3v12M7.5 7.5 12 3l4.5 4.5"/><path d="M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  spark: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/>'
};
const ic = k => '<svg viewBox="0 0 24 24" class="ic" aria-hidden="true">' + IC[k] + '</svg>';

/* ---- 状態 ---- */
const S = {
  all: new Map(), meals: [], cfg: { targets: Object.assign({}, DEF_TARGET) }, me: null, view: 'home',
  feedF: 'all', feedN: 30, albF: 'all', albQ: '', logM: 'saito', logD: today(), teamD: today(),
  det: null, after: null, dlgYes: null, key: null, mark: '', group: null, net: { up: false, names: [] }, dev: '', aiPrep: null
};
S.dev = db.local.get('gohan.dev', '') || (() => { const d = randomId(12); db.local.set('gohan.dev', d); return d; })();
{ const v = db.local.get('gohan.me', ''); if (MN[v]) { S.me = v; S.logM = v; } }
let F = null;

const tgt = id => S.cfg.targets[id] || DEF_TARGET[id];
const find = id => { const m = S.all.get(id); return m && !m.del ? m : null; };
const eatersOf = m => M.filter(x => m.eaters[x.id] > 0).map(x => ({ id: x.id, n: x.n, s: m.eaters[x.id] }));
const likers = m => M.map(x => x.id).filter(k => m.likes[k] && m.likes[k].v);
const ePct = (p, f, c) => { const e = p * 4 + f * 9 + c * 4; return e ? [p * 4 / e, f * 9 / e, c * 4 / e].map(x => Math.round(x * 100)) : [0, 0, 0]; };
const avg = a => { const b = a.filter(x => x > 0); return b.length ? b.reduce((s, x) => s + x, 0) / b.length : 0; };
const SRC = { ai: 'AI候補', db: '食品データ', manual: '手入力' };
function dayOf(id, date) {
  const rows = [];
  let k = 0, p = 0, f = 0, c = 0;
  for (const m of S.meals) {
    if (m.date !== date) continue;
    const s = m.eaters[id] || 0;
    if (!s) continue;
    rows.push({ m, s }); k += m.kcal * s; p += m.p * s; f += m.f * s; c += m.c * s;
  }
  rows.sort((a, b) => a.m.time.localeCompare(b.m.time));
  return { rows, k, p, f, c };
}
function rebuild() { S.meals = [...S.all.values()].filter(r => !r.del).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time) || b.at - a.at); }

/* ---- LINE・共有の文 ---- */
const tail = () => ['', '▶ ごはん帖 ' + appUrl()];
function mealText(m) { const es = eatersOf(m); return ['【ごはん帖】' + md(m.date) + ' ' + m.time + ' ' + m.slot, m.name + '　' + fmt(m.kcal) + ' kcal（P' + r1(m.p) + ' F' + r1(m.f) + ' C' + r1(m.c) + 'g）', ...es.map(e => '・' + e.n + (e.s === 1 ? '' : ' ' + shL(e.s)) + ' → ' + fmt(m.kcal * e.s) + ' kcal'), ...(m.note ? ['メモ：' + m.note] : []), ...tail()].join('\n'); }
function dayText(id, date) { const d = dayOf(id, date); return ['【ごはん帖】' + MN[id] + 'の' + md(date), '合計 ' + fmt(d.k) + ' kcal（目安 ' + fmt(tgt(id)) + '）', 'P' + r1(d.p) + 'g F' + r1(d.f) + 'g C' + r1(d.c) + 'g', ...d.rows.map(r => '・' + r.m.time + ' ' + r.m.slot + ' ' + r.m.name + (r.s === 1 ? '' : ' ' + shL(r.s)) + ' ' + fmt(r.m.kcal * r.s) + ' kcal'), ...tail()].join('\n'); }
function teamText(date) { const L = ['【ごはん帖】' + md(date) + ' みんなの食事']; for (const x of M) { const d = dayOf(x.id, date); L.push('', '■' + x.n + ' ' + fmt(d.k) + ' kcal（目安 ' + fmt(tgt(x.id)) + '）'); if (!d.rows.length) L.push('　記録なし'); for (const r of d.rows) L.push('　' + r.m.slot + ' ' + r.m.name + (r.s === 1 ? '' : ' ' + shL(r.s)) + ' ' + fmt(r.m.kcal * r.s) + ' kcal'); } return L.concat(tail()).join('\n'); }
function textFor(k) { const a = k.split('|'); if (a[0] === 'meal') { const m = find(a[1]); return m ? mealText(m) : ''; } if (a[0] === 'day') return dayText(a[1], a[2]); return teamText(a[1]); }
const lineHref = t => 'https://line.me/R/share?text=' + encodeURIComponent(t);
const canShare = typeof navigator.share === 'function';
const shareBtns = (k, label, sm) => '<a class="act lineb" href="' + esc(lineHref(textFor(k))) + '" target="_blank" rel="noopener">' + ic('line') + esc(label || 'LINEで送る') + '</a>' +
  (canShare ? '<button class="act' + (sm ? ' icon1' : '') + '" data-a="nshare" data-v="' + esc(k) + '" aria-label="' + (k.startsWith('meal|') ? '写真つきで共有' : '共有') + '">' + ic('share') + (sm ? '' : (k.startsWith('meal|') ? '写真つきで共有' : '共有')) + '</button>'
    : '<button class="act' + (sm ? ' icon1' : '') + '" data-a="copy" data-v="' + esc(k) + '" aria-label="文面をコピー">' + ic('copy') + (sm ? '' : 'コピー') + '</button>');
function dataToBlob(u) { const i = u.indexOf(','), bin = atob(u.slice(i + 1)), b = new Uint8Array(bin.length); for (let j = 0; j < bin.length; j++) b[j] = bin.charCodeAt(j); return new Blob([b], { type: 'image/jpeg' }); }
async function nshare(k) {
  const data = { text: textFor(k) };
  if (k.startsWith('meal|')) {
    const m = find(k.split('|')[1]);
    if (m && m.photo) { try { const f = new File([dataToBlob(m.photo)], 'gohan.jpg', { type: 'image/jpeg' }); if (navigator.canShare && navigator.canShare({ files: [f] })) data.files = [f]; } catch { } }
  }
  try { await navigator.share(data); } catch (e) { if (e && e.name === 'AbortError') return; copy(k); }
}
function copyText(t) { try { navigator.clipboard.writeText(t).then(() => toast('コピーしました'), () => toast('コピーできませんでした')); } catch { toast('コピーできませんでした'); } }
const copy = k => { const t = textFor(k); if (t) copyText(t); };

/* ---- 画面の部品 ---- */
let tT = 0;
function toast(msg, html) { const t = $('#toast'); t.innerHTML = '<span>' + esc(msg) + '</span>' + (html || ''); t.hidden = false; clearTimeout(tT); tT = setTimeout(() => { t.hidden = true; }, html ? 7000 : 2800); }
function show(id) { $(id).hidden = false; document.body.classList.add('lock'); }
function closeSheet(n) {
  const el = $('#s-' + n);
  if (el) el.hidden = true;
  if (n === 'det') S.det = null;
  if (n === 'form') F = null;
  if (![...$$('.sheet')].some(s => !s.hidden)) document.body.classList.remove('lock');
}
function confirmDlg(msg, yes, label) { $('#dlgmsg').textContent = msg; $('#dlgyes').textContent = label || 'OK'; S.dlgYes = yes; $('#dlg').hidden = false; $('#dlg [data-a=dlgno]').focus(); }
const chips = (sel, a) => [['all', 'すべて']].concat(M.map(m => [m.id, m.n])).map(x => '<button class="chip" data-a="' + a + '" data-v="' + x[0] + '" aria-pressed="' + (sel === x[0]) + '">' + x[1] + '</button>').join('');
const pfcSpans = (m, s) => '<span class="P"><small>P たんぱく質</small><b class="num">' + r1(m.p * s) + '</b></span><span class="F"><small>F 脂質</small><b class="num">' + r1(m.f * s) + '</b></span><span class="C"><small>C 炭水化物</small><b class="num">' + r1(m.c * s) + '</b></span>';
const likeBtn = (m, names) => { const lk = likers(m), mine = S.me && m.likes[S.me] && m.likes[S.me].v; return '<button class="act like' + (mine ? ' on' : '') + '" data-a="like" data-v="' + esc(m.id) + '" aria-pressed="' + (!!mine) + '">' + ic('heart') + 'いいね' + (lk.length ? ' ' + (names ? lk.map(k => MN[k]).join('・') : lk.length) : '') + '</button>'; };

/* ---- 表示 ---- */
function hdr() { $('#mebtn').innerHTML = S.me ? av(S.me) + esc(MN[S.me]) : 'あなたは？'; netPill(); }
function netPill() {
  const el = $('#net'), up = !!S.net.up;
  el.classList.toggle('up', up);
  el.textContent = !S.key ? '未参加' : up ? (NET === 'local' ? 'テスト通信' : '同期中') : 'オフライン';
  if ($('#s-set') && !$('#s-set').hidden) rSetNet();
}
function go(v) {
  S.view = v;
  for (const s of $$('.view')) s.hidden = s.id !== 'v-' + v;
  for (const b of $$('.nav [data-a=view]')) { if (b.dataset.v === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  render(); window.scrollTo(0, 0);
}
let rq = 0;
function later() { if (rq) return; rq = requestAnimationFrame(() => { rq = 0; rebuild(); render(); }); }
function render() { hdr(); if (S.view === 'home') rHome(); else if (S.view === 'log') rLog(); else if (S.view === 'album') rAlbum(); else rTeam(); if (S.det) rDetail(); }

function post(m) {
  const es = eatersOf(m), src = m.photo;
  return '<article class="post"><header><span class="avs">' + (es.length ? es.map(e => av(e.id)).join('') : av(m.by)) + '</span><div><b>' + esc(es.map(e => e.n).join('・') || '—') + '</b><small>' + esc(m.slot) + ' · ' + md(m.date) + ' · ' + esc(m.time) + '</small></div><span class="tag">' + SRC[m.src] + '</span></header>' +
    (src ? '<button class="ph" data-a="open" data-v="' + esc(m.id) + '" aria-label="' + esc(m.name) + 'の詳細"><img src="' + esc(src) + '" alt="' + esc(m.name) + '" loading="lazy"></button>' : '') +
    '<button class="pb" data-a="open" data-v="' + esc(m.id) + '"><h3>' + esc(m.name) + '</h3><div class="nut"><span><span class="num k">' + fmt(m.kcal) + '</span> kcal<small>' + (m.src === 'manual' ? '全量' : '目安・全量') + '</small></span>' + pfcSpans(m, 1) + '</div>' +
    '<ul class="who">' + es.map(e => '<li>' + av(e.id) + esc(e.n) + (e.s === 1 ? '' : ' <em>' + shL(e.s) + '</em>') + ' <b class="num">' + fmt(m.kcal * e.s) + '</b> kcal</li>').join('') + '</ul></button>' +
    '<footer>' + likeBtn(m) + shareBtns('meal|' + m.id, '', true) + '</footer></article>';
}
function rHome() {
  const t = today();
  $('#todaylbl').textContent = md(t);
  $('#today').innerHTML = M.map(x => { const d = dayOf(x.id, t), g = tgt(x.id); return '<button class="tc" data-a="tolog" data-v="' + x.id + '"><span class="nm">' + av(x.id) + x.n + '</span><span class="num k">' + fmt(d.k) + '</span><small>/ ' + fmt(g) + ' kcal</small><i class="bar"><i style="width:' + Math.min(100, d.k / g * 100).toFixed(1) + '%;background:var(--m-' + x.id + ')"></i></i></button>'; }).join('');
  $('#feedf').innerHTML = chips(S.feedF, 'feed');
  const list = S.meals.filter(m => S.feedF === 'all' || m.eaters[S.feedF] > 0);
  $('#feed').innerHTML = list.slice(0, S.feedN).map(post).join('');
  $('#feedEmpty').hidden = list.length > 0 || !S.key;
  $('#feedMore').hidden = list.length <= S.feedN;
}
function rLog() {
  const id = S.logM, d = dayOf(id, S.logD), g = tgt(id), R = 54, C = 2 * Math.PI * R, pc = Math.min(1, d.k / g), pp = ePct(d.p, d.f, d.c), diff = g - d.k;
  $('#logm').innerHTML = M.map(x => '<button data-a="logm" data-v="' + x.id + '" style="--mc:var(--m-' + x.id + ')" aria-pressed="' + (x.id === id) + '">' + x.n + '</button>').join('');
  $('#logdate').textContent = md(S.logD) + (S.logD === today() ? ' 今日' : '');
  $('#logsum').innerHTML = '<div class="sum"><div class="rw"><svg viewBox="0 0 132 132" class="ring" aria-hidden="true"><circle cx="66" cy="66" r="' + R + '" class="rb"/><circle cx="66" cy="66" r="' + R + '" class="rf" style="stroke:var(--m-' + id + ')" stroke-dasharray="' + (C * pc).toFixed(1) + ' ' + C.toFixed(1) + '" transform="rotate(-90 66 66)"/></svg><div class="rc"><span class="num">' + fmt(d.k) + '</span><small>kcal</small></div></div>' +
    '<div class="sumr"><p>食事 <b>' + d.rows.length + '</b> 件</p><p>1日の摂取目安 <b class="num">' + fmt(g) + '</b> kcal</p><p>' + (diff >= 0 ? '目安まで <b class="num">' + fmt(diff) + '</b> kcal' : '目安を <b class="num">' + fmt(-diff) + '</b> kcal 超えています') + '</p></div></div>' +
    '<div class="pfc3"><div class="P">P たんぱく質<span class="num">' + r1(d.p) + ' g</span>' + pp[0] + '%</div><div class="F">F 脂質<span class="num">' + r1(d.f) + ' g</span>' + pp[1] + '%</div><div class="C">C 炭水化物<span class="num">' + r1(d.c) + ' g</span>' + pp[2] + '%</div></div>';
  $('#logshare').innerHTML = d.rows.length ? shareBtns('day|' + id + '|' + S.logD, MN[id] + 'のこの日をLINEで送る') : '';
  $('#logmeals').innerHTML = (d.rows.length ? d.rows.map(r => { const m = r.m; return '<button class="ml" data-a="open" data-v="' + esc(m.id) + '">' + (m.photo ? '<img class="th" src="' + esc(m.photo) + '" alt="" loading="lazy">' : '<span class="th">' + esc(m.slot) + '</span>') + '<span><b>' + esc(m.name) + '</b><small>' + esc(m.time) + ' ' + esc(m.slot) + (r.s === 1 ? '' : ' · ' + shL(r.s) + 'を食べた') + '</small></span><span class="k num">' + fmt(m.kcal * r.s) + '<small>kcal</small></span></button>'; }).join('') : '<p class="none">この日の記録はまだありません</p>') +
    (d.rows.length ? '<div class="shr"><button class="act" data-a="align">' + MN[id] + 'と同じものを食べた人に付ける</button><button class="act" data-a="fix" data-v="' + S.logD + '">この日をまとめて直す</button></div>' : '');
  const days = [];
  for (let i = 6; i >= 0; i--) days.push(addD(S.logD, -i));
  const ks = days.map(x => dayOf(id, x).k), mx = Math.max(g * 1.15, ...ks);
  $('#logweek').innerHTML = days.map((x, i) => '<button class="wr" data-a="logday" data-v="' + x + '"' + (x === S.logD ? ' aria-current="date"' : '') + '><span>' + md(x) + '</span><i class="bar"><i style="width:' + (ks[i] / mx * 100).toFixed(1) + '%;background:var(--m-' + id + ')"></i><i class="tg" style="left:' + (g / mx * 100).toFixed(1) + '%"></i></i><span class="num">' + fmt(ks[i]) + '</span></button>').join('') + '<p class="wnote">縦線は1日の摂取目安（' + fmt(g) + ' kcal）。記録した日の平均 ' + fmt(avg(ks)) + ' kcal</p>';
}
function rAlbum() {
  $('#albf').innerHTML = chips(S.albF, 'alb');
  const q = S.albQ.trim().toLowerCase();
  const list = S.meals.filter(m => (S.albF === 'all' || m.eaters[S.albF] > 0) && (!q || m.name.toLowerCase().includes(q) || m.note.toLowerCase().includes(q)));
  $('#acount').textContent = list.length + '件';
  $('#alb').innerHTML = list.map(m => { const k = S.albF === 'all' ? m.kcal : m.kcal * m.eaters[S.albF]; return '<button class="tile" data-a="open" data-v="' + esc(m.id) + '" aria-label="' + esc(m.name) + '">' + (m.photo ? '<img src="' + esc(m.photo) + '" alt="" loading="lazy">' : '<span class="nm">' + esc(m.name) + '</span>') + '<b class="num">' + fmt(k) + ' kcal</b></button>'; }).join('');
  $('#albEmpty').hidden = list.length > 0;
}
function rTeam() {
  const D = S.teamD;
  $('#teamdate').textContent = md(D) + (D === today() ? ' 今日' : '');
  $('#teamrows').innerHTML = M.map(x => { const d = dayOf(x.id, D), g = tgt(x.id); return '<button class="tm" data-a="tologd" data-v="' + x.id + '"><span class="t1">' + av(x.id) + '<span><b>' + x.n + '</b><br><small>目安 ' + fmt(g) + ' kcal</small></span><span class="num">' + fmt(d.k) + '</span><small>kcal</small></span><i class="bar"><i style="width:' + Math.min(100, d.k / g * 100).toFixed(1) + '%;background:var(--m-' + x.id + ')"></i></i><span class="pf"><span class="P">P ' + r1(d.p) + 'g</span><span class="F">F ' + r1(d.f) + 'g</span><span class="C">C ' + r1(d.c) + 'g</span></span><span class="ds">' + (d.rows.length ? esc(d.rows.map(r => r.m.name + (r.s === 1 ? '' : ' ' + shL(r.s))).join('、')) : '記録なし') + '</span></button>'; }).join('');
  $('#teamshare').innerHTML = shareBtns('team|' + D, 'この日のみんなをLINEで送る') + (S.meals.some(m => m.date === D) ? '<button class="act" data-a="fix" data-v="' + D + '">この日の割合をまとめて直す</button>' : '');
  const days = [];
  for (let i = 6; i >= 0; i--) days.push(addD(D, -i));
  const tot = {};
  for (const x of M) tot[x.id] = [];
  let h = '<thead><tr><th>日付</th>' + M.map(x => '<th style="--mc:var(--m-' + x.id + ')"><i></i>' + x.n + '</th>').join('') + '</tr></thead><tbody>';
  for (const day of days) h += '<tr><td>' + md(day) + '</td>' + M.map(x => { const k = dayOf(x.id, day).k; tot[x.id].push(k); return '<td class="num">' + (k ? fmt(k) : '—') + '</td>'; }).join('') + '</tr>';
  h += '<tr><td>記録日の平均</td>' + M.map(x => '<td class="num">' + fmt(avg(tot[x.id])) + '</td>').join('') + '</tr></tbody>';
  $('#teamwk').innerHTML = h;
}
function rDetail() {
  const m = find(S.det);
  if (!m) { closeSheet('det'); return; }
  const es = eatersOf(m);
  $('#det').innerHTML = (m.photo ? '<img class="dimg" src="' + esc(m.photo) + '" alt="' + esc(m.name) + '">' : '') +
    '<p class="meta">' + esc(m.slot) + ' · ' + md(m.date) + ' ' + esc(m.time) + (m.by ? ' · 記録：' + esc(MN[m.by]) : '') + '</p><h2 class="dname">' + esc(m.name) + '</h2>' +
    '<div class="nut"><span><span class="num k">' + fmt(m.kcal) + '</span> kcal<small>' + (m.src === 'manual' ? '全量' : '目安・全量') + '</small></span>' + pfcSpans(m, 1) + '</div>' +
    '<h3 class="dsec">だれがどれだけ</h3><ul class="eatl">' + es.map(e => '<li style="--mc:var(--m-' + e.id + ')">' + av(e.id) + '<span><b>' + esc(e.n) + '</b><em>' + (e.s === 1 ? '全部' : shL(e.s)) + '</em></span><span class="num">' + fmt(m.kcal * e.s) + ' kcal</span><small>P' + r1(m.p * e.s) + 'g · F' + r1(m.f * e.s) + 'g · C' + r1(m.c * e.s) + 'g</small></li>').join('') + '</ul>' +
    (m.items.length ? '<h3 class="dsec">食べた物（全量）</h3><ul class="items">' + m.items.map(i => '<li><span>' + esc(i.n) + ' <small>' + esc(i.q) + '</small></span><span class="num">' + fmt(i.k) + ' kcal</span></li>').join('') + '</ul>' : '') +
    (m.src !== 'manual' ? '<p class="note">値は料理の目安・成分表からの計算です。量や作り方で変わります。</p>' : '') +
    (m.note ? '<p class="note">' + esc(m.note) + '</p>' : '') +
    '<div class="dact">' + likeBtn(m, true) + shareBtns('meal|' + m.id) + '</div>' +
    '<div class="dact"><button class="act" data-a="edit" data-v="' + esc(m.id) + '">' + ic('edit') + '編集</button><button class="act danger" data-a="del" data-v="' + esc(m.id) + '">' + ic('trash') + '削除</button></div>';
}

/* ---- 使う人・設定・招待 ---- */
const meButtons = a => M.map(x => '<button data-a="' + a + '" data-v="' + x.id + '" style="--mc:var(--m-' + x.id + ')" aria-pressed="' + (S.me === x.id) + '">' + av(x.id) + x.n + '</button>').join('');
function openMe(after) { S.after = after || null; $('#mepick').innerHTML = meButtons('setme'); show('#s-me'); }
function setMe(id) {
  if (!MN[id]) return;
  S.me = id; S.logM = id; db.local.set('gohan.me', id);
  closeSheet('me'); $('#set-me').innerHTML = meButtons('setme2'); render();
  const f = S.after; S.after = null; if (f) f();
}
function rSetAI() {
  const el = $('#set-ai');
  if (S.aiPrep) { el.innerHTML = '<p id="sai-t">準備しています…</p><div class="prog"><i id="sai-p"></i></div>'; return; }
  if (ai.isReady()) {
    ai.memoryCount().then(n => { const x = $('#sai-n'); if (x) x.textContent = n; }).catch(() => {});
    el.innerHTML = '<p>準備済み。写真を選ぶと料理の候補が出ます（このスマホの中だけで判定）。覚えた写真：<b id="sai-n">—</b>件</p><div class="prow"><button class="act" data-a="aiforget">覚えた写真を忘れる</button><button class="act danger" data-a="airm">AIのデータを消す</button></div>';
  } else {
    el.innerHTML = '<p>' + esc(ai.SIZE_NOTE) + '。準備すると、写真から料理の候補が出ます。写真はどこにも送りません。</p><button class="btn" data-a="aiprep">AIを準備する</button>';
  }
}
const clKey = () => 'gohan.cl.' + today();
const clCount = () => +db.local.get(clKey(), 0) || 0;
function rSetCl() {
  const el = $('#set-cl'), k = S.cfg.ak;
  if (k) {
    el.innerHTML = '<p><b>オン</b>（' + cl.MODEL_NAME + '・キーの末尾 ' + esc(k.slice(-4)) + '）。写真を選ぶと、Claudeが料理と量をまとめて推定します。3人のスマホで使えます。</p><p class="sub">このスマホの今日の利用：' + clCount() + ' / ' + cl.DAILY_MAX + '回</p><button class="act danger" data-a="cloff">オフにする（キーを消す）</button>';
    return;
  }
  el.innerHTML = '<p>Claude Console で作ったAPIキーを貼ると、写真から料理と量をまとめて推定します（1枚あたり約1円）。1人が入れれば3人のスマホで使えます。</p><input id="cl-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="sk-ant-..." aria-label="APIキー"><div class="prow"><button class="btn" data-a="clsave">確かめて保存する</button></div><p class="warn">キーは暗号化して、グループの3人と共有します。招待リンクを知っている人は使えてしまうので、Console で上限金額を設定して、使い終わったらキーを削除してください。</p>';
}
async function clSave(btn) {
  const k = ($('#cl-key').value || '').trim();
  if (!cl.keyOk(k)) { toast('sk-ant- で始まるキーを貼ってね'); return; }
  btn.disabled = true; btn.textContent = '確かめています…';
  try { await cl.check(k); await S.group.saveConfig({ targets: S.cfg.targets, ak: k }); rSetCl(); toast('Claudeにつながりました。3人のスマホでオンになります'); }
  catch (e) { toast((e && e.message) || 'つながりませんでした'); btn.disabled = false; btn.textContent = '確かめて保存する'; }
}
function rSetNet() {
  const n = S.net;
  $('#set-net').innerHTML = '<p>' + (n.up ? 'つながっている中継サーバー：<b>' + esc((n.names || []).join('・')) + '</b>（読んでいるのは ' + esc(n.primary || '') + '）' : 'いまはつながっていません。記録はこのスマホに保存され、つながった時に届けます。') + '</p>' +
    '<p class="sub">中継は無料の公開MQTTサーバー。中身はこのスマホで暗号化してから送るので、サーバーからは読めません。</p><button class="act" data-a="syncnow">今すぐ同期する</button>';
}
function openSettings() {
  $('#set-me').innerHTML = meButtons('setme2');
  $('#set-t').innerHTML = M.map(x => '<label class="tset" style="--mc:var(--m-' + x.id + ')">' + av(x.id) + '<b>' + x.n + '</b><input id="t-' + x.id + '" inputmode="numeric" value="' + tgt(x.id) + '" aria-label="' + x.n + 'の目安kcal"><span>kcal</span></label>').join('');
  rSetCl(); rSetAI(); rSetUndo(); rSetNet(); show('#s-set');
}
async function saveSet(btn) {
  const t = {};
  for (const x of M) { const v = num($('#t-' + x.id).value); t[x.id] = v >= 500 && v <= 6000 ? v : tgt(x.id); }
  btn.disabled = true;
  try { await S.group.saveConfig({ targets: t, ak: S.cfg.ak }); toast('目安を保存しました'); } catch { toast('保存できませんでした'); } finally { btn.disabled = false; }
}
function inviteText() { return 'ごはん帖のグループに招待します。このリンクを開くと、3人の記録が見られます（このトークの外には貼らないでね）\n' + inviteUrl(S.key); }
function openInvite() {
  $('#inv-url').value = inviteUrl(S.key);
  $('#inv-btns').innerHTML = '<a class="act lineb" href="' + esc(lineHref(inviteText())) + '" target="_blank" rel="noopener">' + ic('line') + 'LINEで招待</a>' + (canShare ? '<button class="act" data-a="invshare">' + ic('share') + '共有</button>' : '') + '<button class="act" data-a="invcopy">' + ic('copy') + 'コピー</button>';
  show('#s-inv');
}
function openStart() { $('#st-x').hidden = !S.key; $('#st-link').value = ''; show('#s-start'); }

/* ---- グループに入る ---- */
async function joinGroup(key) {
  if (S.group) { S.group.stop(); S.group = null; }
  S.key = key; db.local.set('gohan.key', key);
  S.mark = await markOf(key);
  await db.useGroup(S.mark);
  S.all = new Map((await db.allMeals()).map(r => [r.id, r]));
  rebuild();
  const cfg = await db.kvGet('cfg');
  S.cfg = { targets: Object.assign({}, DEF_TARGET, cfg ? cfg.targets : {}), ak: cfg && cfg.ak || '' };
  S.net = { up: false, names: [] };
  S.group = Group({
    key, dev: S.dev,
    store: { all: db.allMeals, get: db.getMeal, put: db.putMeal, kvGet: db.kvGet, kvSet: db.kvSet },
    onRecord: r => { S.all.set(r.id, r); later(); },
    onConfig: c => { S.cfg = { targets: Object.assign({}, DEF_TARGET, c.targets), ak: c.ak || '' }; later(); if (!$('#s-set').hidden) rSetCl(); },
    onStatus: st => { S.net = st; netPill(); }
  });
  render();
  if (!db.persistent()) toast('このブラウザでは保存できません（プライベートブラウズ？）。閉じると記録が消えます');
  try { await S.group.start(); } catch { toast('通信を始められませんでした。電波を確認してください'); }
}
async function leaveGroup() {
  if (S.group) { S.group.stop(); S.group = null; }
  await db.dropGroup(S.mark);
  db.local.del('gohan.key');
  S.key = null; S.mark = ''; S.all = new Map(); rebuild(); S.net = { up: false, names: [] };
  closeSheet('set'); render(); openStart();
}

/* ---- 記録する（フォーム） ---- */
const QX = [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];
const slotFor = d => { const h = d.getHours() + d.getMinutes() / 60; return h < 10.5 ? '朝食' : h < 15 ? '昼食' : h < 17 ? '間食' : h < 22 ? '夕食' : '間食'; };
function blank() { const n = new Date(), e = {}; e[S.me || 'saito'] = 1; return { id: null, items: [], name: '', slot: slotFor(n), date: ymd(n), time: hm(n), eaters: e, photo: '', blob: null, emb: null, ai: null, res: [], src: 'manual', note: '', by: S.me, likes: {}, at: 0 }; }
const calc = it => { const r = it.b.m === 'g' ? it.x / 100 : it.x; return { k: it.b.k * r, p: it.b.p * r, f: it.b.f * r, c: it.b.c * r }; };
const qLabel = it => (it.b.m === 'g' ? fmt(it.x) + 'g' : (it.b.u || '1人前') + (it.x === 1 ? '' : ' ×' + r1(it.x)));
const totals = items => items.reduce((t, it) => { const v = calc(it); t.k += v.k; t.p += v.p; t.f += v.f; t.c += v.c; return t; }, { k: 0, p: 0, f: 0, c: 0 });
const autoName = items => (items.length ? items[0].n + (items.length > 1 ? ' ほか' + (items.length - 1) + '品' : '') : '');
/* 食品データ・AIの候補・前に記録した物 → 食べた物 */
function itemOf(x, src) {
  if (x.kind === 'mext') { const us = (x.units || []).slice(0, 5); return { n: x.n, src, x: us.length ? us[0][1] : 100, b: { k: x.k, p: x.p || 0, f: x.f || 0, c: x.c || 0, m: 'g', x: 100, u: 'g', us } }; }
  return { n: (x.chain ? x.chain + ' ' : '') + x.n, src, x: 1, b: { k: x.k, p: x.p || 0, f: x.f || 0, c: x.c || 0, m: 'x', x: 1, u: x.u || '1人前', us: [] } };
}
function itemFromSaved(i) {
  if (i.b) return { n: i.n, src: 'db', x: i.b.x || 1, b: Object.assign({}, i.b) };
  return { n: i.n, src: 'manual', man: true, x: 1, b: { k: i.k, p: i.p, f: i.f, c: i.c, m: 'x', x: 1, u: '', us: [] } };
}
function openForm(m) {
  if (!S.key) { openStart(); return; }
  if (!S.me) { openMe(() => openForm(m)); return; }
  F = m ? Object.assign(blank(), { id: m.id, items: m.items.map(itemFromSaved), name: m.name, slot: m.slot, date: m.date, time: m.time, eaters: Object.assign({}, m.eaters), photo: m.photo, src: m.src, note: m.note, by: m.by || S.me, likes: Object.assign({}, m.likes), at: m.at }) : blank();
  if (m && m.name === autoName(F.items)) F.name = '';
  $('#f-title').textContent = m ? '記録を編集' : '記録する';
  $('#f-name').value = F.name; $('#f-note').value = F.note; $('#f-date').value = F.date; $('#f-time').value = F.time; $('#f-q').value = '';
  showPrev(); rAI(); rRes(); rItems(); rEat(); rSlot();
  if (S.det) closeSheet('det');
  show('#s-form'); $('#s-form').scrollTop = 0;
}
function showPrev() { const has = !!F.photo; $('#prev').hidden = !has; if (has) $('#prev').src = F.photo; else $('#prev').removeAttribute('src'); $('#pke').hidden = has; $('#prow').hidden = !has; $('#pick').style.borderStyle = has ? 'solid' : 'dashed'; }
function rAI() {
  const el = $('#f-ai'), a = F.ai;
  if (!a || (!F.blob && !String(a.st).startsWith('c'))) { el.innerHTML = ''; return; }
  if (a.st === 'cbusy') { el.innerHTML = '<div class="aibox"><div class="row"><span class="spin" aria-hidden="true"></span>' + esc(a.text ? 'Claudeが「' + a.text + '」を推定しています…' : 'Claude（' + cl.MODEL_NAME + '）が写真を見ています…（10〜20秒）') + '</div></div>'; return; }
  if (a.st === 'cok') {
    el.innerHTML = '<div class="aibox"><p>' + ic('spark') + ' Claudeの推定を「食べた物」に入れました' + (a.conf ? '（確からしさ：' + esc(a.conf) + '）' : '') + '。' + esc(a.note) + '</p>' +
      (a.serv >= 1.5 ? '<p>写真は約' + esc(r1(a.serv)) + '人前の見立て。分けて食べたなら、下で割合を選んでね。</p>' : '') +
      '<p class="sub">量がちがう時は −／＋ で調整。メモに「大盛り」「半分残した」などを書いて「もう一度推定」もできます。</p><div class="prow"><button class="act" data-a="clretry">もう一度推定</button>' + (F.blob && ai.isReady() ? '<button class="act" data-a="aiinstead">スマホのAIの候補を見る</button>' : '') + '</div></div>';
    return;
  }
  if (a.st === 'cerr') { el.innerHTML = '<div class="aibox err"><p>' + esc(a.msg) + '</p><button class="act" data-a="clretry">もう一度</button></div>'; return; }
  if (a.st === 'need') { el.innerHTML = '<div class="aibox"><p>写真から料理の候補を出すには、AIの準備が必要です（' + esc(ai.SIZE_NOTE) + '）。準備しなくても、下で料理を探して記録できます。</p><p class="sub">設定で「Claudeで推定」をオンにすると、もっと正確になります。</p><button class="btn" data-a="aiprep">AIを準備する</button></div>'; return; }
  if (a.st === 'prep') { el.innerHTML = '<div class="aibox"><p id="ai-t">AIを準備しています…</p><div class="prog"><i id="ai-p"></i></div></div>'; return; }
  if (a.st === 'busy') { el.innerHTML = '<div class="aibox"><div class="row"><span class="spin" aria-hidden="true"></span>料理を見ています…</div></div>'; return; }
  if (a.st === 'err') { el.innerHTML = '<div class="aibox err"><p>' + esc(a.msg) + '</p><button class="act" data-a="airetry">もう一度</button></div>'; return; }
  const chip = (x, key, sub, cls) => '<button class="cand' + (cls || '') + '" data-a="cand" data-v="' + key + '">' + esc(x.n) + '<small>' + esc(sub) + '</small></button>';
  const mem = (a.mem || []).map((m, i) => chip(m.item, 'm' + i, '前に記録 · ' + fmt(m.item.k) + ' kcal', ' mem')).join('');
  const cs = a.cands.slice(0, a.more ? 16 : 8).map((c, i) => chip(c.dish, 'c' + i, fmt(c.dish.k) + ' kcal / ' + (c.dish.u || '1人前'))).join('');
  el.innerHTML = '<div class="aibox"><p>' + ic('spark') + ' 写真の料理の候補（タップで追加）。近い物がなければ下で探してね。</p><div class="cands">' + mem + cs + (a.more ? '' : '<button class="cand" data-a="aimore">ほかの候補</button>') + '</div></div>';
}
function aiProgress(p) {
  const t = $('#ai-t') || $('#sai-t'), bar = $('#ai-p') || $('#sai-p');
  if (!t) return;
  if (p.phase === 'dl') { const pc = p.total ? p.loaded / p.total * 100 : 0; t.textContent = 'AIのデータをダウンロード中… ' + (p.total ? Math.round(p.loaded / 1048576) + ' / ' + Math.round(p.total / 1048576) + 'MB' : ''); if (bar) bar.style.width = pc.toFixed(1) + '%'; }
  else if (p.phase === 'text') { t.textContent = '料理の候補を準備中… ' + p.done + ' / ' + p.total; if (bar) bar.style.width = (p.done / p.total * 100).toFixed(1) + '%'; }
  else if (p.phase === 'vision') { t.textContent = '写真用のAIを読み込み中…'; if (bar) bar.style.width = '100%'; }
}
function prepAI() {
  if (!S.aiPrep) {
    S.aiPrep = ai.prepare(aiProgress).finally(() => { S.aiPrep = null; if (!$('#s-set').hidden) rSetAI(); });
    try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch { }
  }
  return S.aiPrep;
}
async function runAI() {
  if (!F || !F.blob) return;
  const blob = F.blob;
  if (!ai.isReady()) { F.ai = { st: 'need' }; rAI(); return; }
  F.ai = { st: 'busy' }; rAI();
  try { const r = await ai.classify(blob); if (!F || F.blob !== blob) return; F.emb = r.emb; F.ai = { st: 'ok', cands: r.cands, mem: r.mem, more: false }; }
  catch (e) { if (!F) return; F.ai = { st: 'err', msg: '候補を出せませんでした：' + ((e && e.message) || '') }; }
  rAI();
}
async function runClaude(text) {
  if (!F || !S.cfg.ak) return;
  const img = text ? null : F.big;
  if (!img && !text) return;
  if (clCount() >= cl.DAILY_MAX) { F.ai = { st: 'cerr', msg: 'このスマホの今日の上限（' + cl.DAILY_MAX + '回）に達しました。検索か自分で入力して記録してね', text }; rAI(); return; }
  if (S.cac) S.cac.abort();
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 60000);
  S.cac = ac;
  F.ai = { st: 'cbusy', text }; rAI();
  try {
    const r = await cl.estimate({ key: S.cfg.ak, blob: img, hint: text || '', note: $('#f-note').value.trim(), signal: ac.signal });
    db.local.set(clKey(), clCount() + 1);
    if (!F || S.cac !== ac) return;
    const tag = text ? 't:' + text : 'p';   // 写真の推定は前の写真の推定と入れかえ、名前からの推定は足す
    F.items = F.items.filter(i => i.cl !== tag);
    for (const i of r.items) F.items.push({ n: i.n, src: 'ai', cl: tag, x: 1, b: { k: i.k, p: i.p, f: i.f, c: i.c, m: 'x', x: 1, u: i.q || (text ? '1人前' : '写真の量'), us: [] } });
    if (r.name && r.items.length > 1 && !$('#f-name').value.trim()) $('#f-name').value = r.name;
    if (r.drink) { F.slot = 'ドリンク'; rSlot(); }
    F.ai = { st: 'cok', conf: r.conf, note: r.note, serv: text ? 0 : r.servings, text };
    rItems(); rAI();
  } catch (e) {
    if (!F || S.cac !== ac) return;
    F.ai = { st: 'cerr', msg: e && e.name === 'AbortError' ? '時間がかかりすぎたので止めました。もう一度試してね' : (e && e.message) || '推定できませんでした', text };
    rAI();
  } finally { clearTimeout(timer); }
}
async function photoOf(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { bmp = await createImageBitmap(file); }
  const sc = Math.min(1, 480 / Math.max(bmp.width, bmp.height)), cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(bmp.width * sc)); cv.height = Math.max(1, Math.round(bmp.height * sc));
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  const blob = await new Promise((res, rej) => cv.toBlob(b => (b ? res(b) : rej(new Error('写真を読み込めなかった'))), 'image/jpeg', 0.62));
  const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
  /* Claude に送る分（長い辺1024px） */
  const s2 = Math.min(1, 1024 / Math.max(bmp.width, bmp.height)), c2 = document.createElement('canvas');
  c2.width = Math.max(1, Math.round(bmp.width * s2)); c2.height = Math.max(1, Math.round(bmp.height * s2));
  c2.getContext('2d').drawImage(bmp, 0, 0, c2.width, c2.height);
  if (bmp.close) bmp.close();
  const big = await new Promise((res, rej) => c2.toBlob(b => (b ? res(b) : rej(new Error('写真を読み込めなかった'))), 'image/jpeg', 0.8));
  return { blob, url, big };
}
let qT = 0;
async function rRes() {
  const q = F ? $('#f-q').value.trim() : '';
  const el = $('#f-res');
  if (!q) { el.innerHTML = ''; return; }
  try { await foods.load(); } catch { el.innerHTML = '<p class="sub">食品データを読み込めませんでした。電波を確認してね。</p>'; return; }
  if (!F || $('#f-q').value.trim() !== q) return;
  F.res = foods.search(q, 20);
  const clRow = S.cfg.ak ? '<button class="ri" data-a="cltext"><b>' + ic('spark') + ' Claudeで「' + esc(q) + '」を推定</b><small>写真がない時・見つからない時に</small></button>' : '';
  el.innerHTML = clRow + (F.res.length ? F.res.map((x, i) => {
    const sub = x.kind === 'mext' ? '食品成分表 · 100gあたり' : x.chain ? x.chain + ' · ' + (x.u || '1品') : (x.u || '1人前') + (x.g ? ' · ' + x.g : '');
    return '<button class="ri" data-a="pick" data-v="' + i + '"><b>' + esc(x.n) + '</b><small>' + esc(sub) + '</small><span class="num">' + fmt(x.k) + ' kcal</span></button>';
  }).join('') : '<p class="sub">見つかりませんでした。言い方を変えるか「自分で入力する」で記録してね。</p>');
}
function rItems() {
  $('#f-items').innerHTML = F.items.length ? F.items.map((it, i) => {
    const v = calc(it);
    let q;
    if (it.man) q = '<div class="mg"><label>名前<input data-i="' + i + '" data-k="n" value="' + esc(it.n) + '" placeholder="料理名"></label><label>kcal<input data-i="' + i + '" data-k="k" inputmode="numeric" value="' + (it.b.k || '') + '"></label><label class="P">P g<input data-i="' + i + '" data-k="p" inputmode="decimal" value="' + (it.b.p || '') + '"></label><label class="F">F g<input data-i="' + i + '" data-k="f" inputmode="decimal" value="' + (it.b.f || '') + '"></label><label class="C">C g<input data-i="' + i + '" data-k="c" inputmode="decimal" value="' + (it.b.c || '') + '"></label></div>';
    else if (it.b.m === 'g') q = '<div class="q"><input data-i="' + i + '" data-k="g" inputmode="decimal" value="' + it.x + '" aria-label="グラム"><span>g</span>' + (it.b.us || []).map(u => '<button class="act" data-a="ug" data-v="' + i + '|' + u[1] + '" aria-pressed="' + (it.x === u[1]) + '">' + esc(u[0]) + '</button>').join('') + '</div>';
    else q = '<div class="q"><span class="step"><button data-a="qd" data-v="' + i + '" aria-label="減らす">−</button><span class="num">×' + r1(it.x) + '</span><button data-a="qu" data-v="' + i + '" aria-label="増やす">＋</button></span><small>' + esc(it.b.u || '1人前') + 'あたり ' + fmt(it.b.k) + ' kcal</small></div>';
    return '<div class="it"><div class="h"><b>' + esc(it.man ? (it.n || '自分で入力') : it.n) + '</b><span class="num" data-ik="' + i + '">' + fmt(v.k) + ' kcal</span><button class="iconbtn" data-a="rmit" data-v="' + i + '" aria-label="外す">×</button></div>' + q + '</div>';
  }).join('') : '<p class="none">写真の候補・検索・自分で入力から、食べた物を追加してね</p>';
  $('#f-name').placeholder = autoName(F.items) || '例：お昼のピザ';
  rTot();
}
function rTot() {
  const t = totals(F.items);
  $('#f-tot').innerHTML = '<span><span class="k num">' + fmt(t.k) + '</span> kcal</span><span class="P">P ' + r1(t.p) + 'g</span><span class="F">F ' + r1(t.f) + 'g</span><span class="C">C ' + r1(t.c) + 'g</span>';
  updEk();
}
function rSlot() { $('#f-slot').innerHTML = SLOTS.map(s => '<button type="button" class="chip" data-a="slot" data-v="' + s + '" aria-pressed="' + (F.slot === s) + '">' + s + '</button>').join(''); }
function rEat() {
  const tot = M.reduce((a, x) => a + (F.eaters[x.id] || 0), 0);
  $('#f-eat').innerHTML = M.map(x => { const s = F.eaters[x.id] || 0; return '<div class="er" style="--mc:var(--m-' + x.id + ')">' + av(x.id) + '<b>' + x.n + '</b><span class="num ek" data-ek="' + x.id + '">—</span><div class="opts" role="group" aria-label="' + x.n + 'が食べた量">' + SH.map(o => '<button type="button" class="opt" data-a="share" data-v="' + x.id + '|' + o[0] + '" aria-pressed="' + (Math.abs(o[0] - s) < 0.01) + '">' + o[1] + '</button>').join('') + '</div></div>'; }).join('') +
    '<div class="ef"><span>合計 <b class="num">' + Math.round(tot * 100) + '%</b>' + (tot > 1.01 ? ' <em>100%を超えています</em>' : '') + '</span><button type="button" class="act" data-a="even">選んだ人で均等に</button><button type="button" class="act" data-a="all3">3人で均等に</button></div>';
  updEk();
}
function updEk() { const k = totals(F.items).k; for (const x of M) { const el = document.querySelector('[data-ek=' + x.id + ']'), s = F.eaters[x.id] || 0; if (el) el.textContent = s ? fmt(k * s) + ' kcal' : '—'; } }
function addItem(it) { F.items.push(it); rItems(); toast('「' + it.n + '」を追加しました'); }
async function save() {
  if (!F) return;
  F.name = $('#f-name').value.trim(); F.note = $('#f-note').value.trim();
  F.date = /^\d{4}-\d{2}-\d{2}$/.test($('#f-date').value) ? $('#f-date').value : today();
  F.time = /^\d{2}:\d{2}$/.test($('#f-time').value) ? $('#f-time').value : hm(new Date());
  const items = F.items.filter(it => it.n.trim());
  if (!items.length) { toast('食べた物を1つ以上追加してね'); return; }
  const eaters = {};
  for (const x of M) if (F.eaters[x.id] > 0) eaters[x.id] = +(+F.eaters[x.id]).toFixed(4);
  if (!Object.keys(eaters).length) { toast('誰が食べたかを選んでね'); return; }
  const t = totals(items), now = Date.now();
  const rec = {
    id: F.id || 'm' + now.toString(36) + randomId(4), u: now, w: S.dev, at: F.at || now, by: F.by || S.me,
    name: F.name || autoName(items), kcal: Math.round(t.k), p: rr(t.p), f: rr(t.f), c: rr(t.c),
    items: items.map(it => { const v = calc(it); return { n: it.n.trim(), q: it.man ? '' : qLabel(it), k: Math.round(v.k), p: rr(v.p), f: rr(v.f), c: rr(v.c), b: Object.assign({}, it.b, { x: it.x }) }; }),
    slot: F.slot, date: F.date, time: F.time, eaters, photo: F.photo || '',
    src: items.some(i => i.src === 'ai') ? 'ai' : items.some(i => i.src === 'db') ? 'db' : 'manual', note: F.note, likes: F.likes || {}
  };
  const bs = $$('[data-a=save]');
  for (const b of bs) b.disabled = true;
  try {
    const uk = await snap((F.id ? '「' : '新しく「') + rec.name + (F.id ? '」を編集' : '」を記録'), [rec.id]);
    const r = await S.group.save(rec);
    if (F && F.emb) { const first = items.find(i => i.src === 'ai') || items[0]; const v = calc(first); ai.remember(F.emb, { n: first.n, q: qLabel(first), k: Math.round(v.k), p: rr(v.p), f: rr(v.f), c: rr(v.c), b: Object.assign({}, first.b, { x: first.x }) }).catch(() => {}); }
    const isNew = !F.id;
    closeSheet('form'); rebuild(); render();
    toast((isNew ? '記録しました' : '更新しました') + (r.sent ? '' : '（つながったら届けます）'), '<a class="act lineb" href="' + esc(lineHref(mealText(r.rec))) + '" target="_blank" rel="noopener">' + ic('line') + 'LINEで送る</a>' + undoBtn(uk));
  } catch (e) { toast('保存できませんでした：' + ((e && e.message) || '')); }
  finally { for (const b of bs) b.disabled = false; }
}

/* ---- ほかの人にも付ける（同じ物を食べた時にまとめて揃える） ---- */
function alDefault() {
  const A = S.al, others = dayOf(A.to, A.date).rows;
  A.sel = new Set(dayOf(A.from, A.date).rows.filter(r => !(r.m.eaters[A.to] > 0) && !others.some(o => o.m.slot === r.m.slot)).map(r => r.m.id));
}
function openAlign() {
  const from = S.logM, to = S.me && S.me !== from ? S.me : M.find(x => x.id !== from).id;
  S.al = { from, date: S.logD, to, sel: new Set() };
  alDefault(); rAlign(); show('#s-align'); $('#s-align').scrollTop = 0;
}
function rAlign() {
  const A = S.al, d = dayOf(A.from, A.date), others = dayOf(A.to, A.date).rows;
  $('#al-sub').textContent = MN[A.from] + 'の' + md(A.date) + 'の記録を、同じ物を食べた人の分にも付けます。';
  $('#al-to').innerHTML = M.filter(x => x.id !== A.from).map(x => '<button class="chip" data-a="alto" data-v="' + x.id + '" aria-pressed="' + (A.to === x.id) + '">' + x.n + '</button>').join('');
  $('#al-list').innerHTML = d.rows.map(r => {
    const m = r.m, has = (m.eaters[A.to] || 0) > 0, clash = has ? null : others.find(o => o.m.slot === m.slot);
    return '<label class="alr' + (has ? ' dis' : '') + '"><input type="checkbox" data-al="' + esc(m.id) + '"' + (A.sel.has(m.id) && !has ? ' checked' : '') + (has ? ' disabled' : '') + '><span><b>' + esc(m.name) + '</b><small>' + esc(m.time) + ' ' + esc(m.slot) + ' · ' + esc(MN[A.from]) + ' ' + (r.s === 1 ? '全部' : shL(r.s)) + ' · ' + fmt(m.kcal * r.s) + ' kcal' +
      (has ? ' · ' + esc(MN[A.to]) + 'は付いています' : '') + (clash ? ' · ' + esc(MN[A.to]) + 'の' + esc(m.slot) + 'に「' + esc(clash.m.name) + '」があります' : '') + '</small></span></label>';
  }).join('') || '<p class="none">この日の記録はありません</p>';
  const n = [...A.sel].filter(id => d.rows.some(r => r.m.id === id && !(r.m.eaters[A.to] > 0))).length;
  const b = $('#al-do');
  b.textContent = n ? n + '件を' + MN[A.to] + 'にも付ける' : '記録を選んでね';
  b.disabled = !n;
}
async function doAlign(btn) {
  const A = S.al, ids = [...A.sel];
  btn.disabled = true; btn.textContent = '揃えています…';
  const uk = await snap(MN[A.from] + 'の' + md(A.date) + 'を' + MN[A.to] + 'にも付ける', ids);
  let n = 0;
  for (const id of ids) {
    const m = find(id);
    if (!m || !(m.eaters[A.from] > 0) || m.eaters[A.to] > 0) continue;
    const eaters = Object.assign({}, m.eaters);
    eaters[A.to] = m.eaters[A.from];
    try { await S.group.save(Object.assign({}, m, { eaters, u: Date.now(), w: S.dev })); n++; } catch { }
  }
  closeSheet('align'); rebuild(); render();
  toast(n + '件を' + MN[A.to] + 'にも付けました', undoBtn(uk));
}

/* ---- 元に戻す：このスマホでした変更の前の状態を、最近15回分だけスマホに残す ---- */
const UNDO_MAX = 15;
const undoBtn = k => (k ? '<button class="act" data-a="undo" data-v="' + esc(k) + '">元に戻す</button>' : '');
async function snap(label, ids) {
  try {
    const prev = ids.map(id => { const r = S.all.get(id); return r ? JSON.parse(JSON.stringify(r)) : { id, none: 1 }; });
    const list = (await db.kvGet('undo')) || [];
    const k = Date.now().toString(36) + randomId(3);
    list.unshift({ k, at: Date.now(), label: String(label).slice(0, 60), prev });
    await db.kvSet('undo', list.slice(0, UNDO_MAX));
    return k;
  } catch { return ''; }
}
async function undo(k) {
  const list = (await db.kvGet('undo')) || [], b = list.find(x => x.k === k);
  if (!b) { toast('戻せる履歴がありません'); return; }
  const uk = await snap('「' + b.label + '」を取り消し', b.prev.map(p => p.id));
  let n = 0;
  for (const p of b.prev) {
    const cur = S.all.get(p.id), now = Date.now();
    try {
      if (p.none) { if (cur && !cur.del) { await S.group.save({ id: p.id, u: now, w: S.dev, del: 1, likes: cur.likes }); n++; } }
      else { await S.group.save(Object.assign({}, p, { u: now, w: S.dev, likes: cur ? cur.likes : p.likes })); n++; }
    } catch { }
  }
  await db.kvSet('undo', ((await db.kvGet('undo')) || []).filter(x => x.k !== k));
  rebuild(); render();
  if (!$('#s-set').hidden) rSetUndo();
  toast('元に戻しました（' + n + '件）', undoBtn(uk));
}
async function rSetUndo() {
  const list = (await db.kvGet('undo')) || [], el = $('#set-undo');
  el.innerHTML = list.length ? '<p class="sub">このスマホでした変更を、最近' + UNDO_MAX + '回分まで元に戻せます（ほかの人のスマホでした変更は出ません）。</p>' +
    list.map(b => { const d = new Date(b.at); return '<div class="ul"><span>' + esc(b.label) + '<small>' + md(ymd(d)) + ' ' + hm(d) + ' · ' + b.prev.length + '件</small></span><button class="act" data-a="undo2" data-v="' + esc(b.k) + '">元に戻す</button></div>'; }).join('')
    : '<p>まだありません。記録の編集・削除・まとめて直す・ほかの人に付ける、をすると、ここから元に戻せます。</p>';
}

/* ---- まとめて直す：その日の記録 × 3人の割合を1画面で ---- */
const sameE = (a, b) => M.every(x => Math.abs((a[x.id] || 0) - (b[x.id] || 0)) < 1e-6);
function openFix(date) { S.fx = { date, ch: new Map() }; rFix(); show('#s-fix'); $('#s-fix').scrollTop = 0; }
function rFix() {
  const D = S.fx.date, list = S.meals.filter(m => m.date === D).sort((a, b) => a.time.localeCompare(b.time));
  const eat = m => S.fx.ch.get(m.id) || m.eaters;
  $('#fx-date').textContent = md(D) + (D === today() ? ' 今日' : '');
  $('#fx-sum').innerHTML = M.map(x => { let k = 0; for (const m of list) k += m.kcal * (eat(m)[x.id] || 0); return '<span>' + av(x.id) + '<b class="num">' + fmt(k) + '</b><small>kcal</small></span>'; }).join('');
  $('#fx-list').innerHTML = list.length ? list.map(m => {
    const e = eat(m), none = !M.some(x => e[x.id] > 0);
    return '<div class="fxm' + (S.fx.ch.has(m.id) ? ' ch' : '') + '"><div class="fxh">' + (m.photo ? '<img class="th" src="' + esc(m.photo) + '" alt="">' : '<span class="th">' + esc(m.slot) + '</span>') + '<span><b>' + esc(m.name) + '</b><small>' + esc(m.time) + ' ' + esc(m.slot) + ' · 全量 ' + fmt(m.kcal) + ' kcal</small></span></div>' +
      M.map(x => { const s = e[x.id] || 0; return '<div class="fxr" style="--mc:var(--m-' + x.id + ')">' + av(x.id) + '<div class="opts" role="group" aria-label="' + x.n + 'が食べた量">' + SH.map(o => '<button class="opt" data-a="fxs" data-v="' + esc(m.id) + '|' + x.id + '|' + o[0] + '" aria-pressed="' + (Math.abs(o[0] - s) < 0.01) + '">' + o[1] + '</button>').join('') + '</div></div>'; }).join('') +
      (none ? '<p class="errl">だれも選ばれていません。この記録を消すなら、記録を開いて削除してね</p>' : '') + '</div>';
  }).join('') : '<p class="none">この日の記録はありません</p>';
  const n = S.fx.ch.size, bad = [...S.fx.ch.values()].some(e => !M.some(x => e[x.id] > 0));
  for (const b of $$('[data-a=fxdo]')) { b.disabled = !n || bad; b.textContent = n ? '保存（' + n + '件）' : '保存'; }
}
async function doFix() {
  const ids = [...S.fx.ch.keys()];
  if (!ids.length) return;
  for (const b of $$('[data-a=fxdo]')) b.disabled = true;
  const uk = await snap('まとめて直す（' + md(S.fx.date) + '）', ids);
  let n = 0;
  for (const id of ids) { const m = find(id); if (!m) continue; try { await S.group.save(Object.assign({}, m, { eaters: S.fx.ch.get(id), u: Date.now(), w: S.dev })); n++; } catch { } }
  S.fx.ch = new Map(); closeSheet('fix'); rebuild(); render();
  toast(n + '件を直しました', undoBtn(uk));
}

/* ---- いいね・削除 ---- */
async function like(id) {
  if (!S.me) { openMe(() => like(id)); return; }
  const m = find(id);
  if (!m) return;
  const cur = m.likes[S.me], likes = Object.assign({}, m.likes);
  likes[S.me] = { v: cur && cur.v ? 0 : 1, t: Date.now() };
  try { await S.group.save(Object.assign({}, m, { likes })); } catch { toast('いいねを保存できませんでした'); }
}
function del(id) {
  confirmDlg('この記録を削除しますか？ 3人全員の画面から消えます。', async () => {
    const m = find(id);
    if (!m) return;
    closeSheet('det');
    try { const uk = await snap('「' + m.name + '」を削除', [id]); await S.group.save({ id, u: Date.now(), w: S.dev, del: 1, likes: m.likes }); toast('削除しました', undoBtn(uk)); } catch { toast('削除できませんでした'); }
  }, '削除する');
}

/* ---- 操作 ---- */
document.addEventListener('click', e => {
  const t = e.target.closest('[data-a]');
  if (!t) return;
  const a = t.dataset.a, v = t.dataset.v;
  if (a === 'view') go(v);
  else if (a === 'add') openForm(null);
  else if (a === 'open') { S.det = v; rDetail(); show('#s-det'); $('#s-det').scrollTop = 0; }
  else if (a === 'like') like(v);
  else if (a === 'feed') { S.feedF = v; S.feedN = 30; rHome(); }
  else if (a === 'more') { S.feedN += 30; rHome(); }
  else if (a === 'alb') { S.albF = v; rAlbum(); }
  else if (a === 'logm') { S.logM = v; rLog(); }
  else if (a === 'logd') { S.logD = v === '0' ? today() : addD(S.logD, +v); rLog(); }
  else if (a === 'logday') { S.logD = v; rLog(); }
  else if (a === 'teamd') { S.teamD = v === '0' ? today() : addD(S.teamD, +v); rTeam(); }
  else if (a === 'tolog') { S.logM = v; S.logD = today(); go('log'); }
  else if (a === 'tologd') { S.logM = v; S.logD = S.teamD; go('log'); }
  else if (a === 'me') openMe(null);
  else if (a === 'setme') setMe(v);
  else if (a === 'setme2') { setMe(v); show('#s-set'); }
  else if (a === 'settings') { if (S.key) openSettings(); else openStart(); }
  else if (a === 'saveset') saveSet(t);
  else if (a === 'close') { if (v === 'fix' && S.fx && S.fx.ch.size) confirmDlg('保存していない変更を捨てますか？', () => { S.fx.ch = new Map(); closeSheet('fix'); }, '捨てる'); else closeSheet(v); }
  else if (a === 'copy') copy(v);
  else if (a === 'nshare') nshare(v);
  else if (a === 'edit') { const m = find(v); if (m) openForm(m); }
  else if (a === 'del') del(v);
  else if (a === 'dlgno') { $('#dlg').hidden = true; S.dlgYes = null; }
  else if (a === 'dlgyes') { $('#dlg').hidden = true; const f = S.dlgYes; S.dlgYes = null; if (f) f(); }
  else if (a === 'invite') openInvite();
  else if (a === 'invcopy') copyText(inviteUrl(S.key));
  else if (a === 'invshare') navigator.share({ text: inviteText() }).catch(() => {});
  else if (a === 'join') { closeSheet('set'); openStart(); }
  else if (a === 'create') {
    const go2 = async () => { closeSheet('start'); await joinGroup(newKey()); if (!S.me) openMe(openInvite); else openInvite(); };
    if (S.key) confirmDlg('新しいグループを作りますか？ 今のグループの記録は、このスマホではいったん見えなくなります（招待リンクで戻れます）。', go2, '作る'); else go2();
  }
  else if (a === 'joinlink') {
    const k = keyFromText($('#st-link').value);
    if (!k) { toast('リンクの形がちがいます。LINEで届いたリンクをそのまま貼ってね'); return; }
    closeSheet('start');
    joinGroup(k).then(() => { if (!S.me) openMe(null); toast('グループに入りました'); });
  }
  else if (a === 'syncnow') { if (S.group) S.group.syncNow(); toast(S.net.up ? '同期をはじめました' : 'いまはつながっていません'); }
  else if (a === 'wipe') confirmDlg('このスマホでグループをやめて、記録を消しますか？ ほかの人の記録は消えません。', leaveGroup, 'やめる');
  else if (a === 'aiprep') {
    if (F && F.blob) { F.ai = { st: 'prep' }; rAI(); }
    else rSetAI();
    prepAI().then(() => { toast('写真のAIの準備ができました'); if (F && F.blob) runAI(); if (!$('#s-set').hidden) rSetAI(); })
      .catch(err => { const msg = '準備できませんでした：' + ((err && err.message) || ''); if (F && F.blob) { F.ai = { st: 'err', msg }; rAI(); } else toast(msg); });
    if (!$('#s-set').hidden) rSetAI();
  }
  else if (a === 'airm') confirmDlg('写真のAIのデータを消しますか？（覚えた写真は残ります）', async () => { await ai.remove(); rSetAI(); toast('消しました'); }, '消す');
  else if (a === 'aiforget') confirmDlg('覚えた写真の特徴を忘れますか？', async () => { await ai.forgetMemory(); rSetAI(); toast('忘れました'); }, '忘れる');
  else if (a === 'clsave') clSave(t);
  else if (a === 'cloff') confirmDlg('Claudeでの推定をオフにして、キーを消しますか？（3人のスマホから消えます。Console のキーも削除しておいてね）', async () => { try { await S.group.saveConfig({ targets: S.cfg.targets, ak: '' }); rSetCl(); toast('オフにしました'); } catch { toast('保存できませんでした'); } }, 'オフにする');
  else if (a === 'reload') location.reload();
  else if (a === 'align') openAlign();
  else if (a === 'fix') openFix(v);
  else if (a === 'fxd') { const go3 = () => { S.fx = { date: addD(S.fx.date, +v), ch: new Map() }; rFix(); }; if (S.fx.ch.size) confirmDlg('保存していない変更があります。捨てて日付を移りますか？', go3, '捨てて移る'); else go3(); }
  else if (a === 'fxs') { const p = v.split('|'), m = find(p[0]); if (m) { const e = Object.assign({}, S.fx.ch.get(m.id) || m.eaters); if (+p[2] > 0) e[p[1]] = +p[2]; else delete e[p[1]]; if (sameE(e, m.eaters)) S.fx.ch.delete(m.id); else S.fx.ch.set(m.id, e); rFix(); } }
  else if (a === 'fxdo') doFix();
  else if (a === 'undo') undo(v);
  else if (a === 'undo2') { const lbl = t.parentElement && t.parentElement.querySelector('span') ? t.parentElement.querySelector('span').firstChild.textContent : ''; confirmDlg('「' + lbl + '」の前の状態に戻しますか？ 同じ記録をその後に変えていた場合、その変更も戻ります。', () => undo(v), '戻す'); }
  else if (a === 'alto') { S.al.to = v; alDefault(); rAlign(); }
  else if (a === 'aldo') doAlign(t);
  else if (!F) return;
  else if (a === 'save') save();
  else if (a === 'clretry') runClaude(F.ai && F.ai.text || '');
  else if (a === 'cltext') { const q = $('#f-q').value.trim(); if (!q) return; $('#f-q').value = ''; rRes(); runClaude(q); }
  else if (a === 'aiinstead') runAI();
  else if (a === 'airetry') runAI();
  else if (a === 'aimore') { if (F.ai) { F.ai.more = true; rAI(); } }
  else if (a === 'cand') {
    const i = +v.slice(1);
    if (v[0] === 'm') { const m = F.ai.mem[i]; if (m) addItem(m.item.b ? { n: m.item.n, src: 'ai', x: m.item.b.x || 1, b: Object.assign({}, m.item.b) } : { n: m.item.n, src: 'ai', man: true, x: 1, b: { k: m.item.k, p: m.item.p || 0, f: m.item.f || 0, c: m.item.c || 0, m: 'x', x: 1, u: '', us: [] } }); }
    else { const c = F.ai.cands[i]; if (c) addItem(itemOf(c.dish, 'ai')); }
  }
  else if (a === 'pick') { const x = F.res[+v]; if (x) { addItem(itemOf(x, 'db')); $('#f-q').value = ''; rRes(); } }
  else if (a === 'manual') { F.items.push({ n: '', src: 'manual', man: true, x: 1, b: { k: 0, p: 0, f: 0, c: 0, m: 'x', x: 1, u: '', us: [] } }); rItems(); const ins = $$('#f-items input[data-k=n]'); if (ins.length) ins[ins.length - 1].focus(); }
  else if (a === 'rmit') { F.items.splice(+v, 1); rItems(); }
  else if (a === 'qu' || a === 'qd') { const it = F.items[+v]; if (!it) return; let j = QX.findIndex(x => x >= it.x - 1e-9); if (j < 0) j = QX.length - 1; if (a === 'qu') it.x = QX[Math.min(QX.length - 1, QX[j] > it.x + 1e-9 ? j : j + 1)]; else it.x = QX[Math.max(0, j - 1)]; rItems(); }
  else if (a === 'ug') { const p = v.split('|'), it = F.items[+p[0]]; if (it) { it.x = +p[1]; rItems(); } }
  else if (a === 'rmphoto') { F.photo = ''; F.blob = null; F.big = null; F.emb = null; F.ai = null; showPrev(); rAI(); }
  else if (a === 'slot') { F.slot = v; rSlot(); }
  else if (a === 'share') { const p = v.split('|'), s = +p[1]; if (s > 0) F.eaters[p[0]] = s; else delete F.eaters[p[0]]; rEat(); }
  else if (a === 'even') { let ids = M.map(x => x.id).filter(i => F.eaters[i] > 0); if (!ids.length) ids = [S.me || 'saito']; F.eaters = {}; for (const i of ids) F.eaters[i] = 1 / ids.length; rEat(); }
  else if (a === 'all3') { F.eaters = {}; for (const x of M) F.eaters[x.id] = 1 / 3; rEat(); }
});
$('#file').addEventListener('change', async e => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f || !F) return;
  try { const p = await photoOf(f); if (!F) return; F.blob = p.blob; F.big = p.big; F.photo = p.url; F.emb = null; showPrev(); if (S.cfg.ak) runClaude(''); else runAI(); }
  catch { toast('この写真を読み込めませんでした。別の写真で試してね'); }
});
$('#f-q').addEventListener('input', () => { clearTimeout(qT); qT = setTimeout(rRes, 160); });
$('#f-q').addEventListener('focus', () => { foods.load().catch(() => {}); });
$('#f-items').addEventListener('input', e => {
  const i = +e.target.dataset.i, k = e.target.dataset.k, it = F && F.items[i];
  if (!it) return;
  if (k === 'n') it.n = e.target.value.slice(0, 60);
  else if (k === 'g') it.x = num(e.target.value, 1);
  else it.b[k] = num(e.target.value, k === 'k' ? 0 : 1);
  const el = document.querySelector('[data-ik="' + i + '"]');
  if (el) el.textContent = fmt(calc(it).k) + ' kcal';
  $('#f-name').placeholder = autoName(F.items) || '例：お昼のピザ';
  rTot();
});
$('#albq').addEventListener('input', e => { S.albQ = e.target.value; rAlbum(); });
$('#al-list').addEventListener('change', e => { const id = e.target.dataset.al; if (!id || !S.al) return; if (e.target.checked) S.al.sel.add(id); else S.al.sel.delete(id); rAlign(); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('#dlg').hidden) { $('#dlg').hidden = true; return; }
  for (const n of ['form', 'det', 'align', 'fix', 'inv', 'set']) if (!$('#s-' + n).hidden) { closeSheet(n); return; }
});
/* 開いている間に別の招待リンクを開いた時 */
window.addEventListener('hashchange', () => {
  const k = keyFromText(location.hash);
  if (!k) return;
  cleanUrl();
  if (k === S.key) return;
  if (!S.key) { closeSheet('start'); joinGroup(k).then(() => { if (!S.me) openMe(null); }); return; }
  confirmDlg('別のグループの招待リンクです。切り替えますか？', () => joinGroup(k).then(() => toast('グループを切り替えました')), '切り替える');
});

/* ---- はじめる ---- */
/* 鍵（#より後ろ）と openExternalBrowser をアドレス欄から外す（画面を見せた時に鍵が写らないように） */
function cleanUrl() {
  try { const q = new URLSearchParams(location.search); q.delete('openExternalBrowser'); const s = q.toString(); history.replaceState(null, '', location.pathname + (s ? '?' + s : '')); } catch { }
}
async function boot() {
  const hk = keyFromText(location.hash);
  if (hk) { cleanUrl(); }
  const key = hk || db.local.get('gohan.key', null);
  render();
  if (!key) { openStart(); return; }
  await joinGroup(key);
  if (hk) toast('グループに入りました');
  if (!S.me) openMe(null);
}
/* 新しい版が入ったら読み込み直す（記録の途中なら知らせるだけ） */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const had = !!navigator.serviceWorker.controller;
  let done = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!had || done) return;
    if (F) { toast('新しい版があります', '<button class="act" data-a="reload">読み込み直す</button>'); return; }
    done = true; location.reload();
  });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();
