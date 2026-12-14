/* ごはん帖：一度ひらいたら電波がなくても動くようにする
   アプリを更新した時は CACHE の番号を上げる（スマホに新しい版が届く） */
const CACHE = 'gohancho-v2';
const FILES = ['./', 'index.html', 'app.css', 'manifest.webmanifest', 'mqtt.min.js',
  'js/app.js', 'js/conf.js', 'js/db.js', 'js/sync.js', 'js/foods.js', 'js/ai.js', 'js/ai-worker.js', 'js/claude.js',
  'data/dishes.js', 'data/photo-labels.js', 'data/foods.json', 'data/dishes-more.json', 'data/chains.json',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('gohancho-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
/* このサイトのファイルだけ扱う（AIのデータ・通信はさわらない）。「?」より後ろは外して1つだけ保存 */
const keyOf = url => { const u = new URL(url); return u.origin + u.pathname; };
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  const key = keyOf(req.url);
  let saving = Promise.resolve();
  const net = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin', redirect: req.mode === 'navigate' ? 'manual' : 'follow' }).then(res => {
    if (res && res.ok && !res.redirected) { const copy = res.clone(); saving = caches.open(CACHE).then(c => c.put(key, copy)).catch(() => {}); }
    return res;
  });
  e.waitUntil(net.then(() => saving, () => {}));
  /* 保存版をすぐ返し、裏で最新に更新する（電波が弱くても待たされない） */
  e.respondWith(caches.match(key).then(hit => hit || net.catch(() => caches.match('index.html'))));
});
