/* Small spreadsheet engine: runs the workbook's own formulas */
const Engine=(()=>{
class XErr extends Error{}
const E=m=>{throw new XErr(m||'#VALUE!')};
const colN=s=>{let n=0;for(const c of s)n=n*26+c.charCodeAt(0)-64;return n};
const colL=n=>{let s='';while(n>0){const r=(n-1)%26;s=String.fromCharCode(65+r)+s;n=(n-1-r)/26}return s};
class Arr{constructor(r){this.r=r}get flat(){return this._f||(this._f=[].concat(...this.r))}}
const TOK=/\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?)|"((?:[^"]|"")*)"|((?:'[^']+'|[A-Za-z_][\w.]*)!)?(\$?[A-Z]{1,3}\$?\d+)(?::(\$?[A-Z]{1,3}\$?\d+))?(?![\w(])|([A-Za-z_][\w.]*)|(<=|>=|<>|[-+*\/&=<>(),%^]))/y;
function lex(s){const o=[];TOK.lastIndex=0;while(TOK.lastIndex<s.length){const p=TOK.lastIndex,m=TOK.exec(s);if(!m){if(!s.slice(p).trim())break;throw Error('lex '+s.slice(p,p+20))}
 if(m[1]!=null)o.push({t:'n',v:+m[1]});else if(m[2]!=null)o.push({t:'s',v:m[2].replace(/""/g,'"')});else if(m[4])o.push({t:'r',s:m[3]?m[3].slice(0,-1).replace(/'/g,''):null,a:m[4].replace(/\$/g,''),b:m[5]?m[5].replace(/\$/g,''):null});else if(m[6])o.push({t:'i',v:m[6]});else o.push({t:'o',v:m[7]})}return o}
const num=v=>{if(v==null)return 0;if(typeof v==='number')return v;if(typeof v==='boolean')return+v;if(typeof v==='string'&&v.trim()!==''&&!isNaN(v))return+v;E()};
const txt=v=>v==null?'':v===true?'TRUE':v===false?'FALSE':typeof v==='number'?String(+v.toPrecision(15)):v;
const bool=v=>{if(v==null)return false;if(typeof v==='string'){if(/^true$/i.test(v))return true;if(/^false$/i.test(v))return false;E()}return!!v};
const rank=v=>typeof v==='number'?0:typeof v==='string'?1:2;
function cmp(a,b){if(a==null&&b==null)return 0;if(a==null)a=typeof b==='string'?'':typeof b==='boolean'?false:0;if(b==null)b=typeof a==='string'?'':typeof a==='boolean'?false:0;const x=rank(a),y=rank(b);if(x!==y)return x-y;if(x===1){a=a.toLowerCase();b=b.toLowerCase()}return a<b?-1:a>b?1:0}
const OPS={'+':(a,b)=>num(a)+num(b),'-':(a,b)=>num(a)-num(b),'*':(a,b)=>num(a)*num(b),'/':(a,b)=>{b=num(b);if(!b)E('#DIV/0!');return num(a)/b},'&':(a,b)=>txt(a)+txt(b),'^':(a,b)=>num(a)**num(b),
'=':(a,b)=>cmp(a,b)===0,'<>':(a,b)=>cmp(a,b)!==0,'<':(a,b)=>cmp(a,b)<0,'>':(a,b)=>cmp(a,b)>0,'<=':(a,b)=>cmp(a,b)<=0,'>=':(a,b)=>cmp(a,b)>=0};
function lift(f,a,b){const A=a instanceof Arr,B=b instanceof Arr;if(!A&&!B)return f(a,b);const R=A?a.r:b.r;return new Arr(R.map((row,i)=>row.map((_,j)=>f(A?a.r[i][j]:a,B?b.r[i][j]:b))))}
const one=v=>v instanceof Arr?v.r[0][0]:v;
const nums=as=>{const o=[];for(const a of as){if(a instanceof Arr){for(const v of a.flat)if(typeof v==='number')o.push(v)}else o.push(num(a))}return o};
function crit(c){if(c==null)c='';if(typeof c!=='string')return v=>typeof v===typeof c&&v===c;let m=/^(<=|>=|<>|<|>|=)?(.*)$/s.exec(c),op=m[1]||'=',x=m[2];if(x!==''&&!isNaN(x)){x=+x;return v=>typeof v==='number'?OPS[op](v,x):op==='<>'}
 if(op==='<>')return x===''?v=>v!=null&&v!=='':v=>cmp(v==null?'':v,x)!==0;if(op!=='=')return v=>typeof v==='string'&&OPS[op](v,x);if(x==='')return v=>v==null||v==='';
 if(x==='?*')return v=>typeof v==='string'&&v.length>0;x=x.toLowerCase();return v=>typeof v==='string'&&v.toLowerCase()===x}
const mask=(p)=>{const n=p[0].flat.length,k=Array(n).fill(true);for(let i=0;i<p.length;i+=2){const f=crit(one(p[i+1])),a=p[i].flat;for(let j=0;j<n;j++)if(k[j]&&!f(a[j]))k[j]=false}return k};
const D0=Date.UTC(1899,11,30),toD=s=>new Date(D0+Math.floor(num(s))*864e5),fromD=(y,m,d)=>Math.round((Date.UTC(y,m,d)-D0)/864e5);
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],p2=n=>String(n).padStart(2,'0');
const dstr=s=>{const d=toD(s);return p2(d.getUTCDate())+' '+MON[d.getUTCMonth()]+' '+d.getUTCFullYear()};
const rnd=(v,n)=>{const p=10**n,x=Math.abs(v)*p,r=Math.round(+x.toPrecision(15))/p;return v<0?-r:r};
const F={
SUM:(...a)=>nums(a).reduce((x,y)=>x+y,0),MAX:(...a)=>{const n=nums(a);return n.length?Math.max(...n):0},MIN:(...a)=>{const n=nums(a);return n.length?Math.min(...n):0},
ABS:v=>Math.abs(num(one(v))),ROUND:(v,n)=>rnd(num(one(v)),num(one(n))),COUNT:(...a)=>a.reduce((s,x)=>s+(x instanceof Arr?x.flat:[x]).filter(v=>typeof v==='number').length,0),
SUMPRODUCT:(...a)=>{const f=a.map(x=>x instanceof Arr?x.flat:[x]);let s=0;for(let i=0;i<f[0].length;i++){let p=1;for(const c of f)p*=typeof c[i]==='number'?c[i]:0;s+=p}return s},
MMULT:(a,b)=>new Arr(a.r.map(r=>b.r[0].map((_,j)=>r.reduce((s,v,k)=>s+num(v)*num(b.r[k][j]),0)))),
INDEX:(a,i,j)=>{i=num(one(i));j=j===undefined?0:num(one(j));if(a.r.length===1&&!j){j=i;i=1}const r=a.r[(i||1)-1];if(!r||i<0)E('#REF!');const v=r[(j||1)-1];if(v===undefined)E('#REF!');return v},
MATCH:(v,a)=>{v=one(v);const f=a.flat;for(let i=0;i<f.length;i++)if(f[i]!=null&&v!=null&&rank(f[i])===rank(v)&&cmp(f[i],v)===0)return i+1;E('#N/A')},
COUNTIF:(a,c)=>c instanceof Arr?new Arr(c.r.map(r=>r.map(x=>a.flat.filter(crit(x)).length))):a.flat.filter(crit(c)).length,
COUNTIFS:(...p)=>mask(p).filter(Boolean).length,
SUMIF:(a,c,s)=>{const f=crit(one(c)),b=(s||a).flat;return a.flat.reduce((t,v,i)=>t+(f(v)&&typeof b[i]==='number'?b[i]:0),0)},
SUMIFS:(s,...p)=>{const k=mask(p),b=s.flat;return b.reduce((t,v,i)=>t+(k[i]&&typeof v==='number'?v:0),0)},
'_xlfn.MINIFS':(s,...p)=>{const k=mask(p),n=s.flat.filter((v,i)=>k[i]&&typeof v==='number');return n.length?Math.min(...n):0},
AND:(...a)=>a.every(x=>x instanceof Arr?x.flat.every(bool):bool(x)),OR:(...a)=>a.some(x=>x instanceof Arr?x.flat.some(bool):bool(x)),
YEAR:v=>toD(one(v)).getUTCFullYear(),DAY:v=>toD(one(v)).getUTCDate(),DATE:(y,m,d)=>fromD(num(one(y)),num(one(m))-1,num(one(d))),
EOMONTH:(v,n)=>{const d=toD(one(v));return fromD(d.getUTCFullYear(),d.getUTCMonth()+num(one(n))+1,0)},
EDATE:(v,n)=>{const d=toD(one(v)),y=d.getUTCFullYear(),m=d.getUTCMonth()+num(one(n)),l=new Date(Date.UTC(y,m+1,0)).getUTCDate();return fromD(y,m,Math.min(d.getUTCDate(),l))},
TODAY:()=>{const d=new Date();return fromD(d.getFullYear(),d.getMonth(),d.getDate())},
TEXT:(v,f)=>{v=one(v);f=one(f);if(typeof v==='string')return v;v=num(v);if(f==='0%')return rnd(v*100,0)+'%';if(f==='0.0#%'){const s=rnd(v*100,2).toFixed(2);return(s.endsWith('0')?s.slice(0,-1):s)+'%'}if(f==='00')return p2(v);if(f==='dd mmm yyyy')return dstr(v);E('fmt '+f)}
};
const LAZY={IF:1,IFERROR:1};
class Book{
 constructor(m){this.m=m;this.c={};this.inp={};this.over={};this.names={};
  for(const s in m.s)for(const a in m.s[s].c){const[v,n,i]=m.s[s].c[a],k=s+'!'+a;const o={v,nf:m.nf[n],i,s,a};if(typeof v==='string'&&v.length>1&&v[0]==='='){o.src=v.slice(1)}this.c[k]=o;if(i)this.inp[k]=o}
  for(const k in m.names)this.names[k]=m.names[k].replace(/\$/g,'');
  this.reset()}
 reset(){this.memo=new Map();this.rm=new Map()}
 set(k,v){if(v==null||v===''||v===undefined)delete this.over[k];else this.over[k]=v;this.reset()}
 raw(k){return this.over[k]}
 get(k){if(this.memo.has(k)){const v=this.memo.get(k);if(v===Book.B)throw Error('circular '+k);if(v instanceof XErr)throw v;return v}
  const o=this.c[k];if(!o)return null;if(o.i&&k in this.over){const v=this.over[k];this.memo.set(k,v);return v}
  if(!o.src){this.memo.set(k,o.v);return o.v}
  this.memo.set(k,Book.B);if(!o.f)o.f=this.compile(o.src,o.s);let r;
  try{r=one(o.f());if(r==null)r=0;if(typeof r==='number'&&!isFinite(r))E('#NUM!')}catch(e){if(e instanceof XErr){this.memo.set(k,e);throw e}throw e}
  this.memo.set(k,r);return r}
 val(k){try{return this.get(k)}catch(e){if(e instanceof XErr)return e.message;throw e}}
 range(s,a,b){const k=s+'!'+a+':'+b;let r=this.rm.get(k);if(r)return r;const x=/([A-Z]+)(\d+)/.exec(a),y=/([A-Z]+)(\d+)/.exec(b);const o=[];for(let i=+x[2];i<=+y[2];i++){const w=[];for(let j=colN(x[1]);j<=colN(y[1]);j++)w.push(this.get(s+'!'+colL(j)+i));o.push(w)}r=new Arr(o);this.rm.set(k,r);return r}
 compile(src,sh){const T=lex(src);let p=0;const B=this;const pk=v=>T[p]&&T[p].t==='o'&&T[p].v===v;const eat=v=>{if(!pk(v))throw Error('expected '+v+' in '+src);p++};
  const bin=(ops,next)=>()=>{let l=next();while(T[p]&&T[p].t==='o'&&ops.includes(T[p].v)){const f=OPS[T[p++].v],a=l,b=next();l=()=>lift(f,a(),b())}return l};
  const prim=()=>{const t=T[p++];if(!t)throw Error('end '+src);
   if(t.t==='n'||t.t==='s')return()=>t.v;
   if(t.t==='r'){const s=t.s||sh;return t.b?()=>B.range(s,t.a,t.b):()=>B.get(s+'!'+t.a)}
   if(t.t==='i'){if(pk('(')){p++;const a=[];if(!pk(')')){for(;;){a.push(expr());if(pk(',')){p++;continue}break}}eat(')');const n=t.v;
     if(n==='IF')return()=>{const c=bool(one(a[0]()));return c?a[1]():a[2]?a[2]():false};
     if(n==='IFERROR')return()=>{try{return a[0]()}catch(e){if(e instanceof XErr)return a[1]();throw e}};
     const f=F[n];if(!f)throw Error('fn '+n);return()=>f(...a.map(x=>x()))}
    if(/^true$/i.test(t.v))return()=>true;if(/^false$/i.test(t.v))return()=>false;
    const r=B.names[t.v];if(!r)throw Error('name '+t.v);return()=>B.get(r)}
   if(t.v==='('){const e=expr();eat(')');return e}throw Error('tok '+t.v+' '+src)};
  const post=()=>{let e=prim();while(pk('%')){p++;const a=e;e=()=>lift(x=>num(x)/100,a())}return e};
  const un=()=>{if(pk('-')){p++;const e=un();return()=>lift(x=>-num(x),e())}if(pk('+')){p++;return un()}return post()};
  const pw=bin(['^'],un),mul=bin(['*','/'],pw),add=bin(['+','-'],mul),cat=bin(['&'],add),cm=bin(['=','<>','<','>','<=','>='],cat);const expr=cm;
  const r=expr();if(p<T.length)throw Error('trail '+src);return r}
}
Book.B=Symbol('busy');
return{Book,colN,colL,dstr,fromD,toD,rnd}})();
if(typeof module!=='undefined')module.exports=Engine;
