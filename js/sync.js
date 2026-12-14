/* ごはん帖：グループの記録を届け合う（サーバーなし。しくみは旅宴ゲームの「みんなで対戦」と同じ）
  ・鍵（32バイトの乱数）はグループのリンクの「#」より後ろにだけ入れる。サーバーにもGitHubにも届かない
  ・中身は端末の中で AES-GCM（256bit）で暗号化してから、無料の公開MQTTサーバーに置く
  ・サーバー上の置き場所の名前も鍵から作る（g/<24桁>）。名前・料理名・写真はサーバーに出ない
  ・各スマホが全部の記録を手元（IndexedDB）に持つ。サーバーの保存（retained）は届け合うための置き場で、
    消えていたら手元から置き直す。足りない分は「持っている記録の一覧」を送り合って埋める
  ・記録は「新しく書いた方が勝つ」。いいねだけは人ごとに新しい方を使う（同時に押しても消えない） */
import { MEMBER_IDS, SLOTS } from './conf.js';

const params = (() => { try { return new URLSearchParams(location.search); } catch { return new URLSearchParams(''); } })();
export const NET = params.get('net') === 'local' ? 'local' : 'mqtt';   // ?net=local：同じブラウザのタブ同士（テスト用）
const TEST_BROKER = params.get('broker');   // テスト用（?broker=ws://localhost:…）。ふだんは使わない
export const BROKERS = TEST_BROKER ? [{ name: 'test', url: TEST_BROKER }] : [
  { name: 'HiveMQ', url: 'wss://broker.hivemq.com:8884/mqtt' },
  { name: 'EMQX', url: 'wss://broker.emqx.io:8084/mqtt' },
  { name: 'Eclipse', url: 'wss://mqtt.eclipseprojects.io/mqtt' }
];
const RESTORE_MS = 3500;            // つないでから、サーバーの保存が届くのを待つ時間
const HEAL_DAYS = 90;               // サーバーから消えていたら置き直す範囲（これより古い記録は一覧の送り合いで埋める）
const RETRY_MS = 30000;             // つながらなかったサーバーに試し直す間隔
const MAX_WIRE = 600000;            // 受け取る1件の上限（文字数）
const MAX_PLAIN = 2 * 1024 * 1024;  // 開いた中身の上限
const MAX_PHOTO = 400000;           // 写真（data URL）の上限

/* ---- 文字と鍵 ---- */
function b64u(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  const bin = atob(str), b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return b;
}
export function randomId(len = 10) {
  const cs = 'abcdefghjkmnpqrstuvwxyz23456789', buf = new Uint32Array(len);
  crypto.getRandomValues(buf);
  let s = '';
  for (let i = 0; i < len; i++) s += cs[buf[i] % cs.length];
  return s;
}
export const newKey = () => b64u(crypto.getRandomValues(new Uint8Array(32)));
/* リンク・貼り付けた文字から鍵を取り出す */
export function keyFromText(s) {
  const t = String(s || '').trim();
  const m = t.match(/[#&?]g=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/) || t.match(/^([A-Za-z0-9_-]{43})$/);
  return m ? m[1] : null;
}
/* LINEのトークから開いた時にLINEの中のブラウザではなくSafariなどで開くよう、openExternalBrowser=1 を付ける */
export const appUrl = () => location.origin + location.pathname.replace(/index\.html$/, '') + '?openExternalBrowser=1';
export function inviteUrl(key) { return appUrl() + '#g=' + key; }
const tenc = new TextEncoder(), tdec = new TextDecoder();
const canZip = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
async function zipBytes(bytes) {
  const st = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(st).arrayBuffer());
}
async function unzipBytes(bytes) {
  const rd = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    n += value.length;
    if (n > MAX_PLAIN) { rd.cancel().catch(() => {}); throw new Error('toobig'); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
/* 鍵 → 置き場所の名前（サーバーに見える）と、端末の中の保存の名前 */
export async function markOf(kb) {
  const raw = unb64u(kb), tag = tenc.encode('daosui/gohancho/'), all = new Uint8Array(tag.length + raw.length);
  all.set(tag); all.set(raw, tag.length);
  const hs = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  return Array.from(hs.slice(0, 12), b => b.toString(16).padStart(2, '0')).join('');
}
function Sec() {
  return {
    key: null, root: '', mark: '',
    async use(kb) {
      const raw = unb64u(kb);
      if (raw.length !== 32) throw new Error('badkey');
      this.key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
      this.mark = await markOf(kb);
      this.root = 'g/' + this.mark;
    },
    async seal(sub, obj) {
      let body = tenc.encode(JSON.stringify({ t: Date.now(), d: obj })), ver = 1;
      if (body.length > 1200 && canZip) { body = await zipBytes(body); ver = 2; }
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: tenc.encode('gc1|' + ver + '|' + sub) }, this.key, body));
      const out = new Uint8Array(13 + ct.length);
      out[0] = ver; out.set(iv, 1); out.set(ct, 13);
      return b64u(out);
    },
    async open(sub, wire) {
      if (!/^[A-Za-z0-9_-]{40,}$/.test(wire)) throw new Error('format');
      const b = unb64u(wire), ver = b[0];
      if ((ver !== 1 && ver !== 2) || b.length < 29) throw new Error('format');
      let pt;
      try { pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.slice(1, 13), additionalData: tenc.encode('gc1|' + ver + '|' + sub) }, this.key, b.slice(13))); }
      catch { throw new Error('decrypt'); }   // 鍵がちがう・書きかえられた・置き場所を移された
      if (ver === 2) pt = await unzipBytes(pt);
      return JSON.parse(tdec.decode(pt));
    }
  };
}

