'use strict';
/* ========== model, clients, saving, undo ========== */
const{Book,colL,colN,dstr,fromD,toD,rnd}=Engine;
const u8=b=>{const s=atob(b),a=new Uint8Array(s.length);for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);return a};
const M=JSON.parse(fflate.strFromU8(fflate.gunzipSync(u8(MODEL)))),B=new Book(M);
const KEY='sg-pillar-two-v2',OLDKEY='sg-pillar-two-v1',NE=M.lim.e,NC=M.lim.c;
const $=s=>document.querySelector(s),esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const R=(a,b)=>Array.from({length:Math.max(0,b-a+1)},(_,i)=>a+i);
/* first line of a repeating block, its lines, and the total line under it */
const bs=(s,i=0)=>M.blk[s][i][1],blk=(s,i=0)=>R(bs(s,i),bs(s,i)+M.blk[s][i][4]-1),foot=(s,i=0)=>bs(s,i)+M.blk[s][i][4];
const V=k=>{const v=B.val(k);return v==null?'':v},Nn=k=>{const v=B.val(k);return typeof v==='number'?v:0},nm=n=>V(B.names[n]);
const newMeta=()=>({firm:'',status:'Draft',version:'1.0',notes:'',logo:'',lw:0,lh:0,off:{src:1},src:{},sign:{},log:[],hide:{},all:0,prior:null,last:'setup'});
let meta=newMeta(),idx={cur:'',user:'',list:[]},page='home',vis={e:3,c:3},flt={q:'',c:'',p:0},U=[],RD=[],errs=new Map(),hints=new Map(),report=null,saveOK=true,cellK=null,editsSince=0;
/* ---------- formats */
const grp=(x,d=0)=>x.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
function fmt(v,nf){if(v==null||v==='')return'';if(typeof v!=='number')return String(v);const z=/;"(.*)"$/.exec(nf);
 if(nf==='dd mmm yyyy')return dstr(v);
 if(nf.includes('%')){const d=nf.startsWith('0.0000')?4:2;if(z&&v===0)return z[1];const s=rnd(Math.abs(v)*100,d).toFixed(d)+'%';return v<0?'('+s+')':s}
 if(nf.startsWith('0.0000')){return v===0?'-':v.toFixed(4)}
 if(nf.startsWith('#,##0')){const d=nf.startsWith('#,##0.00')?2:0,r=rnd(Math.abs(v),d);if(r===0&&z)return z[1];const s=grp(r,d);return v<0&&r?(nf.includes('(')?'('+s+')':'-'+s):s}
 return String(+v.toPrecision(12))}
