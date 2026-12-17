// 引っ越しのテスト（2026-12-17）：古い workers.dev の入口は新しい住所へ案内し、新しい住所ではそのまま画面を返す
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
const env = { ASSETS: { fetch: async () => new Response('画面', { status: 200 }) } };
const go = u => worker.fetch(new Request(u), env, { waitUntil() {} });

let r = await go('https://gomi-navi.example.workers.dev/?from=line');
assert.equal(r.status, 302);
assert.equal(r.headers.get('location'), 'https://gomi.takosumi.app/?from=line');

r = await go('https://gomi-navi.example.workers.dev/index.html');
assert.equal(r.status, 302);

r = await go('https://gomi.takosumi.app/');
assert.equal(r.status, 200, '新しい住所ではそのまま画面');
assert.equal(await r.text(), '画面');

console.log('OK  引っ越しの案内');
