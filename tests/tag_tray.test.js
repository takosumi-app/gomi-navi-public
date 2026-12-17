const {JSDOM}=require('jsdom');const fs=require('fs');
const d=new JSDOM(fs.readFileSync(require('path').join(__dirname,'..','prototype','index.html'),'utf8'),{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){
 w.claude={use:async()=>null};w.scrollTo=()=>{};
 w.Image=class{set src(v){setTimeout(()=>this.onload&&this.onload(),0)};get width(){return 1000}get height(){return 3000}};
 w.URL.createObjectURL=()=>'blob:x';w.URL.revokeObjectURL=()=>{};
 w.HTMLCanvasElement.prototype.getContext=()=>({drawImage(){}});
 w.HTMLCanvasElement.prototype.toBlob=function(cb){cb(new w.Blob(['x'],{type:'image/jpeg'}))};
}});
const w=d.window,doc=w.document;let errs=[];w.addEventListener('error',e=>errs.push(e.message));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const shoot=async()=>{const f=doc.getElementById('file');Object.defineProperty(f,'files',{value:[new w.File(['x'],'r.jpg',{type:'image/jpeg'})],configurable:true});f.dispatchEvent(new w.Event('change'));await sleep(80)};
const h=()=>doc.getElementById('sh')?.textContent;const txt=()=>doc.querySelector('.panel').textContent.replace(/\s+/g,' ');
(async()=>{
 await sleep(200);
 doc.querySelector('[data-go=give]').click();
 doc.querySelector('[data-way=photo]').click();await sleep(20);
 console.log('1:',h());
 doc.querySelector('[data-i="0"]').click();await sleep(30);
 console.log('1b:',h());doc.getElementById('tgOpen').click();await sleep(20);await shoot();
 console.log('2:',txt().slice(0,160));
 // 読み取れたら、写っているかの画面は出さずに次へ進む（2026-12-13）
 if(doc.getElementById('tgo'))throw new Error('写っているかの画面が出ている');
 console.log('4:',h());
 if(doc.querySelector('[data-i="0"]')){doc.querySelector('[data-i="0"]').click();await sleep(40)}
 console.log('5:',h(),'|',doc.querySelector('.read')?.textContent.replace(/\s+/g,' '));
 console.log('errors:',errs);process.exit(errs.length?1:0);
})();