const AMT='#,##0;(#,##0);"-"',NIL='#,##0;(#,##0);"Nil"',isNum=o=>o.nf!=='General',isDate=o=>o.nf==='dd mmm yyyy';
const fmtIn=(v,nf)=>typeof v!=='number'?v:nf.includes('%')?rnd(v*100,6)+'%':nf.startsWith('0.0000')?String(v):v<0?'-'+grp(-v,Number.isInteger(v)?0:2):grp(v,Number.isInteger(v)?0:2);
const show=k=>{const o=B.c[k];return fmt(V(k),o?o.nf:'General')};
/* ---------- entities and countries */
const code=i=>'E'+String(i+1).padStart(2,'0'),used=(col,a,n)=>{let m=0;for(let i=0;i<n;i++)if(V(col+(a+i))!=='')m=i+1;return m};
const nE=()=>used('Entities!B',9,NE),nC=()=>used('Countries!A',8,NC),act=()=>R(0,nE()-1).filter(i=>V('Entities!B'+(9+i))!=='');
const eName=i=>V('Entities!B'+(9+i)),eCty=i=>V('Entities!C'+(9+i)),cRow=()=>R(8,7+nC());
const JL=R(8,96).map(r=>B.c['Rules!J'+r].v),ALIAS={uk:'United Kingdom',gb:'United Kingdom','great britain':'United Kingdom',england:'United Kingdom',us:'United States',usa:'United States','united states of america':'United States',uae:'United Arab Emirates',prc:'China','mainland china':'China',"people's republic of china":'China','south korea':'Korea','republic of korea':'Korea',sg:'Singapore','viet nam':'Vietnam',hk:'Hong Kong','hong kong sar':'Hong Kong',macao:'Macau',bvi:'British Virgin Islands',czechia:'Czech Republic',holland:'Netherlands','the netherlands':'Netherlands',türkiye:'Turkey',turkiye:'Turkey',ksa:'Saudi Arabia','brunei darussalam':'Brunei'};
const country=t=>{const x=String(t).trim(),l=x.toLowerCase();return JL.find(c=>c.toLowerCase()===l)||ALIAS[l]||cRow().map(r=>V('Countries!A'+r)).find(c=>c.toLowerCase()===l)||null};
function addCountry(n){if(cRow().some(r=>V('Countries!A'+r)===n))return true;const r=8+nC();if(r>=8+NC)return false;B.over['Countries!A'+r]=n;B.reset();return true}
/* ---------- choices for a cell */
const DV={};for(const s in M.s)for(const[rg,f]of M.s[s].dv)for(const part of rg.split(' ')){const[a,b]=part.split(':'),x=/([A-Z]+)(\d+)/.exec(a),y=/([A-Z]+)(\d+)/.exec(b||a);for(let r=+x[2];r<=+y[2];r++)for(let c=colN(x[1]);c<=colN(y[1]);c++)DV[s+'!'+colL(c)+r]=[f,s]}
const entOpts=(skip=-1)=>act().filter(i=>i!==skip).map(i=>[code(i),code(i)+' '+eName(i)]);
const isOwner=k=>/^Entities![EG]\d+$/.test(k),isCty=k=>/^Entities!C\d+$/.test(k),isCtyA=k=>/^Countries!A\d+$/.test(k);
function opts(k){const d=DV[k];if(!d)return null;if(isOwner(k))return entOpts(+/\d+$/.exec(k)[0]-9);if(k.endsWith('!'+B.names.DFE.split('!')[1])&&k.startsWith('Setup!'))return entOpts().filter(x=>eCty(+x[0].slice(1)-1)==='Singapore');
 if(isCtyA(k))return null;if(isCty(k))return cRow().map(r=>V('Countries!A'+r)).filter(Boolean).map(x=>[x,x]);
 if(d[0][0]==='"')return d[0].slice(1,-1).split(',').map(x=>[x,x]);const[s,r]=d[0].includes('!')?d[0].split('!'):[d[1],d[0]],q=r.replace(/\$/g,'').split(':');return B.range(s,q[0],q[1]).flat.filter(x=>x).map(x=>[x,x])}
/* ---------- reading what people type */
function parseDate(t){let m=/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t),y,mo,d;const MN=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
 if(m)[y,mo,d]=[+m[1],+m[2],+m[3]];else if(m=/^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})$/.exec(t))[d,mo,y]=[+m[1],+m[2],+m[3]];else if(m=/^(\d{1,2})[-/. ]([a-z]{3,9})[-/., ]+(\d{2}|\d{4})$/i.exec(t))[d,mo,y]=[+m[1],MN.indexOf(m[2].slice(0,3).toLowerCase())+1,+m[3]];else if(m=/^([a-z]{3,9}) (\d{1,2}),? (\d{4})$/i.exec(t))[mo,d,y]=[MN.indexOf(m[1].slice(0,3).toLowerCase())+1,+m[2],+m[3]];
 else if(/^[2-7]\d{4}$/.test(t))return+t;else return null;
 if(y<100)y+=2000;const n=fromD(y,mo-1,d),b=toD(n);return b.getUTCMonth()===mo-1&&b.getUTCDate()===d&&mo>0?n:null}
