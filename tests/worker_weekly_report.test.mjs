import w from '../src/worker.js';
let sent=null;
globalThis.fetch=async(u,o)=>{u=String(u);
 if(u.includes('hooks.slack'))  {sent=JSON.parse(o.body).text;return new Response('ok')}
 if(u.includes('posts?select=price'))return new Response(JSON.stringify([{price:52,sheets:10,bag_type:'kanen',bag_size:'sho',seen_on:'2026-12-08',shops:{name:'コーナン'}},{price:70,sheets:10,bag_type:'kanen',bag_size:'sho',seen_on:'2026-12-07',shops:{name:'ヤックス'}},{price:98,sheets:10,bag_type:'kanen',bag_size:'dai',seen_on:'2026-12-07',shops:{name:'ヤックス'}}]));
 if(u.includes('posts?select=id'))return new Response(JSON.stringify([{id:1,status:'ok',device:'a'},{id:2,status:'pending',device:'b'}]));
 if(u.includes('events?select=device,name'))return new Response(JSON.stringify([{device:'a',name:'open'},{device:'b',name:'open'},{device:'a',name:'open'}]));
 return new Response('[]')};
const env={SUPABASE_URL:'https://x.supabase.co',SUPABASE_SECRET_KEY:'sb_x',SLACK_WEBHOOK_URL:'https://hooks.slack.com/x'};
let p;await w.scheduled({cron:'13 0 * * 1'},env,{waitUntil(x){p=x}});await p;console.log(sent);
