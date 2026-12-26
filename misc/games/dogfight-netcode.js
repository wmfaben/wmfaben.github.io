/* Super Dogfight 2026 · netcode
   Snapshot and input codecs, a snapshot buffer (clock sync + interpolation), a network simulator
   (latency / jitter / loss) and a loopback link for testing host and guest in one page.
   No dependencies, no build step. Exposes window.NetCode. See NETWORKING.md for the message formats. */
(function(){
'use strict';
const TAU=Math.PI*2;
const MSG={SNAP:1,INPUT:2};
const ST=['fly','fall','dead'];
const qa=a=>Math.round((((a%TAU)+TAU)%TAU)/TAU*65536)&65535;   // angle → u16
const da=v=>v/65536*TAU;
const seqNewer=(a,b)=>a!==b&&((a-b)&65535)<32768;              // u16 sequence compare with wrap-around

/* ── snapshot: host → guest, unreliable, ~30 Hz ──
   header 8 B: type u8 · match u8 · seq u16 · tick u32 (host ticks since match start)
   plane ×2, 10 B each: x i16 (×100) · y i16 (×100) · angle u16 · speed u8 (×6) · flags u8 · roll u8 · bank i8 (×200)
     flags: bits 0-1 state (0 fly, 1 fall, 2 dead) · bit 2 spawn protection · bit 3 throttle · bits 4-5 turn+1
   shots: count u8, then 14 B each: slot u8 · owner u8 · tick u32 · x i16 · y i16 · angle u16 · speed u8 · life u8 (×200)
     every bullet fired in the last 15 ticks is repeated, so one lost snapshot loses no shots */
function encodeSnap(s){
  const shots=s.shots.slice(-40),buf=new ArrayBuffer(8+20+1+shots.length*14),d=new DataView(buf);let o=0;
  const u8=v=>{d.setUint8(o,v);o+=1},i8=v=>{d.setInt8(o,v);o+=1},u16=v=>{d.setUint16(o,v);o+=2},i16=v=>{d.setInt16(o,Math.max(-32768,Math.min(32767,v)));o+=2},u32=v=>{d.setUint32(o,v>>>0);o+=4};
  u8(MSG.SNAP);u8(s.match&255);u16(s.seq&65535);u32(s.tick);
  for(const p of s.planes){i16(Math.round(p.x*100));i16(Math.round(p.y*100));u16(qa(p.a));u8(Math.min(255,Math.round(p.v*6)));
    u8(Math.max(0,ST.indexOf(p.state))|(p.inv?4:0)|(p.thr?8:0)|((Math.sign(p.turn||0)+1)<<4));u8(qa(p.roll)>>8);i8(Math.max(-127,Math.min(127,Math.round(p.bank*200))))}
  u8(shots.length);
  for(const b of shots){u8(b.slot);u8(b.owner);u32(b.tick);i16(Math.round(b.x*100));i16(Math.round(b.y*100));u16(qa(b.a));u8(Math.min(255,Math.round(b.sp)));u8(Math.min(255,Math.round(b.life*200)))}
  return buf}
function decodeSnap(buf){
  try{const d=new DataView(buf);let o=0;
    const u8=()=>d.getUint8(o++),i8=()=>d.getInt8(o++),u16=()=>{o+=2;return d.getUint16(o-2)},i16=()=>{o+=2;return d.getInt16(o-2)},u32=()=>{o+=4;return d.getUint32(o-4)};
    if(u8()!==MSG.SNAP)return null;
    const s={match:u8(),seq:u16(),tick:u32(),planes:[],shots:[]};
    for(let i=0;i<2;i++){const x=i16()/100,y=i16()/100,a=da(u16()),v=u8()/6,f=u8(),roll=u8()/256*TAU,bank=i8()/200;
      s.planes.push({x,y,a,v,state:ST[f&3]||'fly',inv:!!(f&4),thr:!!(f&8),turn:((f>>4)&3)-1,roll,bank})}
    const n=u8();for(let i=0;i<n;i++)s.shots.push({slot:u8(),owner:u8(),tick:u32(),x:i16()/100,y:i16()/100,a:da(u16()),sp:u8(),life:u8()/200});
    return s}catch(e){return null}}

/* ── input: guest → host, unreliable, every tick (60 Hz) ──
   6 B: type u8 · seq u16 · turn i8 (×127, + = left) · throttle i8 (×127, −1 brake · 0 cruise · +1 full) · bits u8 (1 fire)
   Keyboard values (−1, 0, 1) survive the ×127 round trip exactly. */
const q127=v=>Math.max(-127,Math.min(127,Math.round((+v||0)*127)));
function encodeInput(seq,i){const buf=new ArrayBuffer(6),d=new DataView(buf);d.setUint8(0,MSG.INPUT);d.setUint16(1,seq&65535);
  d.setInt8(3,q127(i.turn));d.setInt8(4,q127(i.throttle));d.setUint8(5,i.fire?1:0);return buf}
function decodeInput(buf){try{const d=new DataView(buf);if(d.byteLength<6||d.getUint8(0)!==MSG.INPUT)return null;
  return{seq:d.getUint16(1),inp:{turn:d.getInt8(3)/127,throttle:d.getInt8(4)/127,fire:!!(d.getUint8(5)&1)}}}catch(e){return null}}
const msgType=buf=>{try{return new DataView(buf).getUint8(0)}catch(e){return 0}};

/* ── snapshot buffer on the guest ──
   1. Host clock: host time − local time, taken from the fastest packet of the last second
      (a window, not "fastest ever", so it follows a host that slows down, stalls or catches up).
   2. Delay: at least `delayMs` (100 ms), growing to cover the measured jitter plus one lost snapshot (max 250 ms).
   3. Render clock: advances with real time, never backwards, and is steered towards
      (host clock − delay) by at most ±15 % speed, so corrections are invisible. It jumps only if 0.5 s off.
   4. Sampling: interpolates between the snapshots around the render time; if the next one is missing,
      extrapolates along the last two for up to 100 ms instead of freezing. */
class SnapBuffer{
  constructor({delayMs=100,maxDelayMs=250,tickMs=1000/60,every=2}={}){
    Object.assign(this,{baseDelay:delayMs,maxDelay:maxDelayMs,delayMs,tickMs,every,snaps:[],samples:[],late:[],off:null,rt:null,lastNow:null,recent:[],starved:0,dupes:0})}
  push(s,nowMs){
    const sample=s.tick*this.tickMs-nowMs;
    this.samples.push({t:nowMs,v:sample});while(this.samples.length&&nowMs-this.samples[0].t>1000)this.samples.shift();
    const fastest=Math.max(...this.samples.map(x=>x.v));
    this.off=this.off===null||Math.abs(fastest-this.off)>500?fastest:this.off+(fastest-this.off)*.1;
    // how late this packet was compared with the fastest one → adaptive delay (95th percentile over 3 s)
    this.late.push({t:nowMs,v:Math.max(0,fastest-sample)});while(this.late.length&&nowMs-this.late[0].t>3000)this.late.shift();
    const lv=this.late.map(x=>x.v).sort((a,b)=>a-b),p95=lv[Math.min(lv.length-1,Math.floor(lv.length*.95))]||0;
    const want=Math.min(this.maxDelay,Math.max(this.baseDelay,p95+2*this.every*this.tickMs+8)); // jitter + one lost snapshot + margin
    this.delayMs+=(want-this.delayMs)*(want>this.delayMs?.2:.02);                                // grow fast, shrink slowly
    const sn=this.snaps;
    if(sn.some(x=>x.tick===s.tick)){this.dupes++;return}
    sn.push(s);if(sn.length>1&&sn[sn.length-2].tick>s.tick)sn.sort((a,b)=>a.tick-b.tick);
    if(sn.length>48)sn.splice(0,sn.length-48);
    this.recent.push({t:nowMs,tick:s.tick});while(this.recent.length&&nowMs-this.recent[0].t>2000)this.recent.shift()}
  renderTick(nowMs){
    if(this.off===null)return null;if(nowMs===this.lastNow)return this.rt;
    const target=(nowMs+this.off-this.delayMs)/this.tickMs;
    if(this.rt===null||Math.abs(target-this.rt)>500/this.tickMs)this.rt=target;
    else{const err=target-this.rt,rate=1+Math.max(-.15,Math.min(.15,err*.05));this.rt+=(nowMs-this.lastNow)/this.tickMs*rate}
    this.lastNow=nowMs;return this.rt}
  sample(rt){const sn=this.snaps;if(!sn.length)return null;
    let i=sn.length-1;while(i>0&&sn[i].tick>rt)i--;
    const a=sn[i];if(a.tick>rt)return{a,b:a,k:0};
    const b=sn[i+1];
    if(b)return{a,b,k:(rt-a.tick)/(b.tick-a.tick)};
    this.starved++;                                       // no newer snapshot yet: extrapolate from the last two, max 100 ms
    const p=sn[i-1];if(!p)return{a,b:a,k:0,starved:true};
    const span=a.tick-p.tick,ext=Math.min(rt-a.tick,100/this.tickMs);
    return{a:p,b:a,k:1+ext/span,starved:true}}
  stats(nowMs,rt){const r=this.recent,n=r.length,span=n>1?r[n-1].tick-r[0].tick:0,expected=span/this.every+1,newest=this.snaps[this.snaps.length-1];
    return{rate:n>1?(n-1)/((r[n-1].t-r[0].t)/1000||1):0,loss:n>1?Math.max(0,1-n/expected):0,bufferMs:newest&&rt!=null?(newest.tick-rt)*this.tickMs:0,starved:this.starved,delayMs:this.delayMs}}
}

/* ── network simulator: wraps a raw send(channel, data) and adds latency, jitter and loss ──
   lat = one-way delay in ms added to everything this side sends (so ping grows by about 2×lat when both sides use it).
   'u' (unreliable) packets are dropped with probability loss%; 'r' (reliable, ordered) packets are never dropped,
   but a "lost" one is delayed by a retransmission (2×lat + 40 ms) and everything after it waits, as on a real link. */
class NetSim{
  constructor(sendRaw,o={}){this.raw=sendRaw;this.relAt=0;this.set(o)}
  set(o){this.lat=Math.max(0,+o.lat||0);this.jitter=Math.max(0,+o.jitter||0);this.loss=Math.min(100,Math.max(0,+o.loss||0))}
  get active(){return this.lat>0||this.jitter>0||this.loss>0}
  send(ch,data){if(!this.active)return this.raw(ch,data);
    const now=performance.now(),lost=Math.random()*100<this.loss;
    if(ch==='u'&&lost)return;
    let at=now+Math.max(0,this.lat+(Math.random()*2-1)*this.jitter);
    if(ch==='r'){if(lost)at+=2*this.lat+40;at=Math.max(at,this.relAt);this.relAt=at}
    setTimeout(()=>this.raw(ch,data),at-now)}
}
const params=(()=>{const q=new URLSearchParams(location.search);return{lat:+q.get('lat')||0,jitter:+q.get('jitter')||0,loss:+q.get('loss')||0}})();

/* ── loopback link: host and guest in one page (the host runs in an iframe), via postMessage ── */
function loopbackLink(target){
  const l={onmessage:null,send(ch,data){target.postMessage({sdfNet:1,ch,data},'*')}};
  addEventListener('message',e=>{if(e.source===target&&e.data&&e.data.sdfNet&&l.onmessage)l.onmessage(e.data.ch,e.data.data)});
  return l}

/* ── debug panel (toggle with the N key) ── */
function debugPanel(){
  const el=document.createElement('pre');
  el.style.cssText='position:fixed;left:12px;top:64px;z-index:30;margin:0;padding:8px 10px;font:11px/1.5 ui-monospace,Menlo,monospace;color:#d7ffd9;background:#000b;border:1px solid #3c6;pointer-events:none;display:none;white-space:pre';
  document.body.appendChild(el);let on=false;
  return{get on(){return on},toggle(v){on=v==null?!on:v;el.style.display=on?'block':'none'},set(lines){if(on)el.textContent=lines.join('\n')}}}

/* VERSION '2026-12-26.1' (bump in every dogfight file together; shown on the start screen) */
window.NetCode={VERSION:'2026-12-26.1',MSG,msgType,encodeSnap,decodeSnap,encodeInput,decodeInput,seqNewer,SnapBuffer,NetSim,params,loopbackLink,debugPanel};
})();
