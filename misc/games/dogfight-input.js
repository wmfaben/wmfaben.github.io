/* Super Dogfight 2026: input layer.
   Every input device is a *source*. Each source reports one or more *devices*, and every device produces the same
   state:  { turn: -1..1 (+ = left / anticlockwise), throttle: -1..1 (-1 brake · 0 cruise · +1 full), fire: bool }.
   The game asks Input.read(slot) once per tick; the game logic and the network only ever see this state.
     slot 0 = player 1 (or "me" online / in 1-player), slot 1 = player 2 in local 2-player.
   Mode 'solo' (1 player, online, menus): every local device controls slot 0.
   Mode 'duo'  (local 2 players): each device has its own slot (keyboard: WASD → 1, arrows → 2).
   Per slot the most recently used device wins. See CONTROLS.md. */
(()=>{'use strict';
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
const idle=src=>({turn:0,throttle:0,fire:false,src:src||'idle'});
const active=s=>Math.abs(s.turn)>.02||Math.abs(s.throttle)>.02||s.fire;

/* ── keyboard source ── */
const keys=new Set();
addEventListener('keydown',e=>{if(e.isTrusted)keys.add(e.code)});          // synthetic keys (gamepad menu navigation) never fly a plane
addEventListener('keyup',e=>{if(e.isTrusted)keys.delete(e.code)});
addEventListener('blur',()=>keys.clear());
const KB=[{name:'WASD',l:['KeyA'],r:['KeyD'],u:['KeyW'],d:['KeyS'],f:['Space','ShiftLeft']},
          {name:'ARROWS',l:['ArrowLeft'],r:['ArrowRight'],u:['ArrowUp'],d:['ArrowDown'],f:['Enter','NumpadEnter','ShiftRight','Numpad0','ControlRight']}];
const on=a=>a.some(k=>keys.has(k));
const kbState=(sets,src)=>{const h=w=>sets.some(s=>on(s[w]));const u=h('u'),d=h('d');
  return{turn:(h('l')?1:0)-(h('r')?1:0),throttle:u?1:d?-1:0,fire:h('f'),src}};
const keyboard={name:'keyboard',devices(mode){
  return mode==='duo'?[{id:'kb0',slot:0,state:kbState([KB[0]],'KEYS WASD')},{id:'kb1',slot:1,state:kbState([KB[1]],'KEYS ARROWS')}]
                     :[{id:'kb',slot:0,state:kbState(KB,'KEYBOARD')}]}};  // solo: both key sets fly the one plane, as before

/* ── gamepad source ──
   Polled once per frame (Input.poll); events only trigger an early poll. Pads appear in Chrome after the first button press.
   Standard mapping: left stick X or D-pad left/right turn · throttle RT (analog), RB or D-pad up · brake LT (analog), LB or D-pad down
   · A, B or X fire · Start pause · Back/Select swaps player 1/2 in local 2P. (RB/LB/D-pad: for pads without triggers.)
   Other pads: axis 0 turns, buttons 0–2 fire, 5/7 throttle, 4/6 brake, 9 pause. */
const DZ=.15,TDZ=.05;
const pads=new Map();          // index → {id, name, slot, std, prev[], state}
const radial=(x,y)=>{const m=Math.hypot(x,y);if(m<DZ)return[0,0];const k=Math.min(1,(m-DZ)/(1-DZ))/m;return[x*k,y*k]};
const trig=v=>v<TDZ?0:(v-TDZ)/(1-TDZ);
const padName=g=>{const id=g.id||'';return /xbox|xinput/i.test(id)?'XBOX':/dualsense|dualshock|playstation|054c/i.test(id)?'PLAYSTATION':/switch|nintendo|057e/i.test(id)?'SWITCH':'GAMEPAD'};
function readPad(g){const b=i=>g.buttons[i]||{pressed:false,value:0},bv=i=>{const x=b(i);return Math.max(x.value||0,x.pressed?1:0)},bp=i=>!!b(i).pressed;
  if(g.mapping==='standard'){const[x]=radial(g.axes[0]||0,g.axes[1]||0);
    const dpad=(bp(14)?1:0)-(bp(15)?1:0);
    return{turn:dpad||-x,throttle:Math.max(trig(bv(7)),bp(5)||bp(12)?1:0)-Math.max(trig(bv(6)),bp(4)||bp(13)?1:0),fire:bp(0)||bp(1)||bp(2)}}
  const[x]=radial(g.axes[0]||0,g.axes[1]||0),P=pads.get(g.index),ta=P&&P.trigAxes||[];
  const ax=i=>ta[i]!=null?trig(((g.axes[ta[i]]||-1)+1)/2):0;                 // trigger axes: −1 released … +1 pulled
  return{turn:-x,throttle:Math.max(bp(5)||bp(7)?1:0,ax(1))-Math.max(bp(4)||bp(6)?1:0,ax(0)),fire:bp(0)||bp(1)||bp(2)}}
const START=()=>9,SELECT=()=>8;  // same index in the standard mapping and on most other pads
function freeSlot(){const used=new Set([...pads.values()].map(p=>p.slot).filter(s=>s!=null));return used.has(0)?used.has(1)?null:1:0}
function pollPads(){
  let list=[];try{list=navigator.getGamepads?[...navigator.getGamepads()]:[]}catch(e){}
  const seen=new Set();
  for(const g of list){if(!g||!g.connected)continue;seen.add(g.index);let P=pads.get(g.index);
    if(!P){P={id:'pad'+g.index,name:padName(g),slot:null,std:g.mapping==='standard',prev:[],state:null,gp:g,
          trigAxes:g.mapping==='standard'?[]:[...g.axes].map((v,i)=>i>=2&&v<-.9?i:-1).filter(i=>i>=0).slice(-2)};pads.set(g.index,P); // e.g. [LT axis, RT axis]
      toast(`${P.name} CONNECTED`+(P.std?'':' · BASIC MAPPING'))}
    P.gp=g;P.state=Object.assign(readPad(g),{src:P.name+' PAD'+(P.slot!=null?' '+(P.slot+1):'')});
    const now=g.buttons.map(x=>!!(x&&x.pressed));
    now.forEach((d,i)=>{if(d&&!P.prev[i]){
      if(P.slot==null){const f=freeSlot();if(f!=null){P.slot=f;toast(`${P.name} PAD → PLAYER ${f+1}`)}}     // first press claims a player
      if(i===SELECT(g)&&Input.mode!=='solo'){const o=[...pads.values()].find(q=>q!==P&&q.slot===1-P.slot);if(o)o.slot=P.slot;P.slot=1-(P.slot||0);toast(`${P.name} PAD → PLAYER ${P.slot+1}`)}
      Input.onPad&&Input.onPad(i===START(g)?'start':i===SELECT(g)?'select':'b'+i,P);
      const nav=i===0?'confirm':i===1?'back':i===START(g)?'start':null;if(nav&&Input.onNav)Input.onNav(nav)}});
    P.prev=now}
  for(const[i,P]of pads)if(!seen.has(i)){pads.delete(i);toast(`${P.name} DISCONNECTED`)}
  navPoll()}
/* menu navigation: D-pad or left stick as arrows (repeat while held), A = confirm, B = back, Start = start → Input.onNav */
const NAV={dir:null,t:0};
function navPoll(){const now=performance.now();let dir=null;
  for(const P of pads.values()){const g=P.gp,b=i=>!!(g.buttons[i]&&g.buttons[i].pressed),x=g.axes[0]||0,y=g.axes[1]||0;
    if(g.mapping==='standard')dir=b(12)?'up':b(13)?'down':b(14)?'left':b(15)?'right':null;
    if(!dir)dir=y<-.6?'up':y>.6?'down':x<-.6?'left':x>.6?'right':null;
    if(dir)break}
  if(dir!==NAV.dir){NAV.dir=dir;NAV.t=now+380;if(dir&&Input.onNav)Input.onNav(dir)}
  else if(dir&&now>=NAV.t){NAV.t=now+130;if(Input.onNav)Input.onNav(dir)}}
addEventListener('gamepadconnected',()=>pollPads());addEventListener('gamepaddisconnected',()=>pollPads());
const gamepads={name:'gamepad',devices(){return[...pads.values()].filter(P=>P.state).map(P=>({id:P.id,slot:P.slot==null?0:P.slot,state:P.state}))}};

/* rumble: short, on hit and death; silently nothing where unsupported */
function rumble(slot,strong,ms){for(const P of pads.values()){if(Input.mode!=='solo'&&(P.slot==null?0:P.slot)!==slot)continue;const g=P.gp;try{
  if(g.vibrationActuator&&g.vibrationActuator.playEffect)g.vibrationActuator.playEffect('dual-rumble',{duration:ms,strongMagnitude:strong,weakMagnitude:Math.min(1,strong+.2)}).catch(()=>{});
  else if(g.hapticActuators&&g.hapticActuators[0])g.hapticActuators[0].pulse(strong,ms).catch(()=>{})}catch(e){}}}

/* toasts: small notices at the bottom (pads connecting, player assignment) */
let toastEl=null,toastT=0;
function toast(t){if(!document.body)return;if(!toastEl){toastEl=document.createElement('div');toastEl.setAttribute('role','status');
    toastEl.style.cssText="position:fixed;left:50%;bottom:44px;transform:translateX(-50%);z-index:40;font:10px/1.6 'Press Start 2P',ui-monospace,monospace;color:#fff;background:#352879ee;border:3px solid #7c70da;padding:9px 14px;box-shadow:4px 4px 0 #000;pointer-events:none;transition:opacity .3s;white-space:nowrap";
    document.body.appendChild(toastEl)}
  toastEl.textContent=t;toastEl.style.opacity='1';clearTimeout(toastT);toastT=setTimeout(()=>{toastEl.style.opacity='0'},2200)}

/* ── the hub ── */
const sources=[keyboard,gamepads],lastUsed=new Map(),cache={t:-1,dev:[]};
const Input={
  keys,mode:'solo',idle,toast,rumble,onPad:null,onNav:null,
  poll(){pollPads()},
  pads(){return[...pads.values()].map(P=>({name:P.name,slot:P.slot,std:P.std}))},
  // raw readout for the I overlay: what the browser reports, to diagnose odd pads
  padRaw(){return[...pads.values()].map(P=>{const g=P.gp,f=v=>(v>=0?' ':'')+v.toFixed(2);
    return`${P.name} · mapping "${g.mapping||'none'}"${P.trigAxes.length?' · trigger axes '+P.trigAxes.join(','):''} · ${String(g.id).slice(0,40)}\n`+
      `  axes ${[...g.axes].map(f).join(' ')}\n  buttons ${g.buttons.map((b,i)=>b&&(b.pressed||b.value>.02)?i+':'+b.value.toFixed(2):null).filter(Boolean).join(' ')||'(none pressed)'}`}).join('\n')},
  addSource(s){sources.push(s)},
  // all devices with their state, refreshed at most once per animation frame / tick
  devices(now=performance.now()){if(cache.t!==now){cache.t=now;cache.dev=[];
      for(const s of sources)for(const d of s.devices(this.mode)){if(this.mode==='solo')d.slot=0;
        d.state.turn=clamp(+d.state.turn||0,-1,1);d.state.throttle=clamp(+d.state.throttle||0,-1,1);d.state.fire=!!d.state.fire;
        if(active(d.state))lastUsed.set(d.id,now);cache.dev.push(d)}}
    return cache.dev},
  read(slot,now=performance.now()){let best=null,bt=-1;
    for(const d of this.devices(now)){if(d.slot!==slot)continue;const t=lastUsed.get(d.id)||0;if(t>bt){bt=t;best=d}}
    return best?Object.assign({},best.state):idle()},
  lastSource(slot){let best=null,bt=0;for(const d of cache.dev){const t=lastUsed.get(d.id)||0;if(d.slot===slot&&t>bt){bt=t;best=d}}return best&&best.state.src},
  // the computer player still thinks in keys: {l,r,u,d,f} → state
  fromBits(o,src){return{turn:(o.l?1:0)-(o.r?1:0),throttle:o.u?1:o.d?-1:0,fire:!!o.f,src}},
  // debug overlay (I key): live input per player
  debug:(()=>{let el=null,on=false;
    return{get on(){return on},
      toggle(){on=!on;if(!el){el=document.createElement('pre');el.setAttribute('aria-hidden','true');
          el.style.cssText='position:fixed;right:12px;top:64px;z-index:30;margin:0;padding:8px 10px;font:11px/1.6 ui-monospace,Menlo,monospace;color:#ffe9a8;background:#000b;border:1px solid #ffb84d;pointer-events:none;white-space:pre';
          document.body.appendChild(el)}el.style.display=on?'block':'none'},
      show(rows){if(!on||!el)return;const n=v=>(v>=0?'+':'')+v.toFixed(2);
        const pl=Input.pads();el.textContent=`INPUT · mode ${Input.mode} · pads ${pl.length?pl.map(p=>p.name+(p.slot!=null?'→P'+(p.slot+1):'')+(p.std?'':' (basic)')).join(', '):'none'}\n`+rows.map(r=>`${r.label.padEnd(4)} turn ${n(r.s.turn||0)} · throttle ${n(r.s.throttle||0)} · fire ${r.s.fire?'■':'□'} · ${r.s.src||'–'}`).join('\n')+
          (pl.length?'\n\nRAW PADS\n'+Input.padRaw():'')+(window.Mobile&&Mobile.gyroInfo?'\n\n'+Mobile.gyroInfo():'')}}})()
};
Input.VERSION='2026-12-26.1'; /* VERSION '2026-12-26.1' (bump in every dogfight file together; shown on the start screen) */
window.Input=Input;
})();
