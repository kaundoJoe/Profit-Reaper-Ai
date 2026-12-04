'use strict';
/* Profit Reaper engine: market structure (HH/HL/LH/LL, BOS, CHoCH), order blocks, supply/demand,
   FVG, liquidity sweeps, premium/discount, trade setups, plus Deriv + Binance candle feeds. */
const E=process.env;
const ema=(a,n)=>{const k=2/(n+1);let e=a[0];return a.map((v,i)=>i?(e=v*k+e*(1-k)):e)};
function atr(cs,n=14){const t=cs.map((x,i)=>i?Math.max(x.h-x.l,Math.abs(x.h-cs[i-1].c),Math.abs(x.l-cs[i-1].c)):x.h-x.l);let a=t.slice(0,n).reduce((x,y)=>x+y,0)/n;for(let i=n;i<t.length;i++)a=(a*(n-1)+t[i])/n;return a}
function rsi(c,n=14){let g=0,l=0,r=50;for(let i=1;i<c.length;i++){const d=c[i]-c[i-1],u=Math.max(d,0),w=Math.max(-d,0);if(i<=n){g+=u;l+=w;if(i<n)continue;g/=n;l/=n}else{g=(g*(n-1)+u)/n;l=(l*(n-1)+w)/n}r=l===0?100:100-100/(1+g/l)}return r}
const r5=v=>+(Math.abs(v)>=1000?v.toFixed(2):Math.abs(v)>=10?v.toFixed(3):v.toFixed(5));

/* ---------- structure ---------- */
function swings(cs,L=3){const o=[];for(let i=L;i<cs.length-L;i++){let hi=true,lo=true;for(let j=1;j<=L;j++){if(cs[i].h<=cs[i-j].h||cs[i].h<cs[i+j].h)hi=false;if(cs[i].l>=cs[i-j].l||cs[i].l>cs[i+j].l)lo=false}
 if(hi)o.push({i,t:cs[i].t,type:'H',p:cs[i].h});if(lo)o.push({i,t:cs[i].t,type:'L',p:cs[i].l})}
 const r=[];for(const s of o){const l=r[r.length-1];if(l&&l.type===s.type){if((s.type==='H'&&s.p>l.p)||(s.type==='L'&&s.p<l.p))r[r.length-1]=s}else r.push(s)}
 let pH=null,pL=null;for(const s of r){if(s.type==='H'){s.label=pH==null?'H':s.p>pH?'HH':'LH';pH=s.p}else{s.label=pL==null?'L':s.p>pL?'HL':'LL';pL=s.p}}
 return r}
function structure(cs,L=3){const sw=swings(cs,L);let lastH=null,lastL=null,trend=0,ev=[],si=0;
 for(let k=0;k<cs.length;k++){while(si<sw.length&&sw[si].i+L<=k){const s=sw[si++];if(s.type==='H')lastH=s;else lastL=s}
  const c=cs[k].c;
  if(lastH&&c>lastH.p){ev.push({k,t:cs[k].t,kind:trend===-1?'CHoCH':'BOS',dir:1,level:lastH.p,from:lastH.i});trend=1;lastH=null}
  else if(lastL&&c<lastL.p){ev.push({k,t:cs[k].t,kind:trend===1?'CHoCH':'BOS',dir:-1,level:lastL.p,from:lastL.i});trend=-1;lastL=null}}
 return{sw,ev,trend}}
function agg(cs,m=4){const r=[],off=cs.length%m;for(let i=off;i+m<=cs.length;i+=m){const g=cs.slice(i,i+m);r.push({t:g[0].t,o:g[0].o,h:Math.max(...g.map(x=>x.h)),l:Math.min(...g.map(x=>x.l)),c:g[m-1].c})}return r}