function parse(k,t){const o=B.c[k];t=String(t).trim();if(t==='')return{v:null};
 if(isDate(o)){const v=parseDate(t);return v==null?{e:'Not a date. Use day/month/year, for example 31/12/2026'}:{v}}
 if(isNum(o)){let x=t.replace(/\s/g,'').replace(/^(S\$|US\$|\$|€|£)/,''),neg=/^\(.*\)$/.test(x);if(neg)x=x.slice(1,-1);if(/^[-−–]$/.test(x))return{v:null};x=x.replace(/^[−–]/,'-');const pc=x.endsWith('%');if(pc)x=x.slice(0,-1);
  if(!/^-?(\d+|\d{1,3}(,\d{2,3})*,\d{3})?(\.\d+)?(e[+-]?\d+)?$/i.test(x)||!/\d/.test(x))return{e:/,\d{1,2}$|\..*,/.test(x)?'Use a comma for thousands and a dot for decimals, for example 1,234.56':'Enter a number'};
  x=+x.replace(/,/g,'');if(neg)x=-x;
  if(o.nf.includes('%')){const raw=x,frac=!pc&&x>0&&x<=1;x=+(frac?x:x/100).toPrecision(14);if(/^Entities![FH]/.test(k)&&(x<0||x>1))return{e:'Enter 0% to 100%'};return frac?{v:x,h:{m:`Read as ${rnd(x*100,6)}%.`,b:`Use ${raw}%`,v:+(raw/100).toPrecision(14)}}:{v:x}}
  if(/^Entities!L/.test(k)&&x<=0)return{e:'The rate must be above 0'};return{v:x}}
 if(isCty(k)){const c=country(t);return c?{v:c,add:c}:{e:`"${t}" is not in the country list. Add it on Countries first`}}
 if(isCtyA(k)){const c=country(t)||t,r=+/\d+$/.exec(k)[0];if(cRow().some(q=>q!==r&&V('Countries!A'+q)===c))return{e:c+' is already in your list'};return{v:c,...(JL.includes(c)?{}:{h:{m:'Not in the standard list. Check the spelling.'}})}}
 const op=opts(k);if(op){const l=t.toLowerCase(),h=op.find(x=>x[0].toLowerCase()===l)||(isOwner(k)?act().filter(i=>eName(i).toLowerCase()===l).map(i=>[code(i)])[0]:null)||(/^(y|n)$/.test(l)?op.find(x=>x[0][0].toLowerCase()===l):null);if(!h)return{e:isOwner(k)?`"${t}" is not an entity in your list`:`"${t}" is not one of the choices: ${op.slice(0,4).map(x=>x[0]).join(', ')}`};
  if(isOwner(k)&&h[0]===code(+/\d+$/.exec(k)[0]-9))return{e:'An entity cannot own itself'};return{v:h[0]}}
 return{v:t.slice(0,2000)}}
/* ---------- names for cells */
const SHEETP={Setup:'setup',Countries:'countries',Entities:'entities',Scope:'scope',GloBE_Income:'income',Covered_Tax:'tax',SBIE:'sbie',SafeHarbour:'sh',Filing:'filing',Rules:'rules',TopUp:'top',DTT:'dtt',MTT:'mtt'};
const split=k=>{const[s,a]=k.split('!'),m=/([A-Z]+)(\d+)/.exec(a);return{s,c:m[1],r:+m[2]}};
function label(k){const{s,c,r}=split(k);if(s==='GloBE_Income'||s==='Covered_Tax'){const i=colN(c)-5;return`${code(i)} ${eName(i)}: ${V(s+'!A'+r)}`}
 if(s==='Setup')return V('Setup!A'+r);if(s==='Entities')return`${V('Entities!A'+r)} ${V('Entities!B'+r)}: ${V('Entities!'+c+'8')}`;if(s==='SBIE')return`${V('SBIE!A'+r)} ${V('SBIE!B'+r)}: ${V('SBIE!'+c+'7')}`;
 if(s==='Scope')return`${V('Scope!A'+r)}: ${V('Scope!'+c+'6')}`;if(s==='Countries')return`${V('Countries!A'+r)||'Line '+(r-7)}: ${V('Countries!'+c+'7')}`;
 if(s==='SafeHarbour')return`${V('SafeHarbour!A'+r)}: ${V('SafeHarbour!'+c+(r<bs('SafeHarbour',1)-1?7:bs('SafeHarbour',1)-1))}`;
 if(s==='Filing')return`${V('Filing!A'+r)}: ${V('Filing!'+c+(r<15?6:24))}`;if(s==='Rules')return`${V('Rules!A'+r)}: ${r<20?V('Rules!'+c+'7'):'Value'}`;return k}