/* ---- 記録の形をそろえる（ほかのスマホから来た物は信用しない） ---- */
const num = (x, d = 1, max = 1e6) => { const n = +x; return Number.isFinite(n) && n >= 0 ? Math.min(max, Math.round(n * 10 ** d) / 10 ** d) : 0; };
const str = (x, n) => String(x == null ? '' : x).slice(0, n);
export const verOf = r => { let v = +r.u || 0; for (const k in r.likes || {}) v = Math.max(v, +r.likes[k].t || 0); return v; };
export function cleanRec(d, id) {
  if (!d || typeof d !== 'object' || d.id !== id || !/^[A-Za-z0-9_-]{4,40}$/.test(id)) return null;
  const u = +d.u;
  if (!(u > 0)) return null;
  const likes = {};
  if (d.likes && typeof d.likes === 'object') for (const k of MEMBER_IDS) { const l = d.likes[k]; if (l && typeof l === 'object' && +l.t > 0) likes[k] = { v: l.v ? 1 : 0, t: +l.t }; }
  const w = str(d.w, 24);
  if (d.del) return { id, u, w, del: 1, likes };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) return null;
  const eaters = {};
  if (d.eaters && typeof d.eaters === 'object') for (const k of MEMBER_IDS) { const v = num(d.eaters[k], 4, 5); if (v > 0) eaters[k] = v; }
  const items = Array.isArray(d.items) ? d.items.slice(0, 20).map(i => (i && typeof i === 'object' ? {
    n: str(i.n, 60), q: str(i.q, 30), k: num(i.k, 0, 20000), p: num(i.p), f: num(i.f), c: num(i.c),
    b: i.b && typeof i.b === 'object' ? { k: num(i.b.k, 1, 20000), p: num(i.b.p, 2), f: num(i.b.f, 2), c: num(i.b.c, 2), m: i.b.m === 'g' ? 'g' : 'x', x: num(i.b.x, 2, 5000), u: str(i.b.u, 20), us: Array.isArray(i.b.us) ? i.b.us.slice(0, 6).map(a => [str(a && a[0], 16), num(a && a[1], 0, 5000)]) : [] } : null
  } : null)).filter(i => i && i.n) : [];
  const photo = typeof d.photo === 'string' && d.photo.length < MAX_PHOTO && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(d.photo) ? d.photo : '';
  return {
    id, u, w, at: +d.at || u, by: MEMBER_IDS.includes(d.by) ? d.by : '',
    name: str(d.name, 60) || '（名前なし）', kcal: num(d.kcal, 0, 50000), p: num(d.p), f: num(d.f), c: num(d.c), items,
    slot: SLOTS.includes(d.slot) ? d.slot : '間食', date: d.date, time: /^\d{2}:\d{2}$/.test(d.time) ? d.time : '00:00',
    eaters, photo, src: ['ai', 'db', 'manual'].includes(d.src) ? d.src : 'manual', note: str(d.note, 300), likes
  };
}
/* 2つの版をまとめる：中身は新しく書いた方、いいねは人ごとに新しい方 */
export function merge(a, b) {
  if (!a) return b;
  if (!b) return a;
  const bw = b.u > a.u || (b.u === a.u && String(b.w) > String(a.w));
  const out = Object.assign({}, bw ? b : a), L = {};
  for (const k of MEMBER_IDS) {
    const x = (a.likes || {})[k], y = (b.likes || {})[k];
    if (x || y) L[k] = !x ? y : !y ? x : (y.t > x.t ? y : x);
  }
  out.likes = L;
  return out;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function cleanCfg(d) {
  if (!d || typeof d !== 'object' || !(+d.u > 0)) return null;
  const t = {};
  for (const k of MEMBER_IDS) { const v = num((d.targets || {})[k], 0, 6000); if (v >= 500) t[k] = v; }
  const ak = typeof d.ak === 'string' && /^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(d.ak) ? d.ak : '';   // Claude のAPIキー（暗号化して共有）
  return { u: +d.u, w: str(d.w, 24), targets: t, ak };
}

/* ---- 通り道：公開MQTTサーバー（3つ全部につなぐ。書く時は全部に、読むのは1つから） ---- */
function tryConnect(url, ver, timeoutMs) {
  return new Promise((res, rej) => {
    if (typeof window.mqtt === 'undefined') return rej(new Error('nolib'));
    let done = false, c;
    const fail = why => { if (done) return; done = true; clearTimeout(t); try { c.end(true); } catch { } rej(new Error(why)); };
    try { c = window.mqtt.connect(url, { clientId: 'g' + randomId(14), clean: true, keepalive: 30, reconnectPeriod: 3000, connectTimeout: timeoutMs, protocolVersion: ver }); }
    catch (e) { return rej(e); }
    const t = setTimeout(() => fail('timeout'), timeoutMs + 300);
    c.once('connect', () => { if (done) return; done = true; clearTimeout(t); res(c); });
    c.on('error', e => { if (e && (e.code === 1 || e.code === 132)) fail('proto'); });
    c.once('close', () => fail('closed'));
  });
}
async function connectTo(url, timeoutMs = 7000) {
  try { return await tryConnect(url, 5, timeoutMs); }
  catch (e) { if (e.message === 'timeout' || e.message === 'nolib') throw e; return tryConnect(url, 4, timeoutMs); }
}
function mqttNet() {
  const conns = new Map(), urls = BROKERS.map(b => b.url);
  let primary = '', topics = [], onMsg = () => {}, onStat = () => {}, ended = false, retry = null;
  const isUp = u => { const c = conns.get(u); return !!(c && c.connected); };
  const report = changed => onStat({ up: !!primary && isUp(primary), changed, primary: (BROKERS.find(b => b.url === primary) || {}).name || '', names: BROKERS.filter(b => isUp(b.url)).map(b => b.name) });
  function pick() {
    if (primary && isUp(primary)) { report(false); return; }
    const old = primary, nx = urls.find(isUp) || '';
    if (old && conns.get(old)) { try { conns.get(old).unsubscribe(topics); } catch { } }
    primary = nx;
    if (nx && topics.length) conns.get(nx).subscribe(topics, { qos: 1 });
    report(!!nx && nx !== old);
  }
  function attach(u, c) {
    conns.set(u, c);
    c.on('message', (t, buf, pk) => { if (u === primary) onMsg(t, buf ? buf.toString() : '', !!(pk && pk.retain)); });
    c.on('connect', () => { if (!ended) pick(); });
    c.on('offline', () => { if (!ended) pick(); });
    c.on('close', () => { if (!ended && u === primary && !c.connected) pick(); });
  }
  async function dial() {
    await Promise.all(urls.map(async u => {
      if (conns.has(u)) return;
      try { const c = await connectTo(u); if (ended) { c.end(true); return; } attach(u, c); pick(); } catch { /* 次に試し直す */ }
    }));
    if (!ended) pick();
  }
  return {
    async connect() { ended = false; await dial(); if (!retry) retry = setInterval(() => { if (urls.some(u => !conns.has(u))) dial(); }, RETRY_MS); },
    publish(topic, payload, opt) {
      const list = opt && opt.all ? urls.filter(isUp) : (primary && isUp(primary) ? [primary] : []);
      for (const u of list) { try { conns.get(u).publish(topic, payload, { qos: 1, retain: !!(opt && opt.retain) }); } catch { } }
      return list.length;
    },
    subscribe(list) { topics = list.slice(); if (primary && isUp(primary)) conns.get(primary).subscribe(topics, { qos: 1 }); },
    onMessage(fn) { onMsg = fn; },
    onStatus(fn) { onStat = fn; },
    end() { ended = true; clearInterval(retry); retry = null; for (const c of conns.values()) { try { c.end(true); } catch { } } conns.clear(); primary = ''; }
  };
}
/* 同じブラウザのタブ同士（?net=local）。サーバーの保存の代わりに localStorage を使う */
const match = (pat, t) => { const a = pat.split('/'), b = t.split('/'); return a.length === b.length && a.every((x, i) => x === '+' || x === b[i]); };
function localNet(root) {
  let ch = null, up = false, onMsg = () => {}, onStat = () => {}, subs = [];
  const P = 'gohancho.ret.';
  const retained = () => { const out = []; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith(P)) out.push([k.slice(P.length), localStorage.getItem(k)]); } } catch { } return out; };
  const want = t => subs.some(p => match(p, t));
  const deliver = () => retained().forEach(([t, v]) => { if (want(t)) setTimeout(() => up && onMsg(t, v, true), 0); });
  return {
    async connect() {
      if (!ch) { ch = new BroadcastChannel('gohancho-' + root); ch.onmessage = e => { const d = e.data || {}; if (up && want(d.topic)) onMsg(d.topic, String(d.payload || ''), false); }; }
      up = true; onStat({ up: true, changed: true, primary: 'local', names: ['local'] }); deliver();
    },
    publish(topic, payload, opt) {
      if (!up) return 0;
      if (opt && opt.retain) { try { if (payload) localStorage.setItem(P + topic, payload); else localStorage.removeItem(P + topic); } catch { } }
      ch.postMessage({ topic, payload });
      if (want(topic)) setTimeout(() => up && onMsg(topic, payload, false), 0);   // MQTT と同じく自分にも届く
      return 1;
    },
    subscribe(list) { subs = list.slice(); if (up) deliver(); },
    onMessage(fn) { onMsg = fn; },
    onStatus(fn) { onStat = fn; },
    end() { up = false; if (ch) { ch.close(); ch = null; } }
  };
}