/* ---------- zones ---------- */
function findZones(cs,A,ev){const Z=[],n=cs.length;
 for(const e of ev.slice(-8)){let idx=-1;for(let j=e.k-1;j>=Math.max(0,e.from);j--){const c=cs[j];if(e.dir===1?c.c<c.o:c.c>c.o){idx=j;break}}
  if(idx>=0)Z.push({kind:'OB',dir:e.dir,top:cs[idx].h,bottom:cs[idx].l,i:idx,tag:(e.dir===1?'Bullish':'Bearish')+' order block ('+e.kind+')'})}
 for(let j=3;j<n;j++){const c=cs[j];if(Math.abs(c.c-c.o)<1.5*A)continue;const dir=c.c>c.o?1:-1;let hi=-1e18,lo=1e18,cnt=0;
  for(let b=j-1;b>=Math.max(0,j-3);b--){if(Math.abs(cs[b].c-cs[b].o)>.7*A)break;hi=Math.max(hi,cs[b].h);lo=Math.min(lo,cs[b].l);cnt++}
  if(cnt)Z.push({kind:'SD',dir,top:hi,bottom:lo,i:j-cnt,tag:dir===1?'Demand zone':'Supply zone'})}
 for(let j=2;j<n;j++){const a=cs[j-2],c=cs[j];
  if(c.l>a.h&&c.l-a.h>=.3*A)Z.push({kind:'FVG',dir:1,top:c.l,bottom:a.h,i:j-1,tag:'Bullish fair value gap'});
  else if(c.h<a.l&&a.l-c.h>=.3*A)Z.push({kind:'FVG',dir:-1,top:a.l,bottom:c.h,i:j-1,tag:'Bearish fair value gap'})}
 const out=[];for(const z of Z){if(z.top-z.bottom>3*A||n-z.i>160)continue;let mit=false;
  for(let k=z.i+2;k<n;k++){const c=cs[k];if(z.kind==='FVG'?(z.dir===1?c.l<=z.bottom:c.h>=z.top):(z.dir===1?c.c<z.bottom:c.c>z.top)){mit=true;break}}
  if(mit)continue;if(out.some(o=>o.kind===z.kind&&o.dir===z.dir&&Math.abs(o.top-z.top)<.2*A&&Math.abs(o.bottom-z.bottom)<.2*A))continue;out.push(z)}
 return out}
function sweeps(cs,sw,L=3){const out=[],n=cs.length;
 for(let k=Math.max(1,n-4);k<n;k++)for(const s of sw){if(s.i+L>=k||k-s.i>60)continue;
  if(s.type==='H'&&cs[k].h>s.p&&cs[k].c<s.p)out.push({dir:-1,level:s.p,k,tag:'Buy-side liquidity swept (stop hunt above high)'});
  if(s.type==='L'&&cs[k].l<s.p&&cs[k].c>s.p)out.push({dir:1,level:s.p,k,tag:'Sell-side liquidity swept (stop hunt below low)'})}
 return out}

/* ---------- full analysis ---------- */
function analyse(cs){if(!cs||cs.length<80)return null;
 const n=cs.length,c=cs.map(x=>x.c),A=atr(cs),p=c[n-1],st=structure(cs),ht=structure(agg(cs,4)),Z=findZones(cs,A,st.ev),SW=sweeps(cs,st.sw);
 const e50=ema(c,50),e200=ema(c,200),R=rsi(c),H=[...st.sw].reverse().find(s=>s.type==='H'),Lw=[...st.sw].reverse().find(s=>s.type==='L');
 let pd=null;if(H&&Lw&&H.p>Lw.p){const eq=(H.p+Lw.p)/2;pd={eq:r5(eq),pos:(p-Lw.p)/(H.p-Lw.p),zone:p>eq?'premium':'discount'}}
 const names={1:'Uptrend (higher highs / higher lows)',[-1]:'Downtrend (lower highs / lower lows)',0:'Ranging / unclear'};
 return{p,A,rsi:R,trend:st.trend,trendText:names[st.trend],htf:ht.trend,htfText:names[ht.trend],sw:st.sw,ev:st.ev,zones:Z,sweeps:SW,pd,e50:e50[n-1],e200:e200[n-1],n}}