const help=k=>{const{s,r}=split(k);return s==='GloBE_Income'||s==='Covered_Tax'?[V(s+'!D'+r),V(s+'!B'+r)].filter(Boolean).join(' · '):s==='Setup'?FIX(V('Setup!C'+r)):''};
/* ---------- saving: one record per client, plus kept versions */
const ls={get(k){try{return JSON.parse(localStorage.getItem(KEY+k)||'null')}catch(e){return null}},set(k,v){try{localStorage.setItem(KEY+k,JSON.stringify(v));return true}catch(e){return false}},del(k){try{localStorage.removeItem(KEY+k)}catch(e){}}};
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,6);
function store(){const e=idx.list.find(x=>x.id===idx.cur);if(e){e.name=nm('Group')||'Unnamed client';e.fy=nm('FY_End')||0;e.at=Date.now()}
 let ok=ls.set(':c:'+idx.cur,{over:B.over,meta});while(!ok){const h=idx.list.map(x=>[x.id,ls.get(':h:'+x.id)]).filter(x=>x[1]&&x[1].length).sort((a,b)=>b[1].length-a[1].length)[0];if(!h)break;h[1].length>1?ls.set(':h:'+h[0],h[1].slice(0,Math.floor(h[1].length/2))):ls.del(':h:'+h[0]);ok=ls.set(':c:'+idx.cur,{over:B.over,meta})}
 ok=ls.set(':i',idx)&&ok;if(ok!==saveOK){saveOK=ok;banner()}}
function banner(){$('#warn').hidden=saveOK;$('#warn').textContent='This browser is not saving your work. Use Save a copy on Home before you close the page.'}
function keep(lbl){if(!Object.keys(B.over).length)return;const h=ls.get(':h:'+idx.cur)||[],{logo,log,...m}=meta,o=JSON.stringify(B.over);if(h[0]&&JSON.stringify(h[0].over)===o)return;h.unshift({at:Date.now(),label:lbl,over:B.over,meta:m});let n=Math.min(10,h.length);while(n&&!ls.set(':h:'+idx.cur,h.slice(0,n)))n--;editsSince=0}
/* ---------- what may be loaded from a file */
const mig=k=>{const m=/^SafeHarbour!([A-Z]+)(\d+)$/.exec(k);return m&&+m[2]>=23?`SafeHarbour!${m[1]}${+m[2]+NC-15}`:k};
const LOGO=/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/,str=(x,n=5000)=>typeof x==='string'?x.slice(0,n):'',obj=x=>x&&typeof x==='object'&&!Array.isArray(x)?x:{};
function cleanOver(o,old){const r={};for(let k in obj(o)){const v=o[k];if(old)k=mig(k);const c=B.inp[k];if(!c||v==null||v==='')continue;if(isNum(c)?typeof v!=='number'||!isFinite(v):typeof v!=='string')continue;r[k]=isNum(c)?v:str(v)}return r}
function cleanMeta(m){const n=newMeta();m=obj(m);for(const k of['firm','notes','version'])if(typeof m[k]==='string')n[k]=str(m[k],20000);n.status=m.status==='Final'?'Final':'Draft';if(typeof m.logo==='string'&&LOGO.test(m.logo)&&m.lw>0&&m.lh>0){n.logo=m.logo;n.lw=+m.lw;n.lh=+m.lh}
 if(m.off){n.off={};for(const k in obj(m.off))if(/^\w{1,8}$/.test(k))n.off[k]=1;if(!('src'in obj(m.src0))&&!m.src)n.off.src=1}for(const k in obj(m.src))if(B.inp[k])n.src[k]=str(m.src[k],500);for(const k in obj(m.hide))if(/^\w{1,8}$/.test(k))n.hide[k]=1;n.all=m.all?1:0;
 for(const k of['p','r']){const s=obj(obj(m.sign)[k]);if(s.n)n.sign[k]={n:str(s.n,80),d:+s.d||0,h:str(s.h,20)}}
 if(Array.isArray(m.log))n.log=m.log.slice(-3000).filter(x=>x&&typeof x==='object').map(x=>({t:+x.t||0,u:str(x.u,60),k:str(x.k,40),l:str(x.l,200),a:str(x.a,200),b:str(x.b,200)}));
 const p=obj(m.prior);if(Array.isArray(p.rows))n.prior={fy:+p.fy||0,dtt:+p.dtt||0,mtt:+p.mtt||0,rows:p.rows.slice(0,NE).map(x=>({g:str(x.g,120),e:+x.e||0,i:+x.i||0,t:+x.t||0}))};if(typeof m.last==='string'&&/^\w{1,9}$/.test(m.last))n.last=m.last;return n}