/* ---- グループ ----
  o = { key, dev, store:{ all, get, put, kvGet, kvSet }, onRecord(rec), onConfig(cfg), onStatus(st) } */
export function Group(o) {
  const sec = Sec(), pend = new Map();
  let tr = null, root = '', seen = new Map(), chain = Promise.resolve(), invAt = 0, healT = null, stopped = false, status = { up: false, names: [] };
  const topicM = id => root + '/m/' + id;

  async function sendRec(rec, all) { if (!tr) return 0; return tr.publish(topicM(rec.id), await sec.seal('m/' + rec.id, rec), { retain: true, all }); }
  async function sendCfg(cfg, all) { if (tr && cfg) tr.publish(root + '/c', await sec.seal('c', cfg), { retain: true, all }); }
  async function sendInv() {
    if (!tr || !status.up) return;
    invAt = Date.now();
    const mine = await o.store.all(), cfg = await o.store.kvGet('cfg');
    tr.publish(root + '/i', await sec.seal('i', { from: o.dev, have: mine.map(r => [r.id, verOf(r)]), cu: cfg ? cfg.u : 0 }), { retain: false, all: true });
  }
  /* 置き直しの予約。ゆらぎを入れて、先にだれかが置き直したらやめる。
     ask=true は「一覧を見たら相手が持っていなかった」時：相手は別のサーバーを読んでいるかもしれないので全部に置く */
  function queue(id, v, ask) {
    const p0 = pend.get(id);
    if (p0) { if (ask) p0.ask = true; return; }
    const wait = 300 + Math.random() * 2500 + pend.size * 150;
    const job = { v, ask: !!ask };
    job.t = setTimeout(async () => {
      pend.delete(id);
      if (stopped) return;
      const r = await o.store.get(id);
      if (r && (job.ask || (seen.get(id) || 0) < verOf(r))) await sendRec(r, job.ask);
    }, wait);
    pend.set(id, job);
  }
  function cancel(id, v) { const p = pend.get(id); if (p && v >= p.v) { clearTimeout(p.t); pend.delete(id); } }
  /* つないだ（つなぎ直した）後：一覧を送って足りない分をもらい、サーバーから消えていた分を置き直す */
  async function heal() {
    if (stopped || !status.up) return;
    await sendInv();
    const cut = Date.now() - HEAL_DAYS * 864e5, mine = await o.store.all();
    for (const r of mine) if ((r.del || (r.at || r.u) >= cut) && (seen.get(r.id) || 0) < verOf(r)) queue(r.id, verOf(r));
    const cfg = await o.store.kvGet('cfg');
    if (cfg && !seen.has('cfg')) sendCfg(cfg, false);
  }
  async function rx(topic, payload, retained) {
    if (!payload || payload.length > MAX_WIRE || !topic.startsWith(root + '/')) return;
    const sub = topic.slice(root.length + 1);
    let m;
    try { m = await sec.open(sub, payload); } catch { return; }   // 鍵がちがう・壊れている物は無視
    const d = m && m.d;
    if (sub.startsWith('m/')) {
      const id = sub.slice(2), rec = cleanRec(d, id);
      if (!rec) return;
      const v = verOf(rec);
      seen.set(id, Math.max(seen.get(id) || 0, v));
      cancel(id, v);
      const cur = await o.store.get(id), mg = merge(cur, rec);
      if (!cur || !same(cur, mg)) { await o.store.put(mg); o.onRecord(mg); }
      if (retained && !same(mg, rec)) queue(id, verOf(mg));   // サーバーの保存が古い → 手元の新しい方で置き直す
    } else if (sub === 'c') {
      const cfg = cleanCfg(d);
      if (!cfg) return;
      seen.set('cfg', cfg.u);
      const cur = await o.store.kvGet('cfg');
      if (!cur || cfg.u > cur.u || (cfg.u === cur.u && cfg.w > cur.w)) { await o.store.kvSet('cfg', cfg); o.onConfig(cfg); }
      else if (retained && cur.u > cfg.u) sendCfg(cur, false);
    } else if (sub === 'i') {
      if (!d || d.from === o.dev || !Array.isArray(d.have)) return;
      const theirs = new Map();
      for (const x of d.have.slice(0, 50000)) if (Array.isArray(x) && typeof x[0] === 'string') theirs.set(x[0], +x[1] || 0);
      const mine = await o.store.all(), have = new Map(mine.map(r => [r.id, verOf(r)]));
      for (const r of mine) { const tv = theirs.get(r.id); if (tv === undefined || tv < verOf(r)) queue(r.id, verOf(r), true); }
      let lack = false;
      for (const [id, tv] of theirs) if ((have.get(id) || 0) < tv) { lack = true; break; }
      const cfg = await o.store.kvGet('cfg');
      if (cfg && (+d.cu || 0) < cfg.u) sendCfg(cfg, true);
      if ((lack || (+d.cu || 0) > (cfg ? cfg.u : 0)) && Date.now() - invAt > 15000) sendInv();
    }
  }
  return {
    get status() { return status; },
    get mark() { return sec.mark; },
    async start() {
      await sec.use(o.key);
      root = sec.root;
      tr = NET === 'local' ? localNet(root) : mqttNet();
      tr.onMessage((t, p, r) => { chain = chain.then(() => rx(t, p, r)).catch(() => {}); });
      tr.onStatus(st => {
        status = st;
        o.onStatus && o.onStatus(st);
        if (st.changed) { seen = new Map(); clearTimeout(healT); healT = setTimeout(heal, RESTORE_MS); }
      });
      tr.subscribe([root + '/m/+', root + '/c', root + '/i']);
      await tr.connect();
    },
    /* 自分の記録を保存して届ける（中身・いいね・削除のどれでも） */
    async save(rec) {
      const clean = cleanRec(rec, rec.id);
      if (!clean) throw new Error('記録の形が正しくない');
      const cur = await o.store.get(rec.id), mg = merge(cur, clean);
      await o.store.put(mg);
      o.onRecord(mg);
      const n = await sendRec(mg, true);
      return { rec: mg, sent: n > 0 };
    },
    async saveConfig(c) {
      const cfg = cleanCfg({ u: Date.now(), w: o.dev, targets: c.targets, ak: c.ak });
      await o.store.kvSet('cfg', cfg);
      o.onConfig(cfg);
      await sendCfg(cfg, true);
      return cfg;
    },
    syncNow() { invAt = 0; return heal(); },
    stop() { stopped = true; clearTimeout(healT); for (const p of pend.values()) clearTimeout(p.t); pend.clear(); if (tr) tr.end(); tr = null; }
  };
}
