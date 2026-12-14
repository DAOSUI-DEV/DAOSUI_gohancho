/* ごはん帖：みんなで使う決まりごと */
export const MEMBERS = [
  { id: 'saito', n: '齋藤' },
  { id: 'furuya', n: '古谷' },
  { id: 'kakihara', n: '柿原' }
];
export const MEMBER_IDS = MEMBERS.map(m => m.id);
export const MN = Object.fromEntries(MEMBERS.map(m => [m.id, m.n]));
export const SLOTS = ['朝食', '昼食', '夕食', '間食', 'ドリンク'];
export const DEF_TARGET = { saito: 2200, furuya: 2000, kakihara: 2000 };
/* 1つの料理を何人で分けたか（食べた割合）の選択肢 */
export const SHARES = [[0, 'なし'], [0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [1, '全部']];
