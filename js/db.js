/* ごはん帖：端末の中の保存
   - 記録（写真つき）と目安の設定：IndexedDB「gohancho-<グループの印>」（グループごとに分ける）
   - 写真AIの準備データ：IndexedDB「gohancho-ai」
   - 小さな設定（グループの鍵・使う人・端末ID）：localStorage
   どれも使えない環境（プライベートブラウズなど）でも落ちないようにする */

const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 使えない環境 */ } }
};
export const local = ls;

function open(name, stores) {
  return new Promise((res, rej) => {
    let r;
    try { r = indexedDB.open(name, 1); } catch (e) { rej(e); return; }
    r.onupgradeneeded = () => { const d = r.result; for (const [s, key] of stores) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: key }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('blocked'));
  });
}
function run(db, store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode), st = t.objectStore(store);
    let out;
    const q = fn(st);
    if (q) q.onsuccess = () => { out = q.result; };
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('abort'));
  });
}

/* ---- グループの記録 ---- */
let gdb = null, gname = '', memMeals = null, memKv = null;
export async function useGroup(mark) {
  gname = 'gohancho-' + mark;
  if (gdb) { try { gdb.close(); } catch { } }
  gdb = null; memMeals = null; memKv = null;
  try { gdb = await open(gname, [['meals', 'id'], ['kv', 'k']]); }
  catch { memMeals = new Map(); memKv = new Map(); }   // 保存できない環境：この画面を閉じるまでだけ持つ
  return !!gdb;
}
export const persistent = () => !!gdb;
export async function allMeals() {
  if (!gdb) return memMeals ? [...memMeals.values()] : [];
  return (await run(gdb, 'meals', 'readonly', st => st.getAll())) || [];
}
export async function getMeal(id) {
  if (!gdb) return memMeals ? memMeals.get(id) || null : null;
  return (await run(gdb, 'meals', 'readonly', st => st.get(id))) || null;
}
export async function putMeal(rec) {
  if (!gdb) { memMeals && memMeals.set(rec.id, rec); return; }
  await run(gdb, 'meals', 'readwrite', st => st.put(rec));
}
export async function kvGet(k) {
  if (!gdb) return memKv ? memKv.get(k) ?? null : null;
  const r = await run(gdb, 'kv', 'readonly', st => st.get(k));
  return r ? r.v : null;
}
export async function kvSet(k, v) {
  if (!gdb) { memKv && memKv.set(k, v); return; }
  await run(gdb, 'kv', 'readwrite', st => st.put({ k, v }));
}
/* このスマホのこのグループの記録を全部消す（ほかの人のスマホやサーバーの分は消えない） */
export async function dropGroup(mark) {
  if (gdb) { try { gdb.close(); } catch { } gdb = null; }
  await new Promise(res => { try { const r = indexedDB.deleteDatabase('gohancho-' + mark); r.onsuccess = r.onerror = r.onblocked = () => res(); } catch { res(); } });
}

/* ---- 写真AIの準備データ（グループに関係なく1つ） ---- */
let adb = null;
async function ai() { if (!adb) adb = await open('gohancho-ai', [['ai', 'id']]); return adb; }
export const putAI = async rec => run(await ai(), 'ai', 'readwrite', st => st.put(rec));
export const getAI = async id => run(await ai(), 'ai', 'readonly', st => st.get(id));
export const delAI = async id => run(await ai(), 'ai', 'readwrite', st => st.delete(id));