/* ---------- trade setup (call with CLOSED candles) ---------- */
function setup(cs){const a=analyse(cs);if(!a)return null;const n=cs.length,last=cs[n-1],A=a.A,p=a.p,ev=a.ev[a.ev.length-1];if(!ev)return null;
 const D=ev.dir,age=n-1-ev.k;let kind=null,base=0;
 if(ev.kind==='CHoCH'&&age<=30){kind='CHoCH reversal';base=3}
 else if(ev.kind==='BOS'&&age<=45){kind='BOS continuation';base=3}
 const sweep=a.sweeps.find(s=>s.dir===D);
 if(!kind&&sweep){kind='Liquidity sweep reversal';base=2}
 if(!kind)return null;
 const dir=kind==='Liquidity sweep reversal'?sweep.dir:D;
 const touched=a.zones.filter(z=>z.dir===dir&&last.l<=z.top&&last.h>=z.bottom);
 if(!touched.length)return null;
 const bull=dir===1,rej=bull?(last.c>last.o&&last.c>=Math.min(...touched.map(z=>z.bottom))):(last.c<last.o&&last.c<=Math.max(...touched.map(z=>z.top)));
 if(!rej)return null;
 const why=[];let s=base;
 why.push(kind==='CHoCH reversal'?`CHoCH: structure shifted ${bull?'bullish':'bearish'} (price closed ${bull?'above':'below'} ${r5(ev.level)}), first sign of reversal`:kind==='BOS continuation'?`BOS: ${bull?'bullish':'bearish'} break of structure at ${r5(ev.level)}, trend continuing`:sweep.tag);
 const kinds=[...new Set(touched.map(z=>z.kind))];s+=Math.min(3,kinds.length+ (kinds.length?1:0));
 for(const z of touched)why.push(`Price reacted from a ${z.tag.toLowerCase()} (${r5(z.bottom)} to ${r5(z.top)})`);
 if(sweep&&kind!=='Liquidity sweep reversal'){s+=1;why.push(sweep.tag)}
 if(a.htf===dir){s+=1;why.push(`Higher timeframe trend agrees (${bull?'bullish':'bearish'})`)}else if(a.htf===-dir){s-=2;why.push('Warning: higher timeframe trend is against this trade')}
 if(a.pd){if((bull&&a.pd.zone==='discount')||(!bull&&a.pd.zone==='premium')){s+=1;why.push(`Price is in the ${a.pd.zone} half of the range (good side to ${bull?'buy':'sell'})`)}else{s-=1;why.push(`Price is in the ${a.pd.zone} half of the range (less ideal)`)}}
 if(bull?p>a.e50:p<a.e50){s+=1;why.push(`Price is ${bull?'above':'below'} EMA50`)}
 const zl=bull?Math.min(...touched.map(z=>z.bottom)):Math.max(...touched.map(z=>z.top));
 let risk=bull?p-(Math.min(zl,last.l)-.2*A):(Math.max(zl,last.h)+.2*A)-p;risk=Math.max(risk,.5*A);if(risk>3*A)return null;
 const sl=bull?p-risk:p+risk;
 const tg=a.sw.filter(x=>bull?(x.type==='H'&&x.p>p):(x.type==='L'&&x.p<p)).map(x=>x.p).sort((x,y)=>bull?x-y:y-x);
 let tp,rr,tgt='';if(tg.length){const q=Math.abs(tg[0]-p)/risk;if(q<1.2)return null;rr=Math.min(2.2,Math.max(1.5,q));tgt=`target near the next ${bull?'swing high':'swing low'} (${r5(tg[0])}), capped so it stays realistic`}
 else{rr=1.8;tgt='no clear opposing swing, using 1.8R'}
 tp=bull?p+rr*risk:p-rr*risk;const tp1=bull?p+risk:p-risk;why.push(`Take-profit: ${tgt}. Move stop to entry once ${r5(tp1)} is hit`);
 return{side:bull?'BUY':'SELL',setup:kind,entry:r5(p),sl:r5(sl),tp:r5(tp),tp1:r5(tp1),rr:+rr.toFixed(2),score:Math.max(0,Math.min(10,s)),why}}

/* ---------- data feeds ---------- */
const GR={'1m':60,'5m':300,'15m':900,'30m':1800,'1h':3600,'4h':14400},BIN={'1m':'1m','5m':'5m','15m':'15m','30m':'30m','1h':'1h','4h':'4h'};
const WSU=E.DERIV_WS||'wss://ws.derivws.com/websockets/v3?app_id='+(E.DERIV_APP_ID||'1089');
let ws=null,ready=null,seq=1;const pend=new Map();
function connect(){if(ready)return ready;if(typeof WebSocket==='undefined')return Promise.reject(Error('Node 22+ needed for WebSocket'));
 ready=new Promise((ok,no)=>{let w;try{w=new WebSocket(WSU)}catch(e){ready=null;return no(e)}ws=w;
  const to=setTimeout(()=>{ready=null;try{w.close()}catch(e){}no(Error('deriv connect timeout'))},10000);
  w.onopen=()=>{clearTimeout(to);ok()};
  w.onmessage=ev=>{let j;try{j=JSON.parse(ev.data)}catch(e){return}const q=pend.get(j.req_id);if(q){pend.delete(j.req_id);clearTimeout(q.t);j.error?q.no(Error(j.error.message)):q.ok(j)}};
  w.onclose=w.onerror=()=>{clearTimeout(to);if(ws===w)ready=null;for(const[,q]of pend){clearTimeout(q.t);q.no(Error('deriv closed'))}pend.clear()}});
 return ready}