function adopt(over,m){B.over=over;B.reset();meta=m;vis={e:3,c:3};flt={q:'',c:'',p:0};U=[];RD=[];errs.clear();hints.clear();report=null;cellK=null}
function newClient(over={},m){if(idx.cur)store();const id=uid();if(!m){m=newMeta();m.firm=meta.firm;m.logo=meta.logo;m.lw=meta.lw;m.lh=meta.lh}idx.list.push({id,name:'',fy:0,at:Date.now()});idx.cur=id;adopt(over,m);store()}
function openClient(id){store();const d=ls.get(':c:'+id);if(!d)return toast('That client could not be opened');idx.cur=id;adopt(cleanOver(d.over),cleanMeta(d.meta));ls.set(':i',idx)}
/* ---------- every change goes through edit(), so it can be undone and logged */
const snap=()=>({o:{...B.over},s:{...meta.src}}),put=(k,v)=>{const o=B.c[k];if(v==null||v===''||(!o.src&&v===o.v))delete B.over[k];else B.over[k]=v};
const hash=()=>{let h=5381;for(const k of Object.keys(B.over).sort()){const t=k+'='+B.over[k]+';';for(let i=0;i<t.length;i++)h=(h*33^t.charCodeAt(i))>>>0}return h.toString(36)};
const vtxt=(k,v)=>v===undefined?'':fmt(v,B.c[k].nf);
function edit(lbl,fn){const b=snap(),r=fn();B.reset();if(r===false){B.over=b.o;meta.src=b.s;B.reset();return false}
 const ks=[...new Set([...Object.keys(b.o),...Object.keys(B.over)])].filter(k=>b.o[k]!==B.over[k]),src=JSON.stringify(b.s)!==JSON.stringify(meta.src);if(!ks.length&&!src)return true;
 U.push(b);if(U.length>100)U.shift();RD=[];logIt(lbl,ks,b.o);store();if(++editsSince>=40)keep('Automatic');return true}
