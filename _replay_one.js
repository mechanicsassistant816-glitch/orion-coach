const fs=require('fs'), path=require('path');
let SRC=fs.readFileSync('coach_v8.js','utf8'); if(SRC.charCodeAt(0)===0xFEFF)SRC=SRC.slice(1); SRC=SRC.replace(/\r\n/g,'\n');
const noop=()=>{}; const fakeEl=()=>({style:{},className:'',id:'',children:[],parentNode:null,appendChild:noop,remove:noop,setAttribute:noop,getAttribute:()=>null,addEventListener:noop,removeEventListener:noop,contains:()=>false,getElementsByTagName:()=>[],querySelector:()=>null,getBoundingClientRect:()=>({left:0,top:0,width:800,height:600}),textContent:'',title:'',innerHTML:'',offsetWidth:0,offsetHeight:0});
const store={};
const win={localStorage:{getItem:k=>(k in store?store[k]:null),setItem:(k,v)=>{store[k]=String(v);},removeItem:k=>{delete store[k];}},
 document:{getElementById:()=>null,createElement:fakeEl,body:fakeEl(),head:fakeEl(),documentElement:fakeEl(),addEventListener:noop,removeEventListener:noop,getElementsByTagName:()=>[],querySelector:()=>null,querySelectorAll:()=>[]},
 requestAnimationFrame:()=>1,cancelAnimationFrame:noop,addEventListener:noop,removeEventListener:noop,location:{href:'http://x/',search:'',hash:''},frames:[],innerWidth:800,innerHeight:600,devicePixelRatio:2,setTimeout,clearTimeout,setInterval,clearInterval,console,performance:{now:()=>Date.now()}};
win.window=win;win.top=win;win.parent=win;win.self=win;
const sb={window:win,self:win,top:win,document:win.document,atob:s=>Buffer.from(s,'base64').toString('binary'),requestAnimationFrame:win.requestAnimationFrame,cancelAnimationFrame:noop,setInterval,clearInterval,setTimeout,clearTimeout,console,navigator:{userAgent:'replay'},location:win.location,performance:win.performance,devicePixelRatio:2};
const api=new Function(...Object.keys(sb),SRC+'\n;return window.__orionBoot;')(...Object.values(sb));
const file=process.argv[2];
const rows=fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(JSON.parse);
const cps=rows.filter(r=>r.payload&&r.payload.balance!=null&&r.payload.shots!=null)
  .map(r=>({balance:+r.payload.balance,spent:+r.payload.spentSession||0,paid:+r.payload.paidSession||0,shots:+r.payload.shots,kills:+r.payload.kills||0,bet:+r.payload.betNow||1,durMs:+r.payload.durMs||0,tierMe:r.payload.tierMe}));
const out=api.replay(cps);
console.log('=== '+path.basename(file)+'  samples='+cps.length+' ===');
for(const s of out.steps){
  console.log(`  i=${String(s.i).padStart(2)} bal=${String(s.balance).padStart(5)} shots=${String(s.shots).padStart(5)} bet=${String(s.bet).padStart(3)} tp=${s.takeProfit?s.takeProfit.pct+'%':'-'} ratchet=${s.ratchet?s.ratchet.gain+'/'+s.ratchet.gaveBack+(s.ratchet.armed?'A':''):'-'} -> ${s.verdict}`);
}
