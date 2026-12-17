import w from '../src/worker.js';
let patched=null,slack=null,note='手入力';
globalThis.fetch=async(u,o={})=>{u=String(u);
 if(u.includes('hooks.slack')){slack=JSON.parse(o.body).text;return new Response('ok')}
 if(u.includes('posts?select=id,price')) return new Response(JSON.stringify([{id:7,price:98,sheets:10,bag_type:'kanen',bag_size:'dai',seen_on:'2026-12-10',status:'pending',note,shops:{name:'ヤックス'}}]));
 if(u.includes('posts?id=eq.7')&&o.method==='PATCH'){patched=o.body;return new Response('[]')}
 return new Response('[]')};
const env={SUPABASE_URL:'https://x.supabase.co',SUPABASE_SECRET_KEY:'sb_x',ADMIN_TOKEN:'test-passphrase',LIMIT:{limit:async()=>({success:true})},ASSETS:{fetch:()=>new Response('a')}};
// build a valid link the same way the worker does
const k=await crypto.subtle.importKey('raw',new TextEncoder().encode('quick:test-passphrase'),{name:'HMAC',hash:'SHA-256'},false,['sign']);
const exp=Date.now()+1e6;const sig=[...new Uint8Array(await crypto.subtle.sign('HMAC',k,new TextEncoder().encode('7.'+exp)))].slice(0,16).map(b=>b.toString(16).padStart(2,'0')).join('');
let r=await w.fetch(new Request(`https://g/api/q?i=7&e=${exp}&s=${sig}`),env,{waitUntil(){}});console.log(r.status,(await r.text()).includes('OK（表示する）'));
r=await w.fetch(new Request(`https://g/api/q?i=7&e=${exp}&s=bad`),env,{waitUntil(){}});console.log('bad',r.status);
const fd=new FormData();fd.set('i','7');fd.set('e',String(exp));fd.set('s',sig);fd.set('act','ok');
r=await w.fetch(new Request('https://g/api/q',{method:'POST',body:fd}),env,{waitUntil(){}});console.log(r.status,(await r.text()).includes('OKにしました'),patched);

// Issue #34：市の食い違い・相場外れの投稿は、OKを押す前に⚠️で目立たせる
note='相場（10枚116円ほど）から大きく外れている／境目のお店かも（お店と袋の市がちがう）';
r=await w.fetch(new Request(`https://g/api/q?i=7&e=${exp}&s=${sig}`),env,{waitUntil(){}});const t=await r.text();
console.log('warn',t.includes('袋の市とお店の市がちがいます'),t.includes('相場から大きく外れています'));
note='袋の市をお店から推測した';
r=await w.fetch(new Request(`https://g/api/q?i=7&e=${exp}&s=${sig}`),env,{waitUntil(){}});console.log('guess',(await r.text()).includes('袋の市とお店の市がちがいます'));
note='手入力';
r=await w.fetch(new Request(`https://g/api/q?i=7&e=${exp}&s=${sig}`),env,{waitUntil(){}});console.log('nowarn',!(await r.text()).includes('⚠️'));