function logIt(lbl,ks,old){const t=Date.now(),u=idx.user;if(ks.length>60)meta.log.push({t,u,k:'',l:lbl,a:'',b:ks.length+' cells changed'});else for(const k of ks)meta.log.push({t,u,k,l:label(k).slice(0,200),a:vtxt(k,old[k]).slice(0,200),b:vtxt(k,B.over[k]).slice(0,200)});if(meta.log.length>3000)meta.log.splice(0,meta.log.length-3000)}
function step(from,to,w){if(!from.length)return toast('Nothing to '+w.toLowerCase());const b=snap(),x=from.pop();to.push(b);B.over=x.o;meta.src=x.s;B.reset();errs.clear();hints.clear();const ks=[...new Set([...Object.keys(b.o),...Object.keys(x.o)])].filter(k=>b.o[k]!==x.o[k]);logIt(w,ks,b.o);store();render(1);toast(w==='Undo'?'Undone':'Redone')}
/* ---------- moving lines: entities and countries */
const LINES={e:[],c:[]};for(const s in M.blk)for(const[a,f,,,n,kd]of M.blk[s])if(LINES[kd])for(const k in B.inp){if(!k.startsWith(s+'!'))continue;const q=split(k),p=a==='r'?q.r:colN(q.c);if(p<f||p>=f+n)continue;(LINES[kd][p-f]??={})[s+'|'+f+'|'+(a==='r'?q.c:q.r)]=k}
function permute(kd,order){const L=LINES[kd],o0=B.over,s0=meta.src,o={...o0},s={...s0},e0=new Map(errs);for(const l of L)for(const x in l){delete o[l[x]];delete s[l[x]];errs.delete(l[x])}hints.clear();
 const to={};order.forEach((old,i)=>{if(old<0)return;to[old]=i;for(const x in L[old]){const a=L[old][x],b=L[i][x];if(!b)continue;if(a in o0)o[b]=o0[a];if(a in s0)s[b]=s0[a];if(e0.has(a))errs.set(b,e0.get(a))}});
 if(kd==='e'){const mv=c=>{const j=to[+c.slice(1)-1];return j===undefined?undefined:code(j)};for(let r=9;r<9+NE;r++)for(const[c,p]of['EF','GH']){const k='Entities!'+c+r;if(!(k in o))continue;const v=mv(o[k]);if(v===undefined){delete o[k];delete o['Entities!'+p+r]}else o[k]=v}
  const k=B.names.DFE;if(o[k]){const v=mv(o[k]);if(v===undefined)delete o[k];else o[k]=v}}
 B.over=o;meta.src=s;B.reset()}
const owners=i=>['E','G'].map(c=>V('Entities!'+c+(9+i))).filter(Boolean).map(c=>+c.slice(1)-1).filter(j=>j!==i&&eName(j)!=='');
const inOrder=()=>act().every(i=>owners(i).every(j=>j<i));
/* put every owner above what it owns, changing as little as possible */
function sortOwners(){if(inOrder())return true;const n=nE(),out=[],seen=new Map(),place=i=>{if(seen.get(i)===1)return false;if(seen.get(i))return true;seen.set(i,1);for(const j of owners(i))if(!place(j))return false;seen.set(i,2);out.push(i);return true};for(const i of R(0,n-1))if(!place(i))return false;
 if(out[0]!==0)return false;permute('e',[...out,...R(n,NE-1)]);return'moved'}
const swap=(n,a,b)=>{const o=R(0,n-1),x=o.splice(a,1)[0];o.splice(b,0,x);return o};
const moveEnt=(a,b)=>{if(a<1||b<1||b>=nE())return toast('E01 is always the ultimate parent');const r=edit('Moved '+eName(a),()=>{permute('e',swap(NE,a,b));if(!inOrder()){toast('An owner must stay above the entities it owns');return false}});if(r)toast('Moved. Codes and owner links were updated');return r};
const insEnt=(i,n=1)=>{if(nE()+n>NE)return toast(`${NE} entities is the maximum`);return edit('Inserted a line at '+code(i),()=>{permute('e',[...R(0,i-1),...R(1,n).map(()=>-1),...R(i,NE-1-n)]);vis.e=Math.max(vis.e,nE(),i+n)})};
const delEnt=i=>edit('Deleted '+code(i)+' '+eName(i),()=>{permute('e',[...R(0,i-1),...R(i+1,NE-1),-1]);vis.e=Math.max(3,vis.e-1)});
const delCty=i=>edit('Deleted '+V('Countries!A'+(8+i)),()=>{permute('c',[...R(0,i-1),...R(i+1,NC-1),-1]);vis.c=Math.max(3,vis.c-1)});
/* ---------- typing and pasting */
function enter(k,t){const p=parse(k,t);hints.delete(k);if(p.e){errs.set(k,{raw:String(t),m:p.e});return false}errs.delete(k);let moved;
 const ok=edit(label(k),()=>{if(p.add&&!addCountry(p.add)){errs.set(k,{raw:String(t),m:`${NC} countries is the maximum`});return false}put(k,p.v);B.reset();if(isOwner(k)&&p.v){moved=sortOwners();if(!moved){errs.set(k,{raw:String(t),m:'This makes a loop: that entity is already owned by this one'});return false}}});
 if(ok&&p.h)hints.set(k,p.h);if(moved==='moved')toast('Moved the owner above the entity it owns. Codes were updated');return ok}
