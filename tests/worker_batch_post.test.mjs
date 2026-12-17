// Issue #6：棚まるごと1枚で読めた袋を、まとめて保存できるか
import w from '../src/worker.js';
let inserted = [], calls = 0, failType = null, recent = [], sameDay = [];
globalThis.fetch = async (u, o = {}) => {
  u = String(u); calls++;
  if (u.includes('posts?select=id,status&device=')) return new Response(JSON.stringify(sameDay));
  if (u.includes('posts?select=id,note,status')) return new Response(JSON.stringify(recent));
  if (u.includes('shops?select=id')) return new Response(JSON.stringify([{ id: 3, reviewed: true, handles_bag: 'yes' }]));
  if (u.endsWith('/rest/v1/posts') && o.method === 'POST') {
    const row = JSON.parse(o.body);
    if (row.bag_type === failType) return new Response('boom', { status: 500 });
    inserted.push(row);
    return new Response(JSON.stringify([{ id: 100 + inserted.length }]));
  }
  return new Response('[]');
};
const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SECRET_KEY: 'sb_x', LIMIT: { limit: async () => ({ success: true }) }, ASSETS: { fetch: () => new Response('a') } };
const item = (type, size, price) => ({ shop: 'イオンスタイル 成田ニュータウン', type, size, sheets: 10, price, src: 'm-tag', geo: true });
const post = async body => {
  const r = await w.fetch(new Request('https://g/api/post', { method: 'POST', body: JSON.stringify(body) }), env, { waitUntil() {} });
  return [r.status, await r.json()];
};
let fails = 0;
const check = (c, m) => { console.log((c ? 'OK  ' : 'NG  ') + m); if (!c) fails++; };

// 1) 4件まとめて → 4件とも保存
let [st, j] = await post({ device: 'test-device-1', items: [item('kanen', 'sho', 97), item('kanen', 'dai', 116), item('pla', 'dai', 120), item('pet', 'dai', 120)] });
check(st === 200 && j.ok && j.saved === 4 && j.total === 4 && inserted.length === 4, '4件まとめて送ると4件保存される');
check(j.results.every(r => r.ok && r.sid), '1件ずつ番号（sid）が返る');
// 2) 1件だけ失敗 → 残りは保存され、どれが失敗したか分かる
inserted = []; failType = 'pla';
[st, j] = await post({ device: 'test-device-1', items: [item('kanen', 'sho', 97), item('pla', 'dai', 120), item('kana', 'dai', 120)] });
check(!j.ok && j.saved === 2 && j.results[1].ok === false && j.results[0].ok && j.results[2].ok, '1件失敗しても残りは保存され、失敗した1件が分かる');
failType = null;
// 3) 5件以上は断る（Cloudflare無料プランの上限を守る）
[st, j] = await post({ device: 'test-device-1', items: [1, 2, 3, 4, 5].map(() => item('kanen', 'sho', 97)) });
check(st === 400 && !j.ok, '一度に5件以上は断る');
// 4) 1回の通信で外への問い合わせが50回を超えない
calls = 0;
await post({ device: 'test-device-1', items: [item('kanen', 'sho', 97), item('kanen', 'dai', 116), item('pla', 'dai', 120), item('pet', 'dai', 120)] });
check(calls < 50, `4件で外への問い合わせ ${calls} 回（50回未満）`);
// 5) これまでの1件ずつの送り方も使える
inserted = [];
[st, j] = await post(Object.assign({ device: 'test-device-1' }, item('binkan', 'sho', 97)));
check(j.ok && j.sid && inserted.length === 1, '1件だけの送り方もそのまま動く');
// 6) 同じ投稿が10分以内に2回届いたら、前の1件を返して保存しない（Issue #10）
inserted = [];
recent = [{ id: 55, note: 'AIの読み取りで確認', status: 'ok', shop_id: 3, bag_type: 'kanen', bag_size: 'sho', sheets: 10, price: 97 }];
[st, j] = await post({ device: 'test-device-1', items: [item('kanen', 'sho', 97), item('kanen', 'dai', 116)] });
check(j.ok && j.results[0].sid === 55 && j.results[0].dup && inserted.length === 1 && inserted[0].bag_size === 'dai', '同じ投稿が2回届いても、保存は1件だけ');
recent = [];
// 7) 投稿ごとの位置情報・証明が、まとめた中身より優先される
inserted = [];
[st, j] = await post({ device: 'test-device-1', gps: null, items: [Object.assign(item('pla', 'sho', 50), { proofs: [] })] });
check(j.ok && inserted.length === 1, '投稿ごとの証明・位置を付けて送れる');
// 8) 次に開いたときの送り直しで、同じ日の同じ投稿がもう保存されていたら、2件にしない
inserted = []; sameDay = [{ id: 77, status: 'ok' }];
[st, j] = await post({ device: 'test-device-1', items: [Object.assign(item('kana', 'sho', 97), { resend: true }), item('kana', 'dai', 120)] });
check(j.ok && j.results[0].sid === 77 && j.results[0].dup && inserted.length === 1 && inserted[0].bag_size === 'dai', '送り直しで、同じ日の同じ投稿が保存済みなら2件にしない');
sameDay = [];
process.exit(fails ? 1 : 0);
