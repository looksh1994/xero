// The expanded model must give the same answers as the original 20-entity workbook.
const E=require('../src/engine.js'),fs=require('fs'),path=require('path');
const old=JSON.parse(fs.readFileSync(path.join(__dirname,'../make/base-model.json'))),neu=JSON.parse(fs.readFileSync(path.join(__dirname,'../make/model.json')));
const mig=k=>{const m=/^SafeHarbour!([A-Z]+)(\d+)$/.exec(k);return m&&+m[2]>=23?`SafeHarbour!${m[1]}${+m[2]+25}`:k};
let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647,pick=a=>a[Math.floor(rnd()*a.length)];
function random(n,nc){const o={'Setup!B6':'Random','Setup!B9':E.fromD(pick([2025,2026,2027]),0,1),'Setup!B14':'SGD','Setup!B15':'Thousands','Setup!B17':.7,'Setup!B18':1,'Setup!B21':'Yes','Setup!B22':pick(['Yes','No','No']),'Setup!B24':'E02'};
 o['Setup!B10']=E.fromD(E.toD(o['Setup!B9']).getUTCFullYear(),11,31);
 const J=[];for(let r=8;r<=96;r++){const v=neu.s.Rules.c['J'+r];if(v&&v[0]!=='Singapore')J.push(v[0])}const C=['Singapore',...J.slice(0,nc-1)];
 C.forEach((c,i)=>{if(!i)return;const r=8+i;o['Countries!A'+r]=c;o['Countries!B'+r]=pick(['Yes','No']);o['Countries!C'+r]=pick(['Safe harbour','Deduct amount','None','None']);o['Countries!D'+r]=Math.round(rnd()*900)});
 for(let i=0;i<4;i++){o['Scope!'+'BCDE'[i]+7]=2e6;o['Scope!'+'BCDE'[i]+9]=.7}
 const code=i=>'E'+String(i+1).padStart(2,'0');
 for(let i=0;i<n;i++){const r=9+i,c=E.colL(5+i);o['Entities!B'+r]='Entity '+i;o['Entities!C'+r]=i<2?'Singapore':pick(C);o['Entities!D'+r]=i<2?'Constituent entity':pick(['Constituent entity','Constituent entity','Constituent entity','Constituent entity','JV / JV subsidiary','Investment entity','Stateless entity','Excluded entity','SG reverse hybrid','Permanent establishment']);o['Entities!L'+r]=+(.1+rnd()).toFixed(3);
  if(i){const a=Math.floor(rnd()*Math.min(i,12));o['Entities!E'+r]=code(a);o['Entities!F'+r]=pick([1,1,.75,.6,.5]);if(o['Entities!F'+r]<.7&&i>3){const b=(a+1)%i;if(b!==a){o['Entities!G'+r]=code(b);o['Entities!H'+r]=.3}}}
  o[`GloBE_Income!${c}8`]=Math.round(rnd()*1e5);o[`GloBE_Income!${c}9`]=Math.round(rnd()*9e4-1e4);o[`GloBE_Income!${c}11`]=Math.round(rnd()*2e3);o[`Covered_Tax!${c}10`]=Math.round(rnd()*12e3-500);o[`Covered_Tax!${c}27`]=Math.round(rnd()*900);o[`Covered_Tax!${c}34`]=pick([.17,.25,.1]);o['SBIE!D'+(8+i)]=Math.round(rnd()*2e4);o['SBIE!E'+(8+i)]=Math.round(rnd()*3e4);o['SBIE!F'+(8+i)]=Math.round(rnd()*3e4)}
 return o}
const close=(a,b)=>typeof a==='number'&&typeof b==='number'?Math.abs(a-b)<=1e-6*Math.max(1,Math.abs(a)):String(a)===String(b);
function same(over){const A=new E.Book(old),B=new E.Book(neu);for(const k in over)A.over[k]=over[k],B.over[mig(k)]=over[k];let n=0;const bad=[];
 const cmp=(ka,kb)=>{n++;const a=A.val(ka)??'',b=B.val(kb)??'';if(!close(a,b))bad.push([ka,a,kb,b])};
 for(const k in old.names)cmp(old.names[k].replace(/\$/g,''),neu.names[k].replace(/\$/g,''));
 for(const s in neu.blk)for(const[ax,f,st,c0,,]of neu.blk[s]){const of=old.s[s];for(const a in of.c){const[,C,R]=/([A-Z]+)(\d+)/.exec(a);if(s==='Ownership'&&C==='G'||s+a==='EntitiesA2')continue;
   // map an address by the blocks of this sheet, in order
   let r=+R,c=E.colN(C);for(const[x2,f2,s2,k2,n2]of neu.blk[s]){const g=(n2-k2)*s2,last=f2+k2*s2-1;if(x2==='r'&&r>last)r+=g;if(x2==='c'&&c>last)c+=g}
   cmp(s+'!'+a,s+'!'+E.colL(c)+r)}}
 for(const r of Object.keys(old.s.Checks.c))if(r[0]==='C')cmp('Checks!'+r,'Checks!'+r);
 return{n,bad}}
let fail=0;const run=(t,o)=>{const r=same(o);console.log(t,r.n,'cells',r.bad.length,'differences');if(r.bad.length){fail=1;console.log(r.bad.slice(0,8))}};
run('worked example',old.sample);run('blank',{});for(let i=0;i<12;i++)run('random '+i,random(20,15));
const big=random(100,40),B=new E.Book(neu);Object.assign(B.over,big);B.reset();let t=Date.now();const out={};for(const k in B.names)out[k]=B.val(B.names[k]);console.log('100 entities:',Date.now()-t,'ms',out.DTT_SGD,out.MTT_SGD,out.All_OK);
t=Date.now();let err=0;const all={};for(const k in B.c){const v=B.val(k);if(typeof v==='string'&&/^#/.test(v)){if(err++<5)console.log(k,v)}all[k]=v}console.log('every cell',Date.now()-t,'ms, error cells',err);
if(err)fail=1;if(process.argv[2])fs.writeFileSync(process.argv[2],JSON.stringify({over:big,all}));process.exit(fail)
