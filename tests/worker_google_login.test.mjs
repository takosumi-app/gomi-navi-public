import w from '../src/worker.js';
const env={SUPABASE_URL:'https://x.supabase.co',GOOGLE_CLIENT_ID:'abc.apps.googleusercontent.com',SUPABASE_SECRET_KEY:'sb_x',LIMIT:{limit:async()=>({success:true})},ASSETS:{fetch:()=>new Response('a')}};
const r=await w.fetch(new Request('https://gomi-navi.example.workers.dev/api/auth/google?pid=abcdefghijklmnop1234'),env,{waitUntil(){}});
console.log(r.status,r.headers.get('location').slice(0,200));console.log(r.headers.get('set-cookie').slice(0,60));
const fd=new FormData();fd.set('state','abcdefghijklmnop1234');
const r2=await w.fetch(new Request('https://gomi-navi.example.workers.dev/api/auth/gcb',{method:'POST',body:fd}),env,{waitUntil(){}});
console.log(r2.status,r2.headers.get('location'));
