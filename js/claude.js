/* Claude（Anthropic API）で写真の料理とカロリーを推定する（高精度モード）
   - APIキーはグループの設定に入れて、ほかの記録と同じく暗号化して3人で共有する（このリポジトリには入らない）
   - 写真は長い辺1024pxに縮めて送る（約1,000トークン）。Sonnet 5.5 で1枚あたり約1円の見込み
   - ブラウザから直接呼ぶので anthropic-dangerous-direct-browser-access を付ける */
export const MODEL = 'claude-sonnet-5-5';
export const MODEL_NAME = 'Sonnet 5.5';
export const DAILY_MAX = 60;          // このスマホで1日に推定できる回数（使いすぎ防止）
export const keyOk = k => /^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(String(k || ''));

const PROMPT = (img, hint, note) => 'あなたは日本の管理栄養士です。' +
  (img ? '添付写真に写っている食べ物・飲み物をすべて特定し、写っている全量（複数人分なら全員分の合計）について'
       : '次の料理・飲み物（一般的な1人前）について') +
  '、品目ごとに量の目安・エネルギー・たんぱく質・脂質・炭水化物を推定してください。' +
  (img ? '量は皿・器・箸・グラス・手などの大きさから見積もってください。' : '') +
  '値は日本食品標準成分表（八訂）に近い値を使い、お店や商品がわかる時はその公表値に近づけてください。\n' +
  (hint ? '料理名のヒント：' + hint + '\n' : '') +
  (note ? '補足（記録する人から）：' + note + '\n' : '') +
  '次のJSONだけを返してください（前後に文章やコードブロックを付けない）。\n' +
  '{"name":"記録の名前（日本語・20字以内）","items":[{"n":"品目名","q":"量の目安（例：1杯 約250g）","k":kcalの整数,"p":たんぱく質g,"f":脂質g,"c":炭水化物g}],"servings":写っている量が何人前か,"drink":飲み物だけならtrue,"confidence":"高"か"中"か"低","note":"推定の前提を1文で"}' +
  (img ? '\n食べ物や飲み物が写っていない場合は {"error":"理由"} だけを返してください。' : '');

const b64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
function why(status, body) {
  const msg = String((body && body.error && body.error.message) || '');
  if (status === 401) return 'APIキーが正しくありません（設定で確認してね）';
  if (status === 403) return 'このAPIキーでは使えません（権限を確認してね）';
  if (/credit balance/i.test(msg)) return 'APIのクレジットが足りません（Claude Console の Billing で追加してね）';
  if (status === 429 || status === 529) return 'Claudeが混み合っています。少し待ってからもう一度';
  if (status === 413) return '写真が大きすぎました';
  return 'Claudeで推定できませんでした（' + status + (msg ? '：' + msg.slice(0, 80) : '') + '）';
}
async function call(key, content, maxTokens, signal) {
  let r;
  try {
    r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'anthropic-dangerous-direct-browser-access': 'true' },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, messages: [{ role: 'user', content }] })
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw e;
    throw new Error('Claudeにつながりません。電波を確認してね');
  }
  let body = null;
  try { body = await r.json(); } catch { }
  if (!r.ok) throw new Error(why(r.status, body));
  return (body && Array.isArray(body.content) ? body.content : []).filter(b => b.type === 'text').map(b => b.text).join('');
}

/* 推定する。blob があれば写真から、なければ料理名（hint）から */
export async function estimate({ key, blob, hint, note, signal }) {
  const content = [];
  if (blob) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await b64(blob) } });
  content.push({ type: 'text', text: PROMPT(!!blob, hint, note) });
  const text = await call(key, content, 1500, signal);
  const m = text.match(/\{[\s\S]*\}/);
  let v = null;
  try { v = m ? JSON.parse(m[0]) : null; } catch { }
  if (!v || typeof v !== 'object') throw new Error('Claudeの答えを読み取れませんでした。もう一度試してね');
  if (v.error) throw new Error('料理が見つかりませんでした：' + String(v.error).slice(0, 80));
  const n = (x, d = 1) => { const y = +x; return Number.isFinite(y) && y >= 0 ? Math.round(y * 10 ** d) / 10 ** d : 0; };
  const items = (Array.isArray(v.items) ? v.items : []).slice(0, 12).map(i => ({
    n: String(i && i.n || '').slice(0, 40), q: String(i && i.q || '').slice(0, 20), k: n(i && i.k, 0), p: n(i && i.p), f: n(i && i.f), c: n(i && i.c)
  })).filter(i => i.n);
  if (!items.length) throw new Error('料理が見つかりませんでした。別の角度で撮るか、検索で追加してね');
  return {
    name: String(v.name || '').slice(0, 40), items, servings: n(v.servings), drink: v.drink === true,
    conf: ['高', '中', '低'].includes(v.confidence) ? v.confidence : '', note: String(v.note || '').slice(0, 160)
  };
}
/* キーを保存する前に、つながるか確かめる（ごく短い問い合わせ。費用はほぼ0） */
export async function check(key) { await call(key, [{ type: 'text', text: 'OKとだけ返してください。' }], 5); return true; }
