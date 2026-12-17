// Issue #14/#15：富里の袋と、お店の市
import w from '../src/worker.js';
let inserted = [], shopCity = 'narita', createdShop = null, shopExists = true, dataShops = [];
globalThis.fetch = async (u, o = {}) => {
  u = String(u);
  if (u.includes('/shops?on_conflict') && o.method === 'POST') { createdShop = JSON.parse(o.body); return new Response(JSON.stringify([{ id: 9, reviewed: false, handles_bag: 'yes' }])); }
  if (u.includes('shops?select=name,lat')) return new Response(JSON.stringify(dataShops));
  if (u.includes('shops?select=id')) return new Response(JSON.stringify(shopExists ? [{ id: 3, reviewed: true, handles_bag: 'yes', city: shopCity }] : []));
  if (u.endsWith('/rest/v1/posts') && o.method === 'POST') { const r = JSON.parse(o.body); inserted.push(r); return new Response(JSON.stringify([{ id: 100 + inserted.length }])); }
  return new Response('[]');
};
const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SECRET_KEY: 'sb_x', LIMIT: { limit: async () => ({ success: true }) }, ASSETS: { fetch: () => new Response('a') } };
const post = async body => (await w.fetch(new Request('https://g/api/post', { method: 'POST', body: JSON.stringify(body) }), env, { waitUntil() {} })).json();
let fails = 0;
const check = (c, m) => { console.log((c ? 'OK  ' : 'NG  ') + m); if (!c) fails++; };
const item = (shop, type, size, price, sheets = 10) => ({ device: 'test-device-1', shop, type, size, sheets, price, src: 'm-tag', geo: true });

let j = await post(Object.assign(item('ベイシア富里店', 'tmoyasu', 'dai', 163), {}));
shopCity = 'tomisato'; inserted = [];
j = await post(item('ベイシア富里店', 'tmoyasu', 'dai', 163));
check(j.ok && inserted[0].bag_type === 'tmoyasu' && !(j.reasons || []).some(r => /境目/.test(r)), '富里の袋を富里のお店で載せられる（境目の印はつかない）');
inserted = [];
j = await post(item('ベイシア富里店', 'tmoyasu', 'dai', 801, 50));
check(j.ok && inserted[0].sheets === 50, 'お徳用50枚入りを枚数50で載せられる');
shopCity = 'narita'; inserted = [];
j = await post(item('イオンスタイル 成田ニュータウン', 'tbin', 'dai', 174));
check(j.ok && inserted[0].bag_type === 'tbin' && j.status === 'pending' && j.reasons.some(r => /境目/.test(r)), '袋とお店の市が食い違うと、袋の市のまま確認待ちになる');
inserted = [];
j = await post(Object.assign(item('イオンスタイル 成田ニュータウン', 'kanen', 'dai', 116), { conflict: true }));
check(j.reasons.some(r => /食い違う/.test(r)), '市の手がかりが食い違うと、確認待ちの理由がつく');
shopCity = 'tomisato'; inserted = [];
j = await post(Object.assign(item('ベイシア富里店', 'tmoyasu', 'dai', 163), { city_guess: true }));
check(j.status === 'pending' && j.reasons.some(r => /推測/.test(r)), '画面がお店の市から袋の市を推測して直した投稿は、確認待ちになる（Issue #34）');
shopExists = false; createdShop = null;
j = await post(item('テスト富里の新店', 'tpet', 'dai', 150));
check(createdShop && createdShop.city === 'tomisato' && createdShop.in_narita === false, '富里の袋で新しいお店を作ると、富里のお店になる');
shopExists = true;
j = await post(item('どこか', 'xxx', 'dai', 100));
check(!j.ok, '知らない袋の種類は断る');
dataShops = [{ name: 'ベイシア富里店', city: 'tomisato', in_narita: false }];
const d = await (await w.fetch(new Request('https://g/api/data'), env, { waitUntil() {} })).json();
check(d.ok && d.shops[0].city === 'tomisato', '/api/data がお店の市を返す');
process.exit(fails ? 1 : 0);
