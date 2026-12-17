// Issue #34：富里のお店で撮った富里の袋が、成田の袋として登録された（2026-12-17 ヤックスドラッグ富里インター店）
// 確認画面で、お店の市と袋の市を見比べる。
//  - 袋の印刷・値札に市の名前がない（city_clue が none など）→ お店の市の袋に自動で直し、⚠️を出す
//  - 袋の印刷で市が読めた（print）→ 直さずに注意を出し、「富里市の袋に直す」ボタンで一括で直せる
//  - 富里にない袋（プラ）→ 直さずに注意だけ
// 実行：python3 tools/build_prototype.py → node tests/city_mismatch.test.js（jsdom@24 が必要）
const {JSDOM}=require('jsdom');const fs=require('fs');const assert=require('assert');
const SHOP='ヤックスドラッグ富里インター店';
function run(resp){return new Promise(done=>{
const d=new JSDOM(fs.readFileSync(require('path').join(__dirname,'..','prototype','index.html'),'utf8'),{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){
 const s=async()=>({text:'{}'});s.json=async()=>resp;s.limits=async()=>({images:true});
 w.claude={use:async(k)=>k==='sample'?s:null};w.scrollTo=()=>{};
 w.Image=class{set src(v){setTimeout(()=>this.onload&&this.onload(),0)};get width(){return 1000}get height(){return 3000}};
 w.URL.createObjectURL=()=>'blob:x';w.URL.revokeObjectURL=()=>{};
 w.HTMLCanvasElement.prototype.getContext=()=>({drawImage(){}});
 w.HTMLCanvasElement.prototype.toBlob=function(cb){cb(new w.Blob(['x'],{type:'image/jpeg'}))};
}});
const w=d.window,doc=w.document;let errs=[];w.addEventListener('error',e=>errs.push(e.message));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const shoot=async()=>{const f=doc.getElementById('file');Object.defineProperty(f,'files',{value:[new w.File(['x'],'r.jpg',{type:'image/jpeg'})],configurable:true});f.dispatchEvent(new w.Event('change'));await sleep(80)};
const h=()=>doc.getElementById('sh')?.textContent;
(async()=>{
 await sleep(200);
 doc.querySelector('[data-go=give]').click();
 doc.querySelector('[data-way=receipt]').click();await sleep(20);await shoot();
 const steps=[];
 for(let k=0;k<8;k++){const t=h();steps.push(t);if(/これで合っていますか/.test(t))break;
  const inp=doc.querySelector('#panel input[type=text], .sheet input[type=text]');if(inp&&!inp.value){inp.value=SHOP;}
  const b=doc.querySelector('[data-i="0"]')||doc.querySelector('.big.go');if(!b)break;b.click();await sleep(60)}
 done({doc,errs,steps,w});
})();});}
const types=doc=>[...doc.querySelectorAll('.citem [data-f=type]')].map(s=>s.value);
(async()=>{
 const r=await run({found:true,shop:SHOP,shop_confidence:.95,shop_guess:null,date:'2026-12-17',items:[
  {name:'可燃 大',type:'kanen',size:'dai',city_clue:'none',price:154,tax:'included',confidence:.9},
  {name:'ペットボトル 大',type:'pet',size:'dai',city_clue:'print',price:176,tax:'included',confidence:.9},
  {name:'プラ 大',type:'pla',size:'dai',city_clue:'none',price:198,tax:'included',confidence:.9},
  {name:'可燃 小',type:'kanen',size:'sho',city_clue:'color',price:52,tax:'included',confidence:.9}]});
 const {doc,errs,steps}=r;
 console.log('steps:',steps.join(' → '));
 assert.ok(/これで合っていますか/.test(steps[steps.length-1]),'確認画面まで行く');
 assert.deepStrictEqual(types(doc),['tmoyasu','pet','pla','kanen'],'市の名前も色の手がかりもない可燃だけ、富里のもやせるに自動で直す');
 const box=doc.getElementById('cCity');
 assert.ok(!box.hidden&&/富里市/.test(box.textContent)&&/3件/.test(box.textContent),'成田の袋が3件ある注意：'+box.textContent);
 assert.ok(doc.querySelectorAll('.citemV.warn').length>=2,'直した袋とプラに⚠️');
 doc.getElementById('cToCity').click();
 assert.deepStrictEqual(types(doc),['tmoyasu','tpet','pla','tmoyasu'],'ボタンでペット・可燃も富里に。プラは行き先がないのでそのまま');
 assert.ok(/1件/.test(box.textContent)&&!doc.getElementById('cToCity'),'残りはプラ1件、直すボタンは消える：'+box.textContent);
 assert.ok(/富里 ?ペットボトル|ペット\s*ボトル/.test(doc.querySelector('[data-open="1"]').textContent),'一覧の表示も変わる');
 // 画面を作り直しても、ボタンで直した内容が残る
 doc.getElementById('panel')._rebuild&&doc.getElementById('panel')._rebuild();
 assert.deepStrictEqual(types(doc),['tmoyasu','tpet','pla','tmoyasu'],'作り直しても直した内容が残る');
 assert.deepStrictEqual(errs,[]);
 // 成田のお店で成田の袋なら、注意は出ない
 const r2=await run({found:true,shop:'コーナン そよら成田ニュータウン店',shop_confidence:.95,date:'2026-12-17',items:[
  {name:'可燃ごみ小',type:'kanen',size:'sho',city_clue:'none',price:52,tax:'included',confidence:.9}]});
 assert.deepStrictEqual(types(r2.doc),['kanen']);
 assert.ok(r2.doc.getElementById('cCity').hidden,'成田×成田は注意なし');
 assert.deepStrictEqual(r2.errs,[]);
 console.log('city_mismatch: OK');process.exit(0);
})().catch(e=>{console.error('NG',e.message);process.exit(1)});
