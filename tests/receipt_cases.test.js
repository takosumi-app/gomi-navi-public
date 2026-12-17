const {JSDOM}=require('jsdom');const fs=require('fs');
function run(resp,label){return new Promise(done=>{
const d=new JSDOM(fs.readFileSync(require('path').join(__dirname,'..','prototype','index.html'),'utf8'),{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){
 let n=0;const s=async()=>({text:'{}'});s.json=async()=>resp[Math.min(n++,resp.length-1)];s.limits=async()=>({images:true});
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
 if(label==='A')console.log('order:',[...doc.querySelectorAll('#pageGive [data-way]')].map(b=>b.textContent.trim().slice(0,8)).join(' / '),'| ctx:',doc.getElementById('ctxLine').textContent);
 doc.querySelector('[data-way=receipt]').click();await sleep(20);await shoot();
 const steps=[];
 for(let k=0;k<6;k++){const t=h();steps.push(t);if(/これで合っていますか/.test(t))break;const b=doc.querySelector('[data-i="0"]');if(!b)break;b.click();await sleep(40);if(/近づけて撮って/.test(h())){doc.querySelector('[data-i="0"]').click();await sleep(20);await shoot();await sleep(60)}}
 console.log(label,'steps:',steps.join(' → '));
 console.log(label,'confirm:',doc.querySelector('.read')?.textContent.replace(/\s+/g,' '));
 console.log(label,'errors:',errs);done();
})();});}
(async()=>{
 // A: AI returns Japanese type/size + string price (the bug)
 await run([{found:true,shop:'コーナン そよら成田ニュータウン店',shop_confidence:.9,shop_guess:'コーナン そよら成田ニュータウン店',date:'2026-12-04',items:[{name:'可燃ごみ小',type:'可燃ごみ',size:'小',price:'52',tax:'included',jan:null,confidence:.85}]}],'A');
 // B: AI unsure → found:false first, then (after re-read) finds it with JAN
 await run([{found:false,too_small:true,reason:'成田市の表記がない'},{found:false,too_small:true},{found:true,shop:'コーナン そよら成田ニュータウン店',shop_confidence:.9,date:'2026-12-04',items:[{name:'可燃ごみ小',type:null,size:null,price:52,tax:'included',jan:'4562292940090',confidence:.5}]}],'B');
 // C: type known, size unknown
 await run([{found:true,shop:'コーナン そよら成田ニュータウン店',shop_confidence:.9,date:'2026-12-04',items:[{name:'可燃ごみ',type:'kanen',size:null,price:52,tax:'included',confidence:.9}]}],'C');
 process.exit(0); // 画面側の定期送信（行動ログ）が動き続けるので、テストが終わったら明示的に終了する
})();