async function dreq(o){await connect();return new Promise((ok,no)=>{const id=seq++,t=setTimeout(()=>{pend.delete(id);no(Error('deriv timeout'))},15000);pend.set(id,{ok,no,t});ws.send(JSON.stringify({...o,req_id:id}))})}
const MK=(E.DERIV_MARKETS||'synthetic_index,forex,commodities,cryptocurrency').split(',');
async function derivSymbols(){const r=await dreq({active_symbols:'brief',product_type:'basic'});
 return(r.active_symbols||[]).filter(s=>MK.includes(s.market)&&(s.market!=='forex'||/major|minor/.test(s.submarket||''))&&s.exchange_is_open!==0&&!s.is_trading_suspended)
  .map(s=>({name:s.display_name,code:s.symbol,src:'deriv',market:s.market,sub:s.submarket||''}))}
async function derivCandles(code,tf,count=300){const r=await dreq({ticks_history:code,adjust_start_time:1,count,end:'latest',style:'candles',granularity:GR[tf]||900});
 return(r.candles||[]).map(k=>({t:k.epoch*1000,o:+k.open,h:+k.high,l:+k.low,c:+k.close}))}
async function binCandles(sym,tf,count=300){const q=`symbol=${sym}&interval=${BIN[tf]||'15m'}&limit=${count}`;
 for(const h of['https://data-api.binance.vision','https://api.binance.com']){try{const r=await fetch(`${h}/api/v3/klines?${q}`,{signal:AbortSignal.timeout(8000)});if(r.ok)return(await r.json()).map(k=>({t:k[0],o:+k[1],h:+k[2],l:+k[3],c:+k[4]}))}catch(e){}}
 throw Error('no data for '+sym)}
const BINSYMS=[{name:'XAUUSD',code:'PAXGUSDT',src:'binance',market:'commodities',sub:''},{name:'BTCUSD',code:'BTCUSDT',src:'binance',market:'cryptocurrency',sub:''},{name:'ETHUSD',code:'ETHUSDT',src:'binance',market:'cryptocurrency',sub:''}];
const getCandles=(s,tf,n)=>s.src==='deriv'?derivCandles(s.code,tf,n):binCandles(s.code,tf,n);
function toMT5(name){const m={'Gold/USD':'XAUUSD','Silver/USD':'XAGUSD','BTC/USD':'BTCUSD','ETH/USD':'ETHUSD'};return m[name]||(/^[A-Z]{3}\/[A-Z]{3}$/.test(name)?name.replace('/',''):name)}
/* chart payload for the live analyst */
function chartData(cs,N=120){const a=analyse(cs);if(!a)return null;const off=Math.max(0,cs.length-N),re=i=>i-off;
 return{candles:cs.slice(off),price:r5(a.p),atr:r5(a.A),rsi:+a.rsi.toFixed(1),trend:a.trendText,htf:a.htfText,pd:a.pd?{zone:a.pd.zone,eq:a.pd.eq,pct:Math.round(a.pd.pos*100)}:null,ema50:r5(a.e50),ema200:r5(a.e200),
  swings:a.sw.filter(s=>s.i>=off).map(s=>({i:re(s.i),type:s.type,label:s.label,p:s.p})),
  events:a.ev.filter(e=>e.k>=off).slice(-8).map(e=>({i:re(e.k),from:Math.max(0,re(e.from)),kind:e.kind,dir:e.dir,level:e.level})),
  zones:a.zones.slice(-14).map(z=>({kind:z.kind,dir:z.dir,top:z.top,bottom:z.bottom,i:Math.max(0,re(z.i)),tag:z.tag})),
  sweeps:a.sweeps.map(s=>({i:re(s.k),dir:s.dir,level:s.level,tag:s.tag})),setup:setup(cs.slice(0,-1))}}
module.exports={analyse,setup,chartData,derivSymbols,getCandles,BINSYMS,toMT5,r5,structure,swings};