/* the lines and columns a paste can run over, starting from one cell */
function gridOf(k){const{s,c,r}=split(k);if(s==='Entities')return{r:flt.q||flt.c?fAct().map(i=>9+i):R(9,8+NE),c:eCols()};if(s==='Countries')return{r:blk(s),c:[...'ABCDEFG']};if(s==='SBIE')return{r:fAct().map(i=>8+i),c:[...'DEF']};
 if(s==='SafeHarbour')return r<bs(s,1)-1?{r:cRow(),c:[...'BCDEFGH']}:{r:cRow().map(x=>x-8+bs(s,1)),c:[...'BCDEFGHIJKLM']};
 if(s==='GloBE_Income'||s==='Covered_Tax')return{r:lineRows(s).filter(x=>B.c[s+'!E'+x]),c:fAct().map(i=>colL(5+i))};
 return{r:R(r,r+60),c:R(colN(c),colN(c)+12).map(colL)}}
function paste(k,text){const g=gridOf(k),{s,c,r}=split(k),r0=g.r.indexOf(r),c0=g.c.indexOf(c),lines=text.replace(/\r/g,'').replace(/\n$/,'').split('\n').map(l=>l.split('\t'));let n=0,fr=0;const bad=[];let wait=[];
 const ok=edit('Pasted from '+label(k),()=>{lines.forEach((l,dy)=>l.forEach((t,dx)=>{const R1=g.r[r0+dy],C1=g.c[c0+dx],x=t.trim();if(R1===undefined||C1===undefined){if(x)bad.push([`Line ${dy+1}, column ${dx+1}`,x,R1===undefined&&s==='Entities'?`Past the limit of ${NE} entities`:'Outside the table']);return}
   const q=s+'!'+C1+R1;if(!B.inp[q]){if(x)bad.push([label(q)||q,x,'This cell is calculated']);return}wait.push([q,t])}));
  for(let pass=0;pass<2;pass++){const again=[];for(const[q,t]of wait){const p=parse(q,t);if(p.e){again.push([q,t,p.e]);continue}if(p.add&&!addCountry(p.add)){again.push([q,t,'Too many countries']);continue}put(q,p.v);errs.delete(q);if(p.h&&p.h.b){hints.set(q,p.h);fr++}n++;if(/^Entities![BCEG]|^Countries!A/.test(q))B.reset()}B.reset();wait=again;if(!again.length)break}
  for(const[q,t,e]of wait){bad.push([label(q),t,e]);errs.set(q,{raw:t,m:e})}
  if(s==='Entities'){vis.e=Math.max(vis.e,nE());if(!sortOwners()){toast('Nothing pasted: the owners form a loop');return false}}if(s==='Countries')vis.c=Math.max(vis.c,nC())});
 if(ok===false)return;report={t:`${n} cell${n===1?'':'s'} pasted${bad.length?`, ${bad.length} not used`:''}.`+(fr?` ${fr} percentage${fr>1?'s were':' was'} read as a fraction, for example 0.8 as 80%.`:''),rows:bad}}
