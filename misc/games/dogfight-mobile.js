/* Super Dogfight 2026: touch controls for phones and tablets.
   An input source for dogfight-input.js: left thumb steers (floating joystick; tilt steering comes from the gyro module),
   right thumb has FIRE and a THRUST slider (top full · middle cruise · bottom brake · let go = cruise).
   Shown only on touch devices (or with ?touch on a desktop, for testing) and only during a match.
   Also: no zoom/scroll/selection/long-press menu, fullscreen + landscape lock where allowed, a rotate overlay in portrait,
   and a wake lock so the screen doesn't dim mid-match. The game is watched through body[data-s] (its screen state).
   See CONTROLS.md. */
(()=>{'use strict';
const QS=new URLSearchParams(location.search);
const TOUCH=QS.has('touch')||matchMedia('(pointer:coarse)').matches||(navigator.maxTouchPoints>0&&!matchMedia('(pointer:fine)').matches);
const clamp=(v,a,b)=>v<a?a:v>b?b:v;
/* VERSION '2026-12-26.1' (bump in every dogfight file together; shown on the start screen) */
const M={VERSION:'2026-12-26.1',touch:TOUCH,turn:0,throttle:0,fire:false,steer:null};  // steer: optional {turn} provider (gyro, step 5) that replaces the stick
window.Mobile=M;
if(!TOUCH)return;

/* ── page behaviour for touch ── */
const vp=document.querySelector('meta[name=viewport]');
if(vp)vp.content='width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover';
const css=document.createElement('style');css.textContent=`
html,body{touch-action:manipulation;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;overscroll-behavior:none}
body.touch[data-s=play]{touch-action:none}
input{-webkit-user-select:text;user-select:text}
#tc{position:fixed;inset:0;z-index:15;display:none;pointer-events:none;touch-action:none}
body.touch[data-s=play]:not(.paused):not(.netlost) #tc{display:block}
body.touch[data-s=play] #music{display:none}
#tc .zone{position:absolute;left:0;top:70px;bottom:0;width:45%;pointer-events:auto;touch-action:none}
#tc .base,#tc .knob{position:absolute;border-radius:50%;pointer-events:none;transform:translate(-50%,-50%);display:none}
#tc .base{width:132px;height:132px;border:3px solid #ffffff55;background:#ffffff14}
#tc .knob{width:62px;height:62px;background:#ffffff66;border:3px solid #fff}
#tc .hint{position:absolute;left:max(18px,env(safe-area-inset-left));bottom:max(18px,env(safe-area-inset-bottom));font:9px/1.6 'Press Start 2P',monospace;color:#ffffffaa;text-shadow:0 2px 0 #000;pointer-events:none}
#tc .fire,#tc .thr,#tc .sm{position:absolute;pointer-events:auto;touch-action:none;font-family:'Press Start 2P',monospace;color:#fff;text-shadow:0 2px 0 #000;display:grid;place-items:center;box-sizing:border-box}
#tc .fire{right:calc(max(16px,env(safe-area-inset-right)) + 104px);bottom:max(22px,env(safe-area-inset-bottom));width:min(108px,24vh);height:min(108px,24vh);border-radius:50%;background:#ff5a4f55;border:4px solid #ff8a7acc;font-size:11px}
#tc .fire.on{background:#ff5a4fcc;transform:scale(.94)}
#tc .thr{right:max(16px,env(safe-area-inset-right));bottom:max(22px,env(safe-area-inset-bottom));width:84px;height:min(62vh,260px);border-radius:18px;background:#ffffff1c;border:3px solid #ffffff66;font-size:8px;align-content:space-between;padding:10px 0}
#tc .thr .lvl{position:absolute;left:6px;right:6px;height:10px;border-radius:5px;background:#ffe46b;box-shadow:0 0 12px #ffe46b;top:50%;transform:translateY(-50%);transition:top .06s}
#tc .thr.on{border-color:#ffe46b}
#tc .thr .mid{position:absolute;left:0;right:0;top:50%;border-top:2px dashed #ffffff44}
#tc .sm{bottom:max(14px,env(safe-area-inset-bottom));width:46px;height:46px;border-radius:12px;background:#0008;border:2px solid #ffffff88;font-size:14px}
#tc .pause{left:calc(50% - 23px)}
#tc .recenter{left:calc(50% - 79px);display:none}   /* bottom centre: between the thumbs, nothing else there */
body.gyro #tc .recenter{display:grid}
#rotate{position:fixed;inset:0;z-index:50;display:none;place-items:center;text-align:center;background:#0b0a2cf2;color:#ffe46b;font:13px/2 'Press Start 2P',monospace;padding:24px}
/* short screens (phones sideways, Safari bars showing): slimmer score bar, slider from below it to the bottom edge */
@media (max-height:500px){
  body.touch #hud{padding:4px 14px;font-size:12px}body.touch #hud b{padding:3px 7px}body.touch #hud .mid.live{font-size:12px}
  body.touch #netind{top:30px}
  #tc .zone{top:40px}
  #tc .thr{top:max(42px,env(safe-area-inset-top));bottom:max(10px,env(safe-area-inset-bottom));height:auto}
  #tc .fire{bottom:max(14px,env(safe-area-inset-bottom));width:min(104px,34vh);height:min(104px,34vh)}
  #banner{top:16%}}
@media (orientation:portrait){body.touch[data-s=play] #rotate,body.touch[data-s=lobby] #rotate{display:grid}}
#rotate .ph{display:inline-block;width:34px;height:60px;border:4px solid #ffe46b;border-radius:8px;margin-bottom:18px;animation:rot 1.8s ease-in-out infinite}
@keyframes rot{0%,30%{transform:rotate(0)}60%,100%{transform:rotate(-90deg)}}`;
document.head.appendChild(css);
const ui=document.createElement('div');ui.id='tc';ui.setAttribute('aria-hidden','true');
ui.innerHTML=`<div class="zone"><div class="base"></div><div class="knob"></div></div><div class="hint">STEER</div>
<div class="thr"><span>THR</span><div class="mid"></div><div class="lvl"></div><span>BRK</span></div>
<div class="fire">FIRE</div><div class="sm pause">❚❚</div><div class="sm recenter">◎</div>`;
const rot=document.createElement('div');rot.id='rotate';rot.innerHTML='<div><div class="ph"></div><br>ROTATE YOUR<br>DEVICE</div>';
function mount(){document.body.classList.add('touch');document.body.append(ui,rot)}
if(document.body)mount();else addEventListener('DOMContentLoaded',mount);
addEventListener('contextmenu',e=>e.preventDefault());              // no long-press menu
document.addEventListener('gesturestart',e=>e.preventDefault());     // no pinch zoom on iOS Safari
const q=s=>ui.querySelector(s);

/* ── multi-touch controls: each control follows its own pointer (setPointerCapture) ── */
function control(el,{down,move,up}){let id=null;
  el.addEventListener('pointerdown',e=>{if(id!==null)return;id=e.pointerId;try{el.setPointerCapture(id)}catch(x){}e.preventDefault();down&&down(e)});
  el.addEventListener('pointermove',e=>{if(e.pointerId===id){e.preventDefault();move&&move(e)}});
  const end=e=>{if(e.pointerId!==id)return;id=null;up&&up(e)};
  el.addEventListener('pointerup',end);el.addEventListener('pointercancel',end);el.addEventListener('lostpointercapture',end)}
// left: floating joystick, horizontal travel steers
const R=56,base=q('.base'),knob=q('.knob');let o=null;
control(q('.zone'),{
  down(e){o={x:e.clientX,y:e.clientY};for(const n of[base,knob]){n.style.display='block';n.style.left=e.clientX+'px';n.style.top=e.clientY+'px'}M.stick=0},
  move(e){const dx=clamp(e.clientX-o.x,-R,R),dy=clamp(e.clientY-o.y,-R,R);knob.style.left=o.x+dx+'px';knob.style.top=o.y+dy+'px';
    const v=dx/R,dz=M.deadzone!=null?M.deadzone:.12;M.stick=Math.abs(v)<dz?0:-Math.sign(v)*(Math.abs(v)-dz)/(1-dz)},  // left = +turn
  up(){base.style.display=knob.style.display='none';M.stick=0}});
// right: thrust slider (position = throttle) and fire
const thr=q('.thr'),lvl=q('.lvl');
const setThr=e=>{const r=thr.getBoundingClientRect(),k=clamp((e.clientY-r.top)/r.height,0,1);M.throttle=clamp(1-2*k,-1,1);
  if(Math.abs(M.throttle)<.12)M.throttle=0;lvl.style.top=(k*100)+'%'};
control(thr,{down(e){thr.classList.add('on');setThr(e)},move:setThr,up(){thr.classList.remove('on');M.throttle=0;lvl.style.top='50%'}});
const fire=q('.fire');control(fire,{down(){M.fire=true;fire.classList.add('on')},up(){M.fire=false;fire.classList.remove('on')}});
q('.pause').addEventListener('pointerdown',e=>{e.preventDefault();if(window.Input&&Input.onPad)Input.onPad('start')});   // same as a pad's Start
q('.recenter').addEventListener('pointerdown',e=>{e.preventDefault();M.recenter&&M.recenter()});
M.stick=0;

/* ── the input source ── */
Input.addSource({name:'touch',devices(){
  const tilt=M.steer?M.steer.turn():0,turn=M.stick||tilt;                     // the stick overrides tilt while touched
  return[{id:'touch',slot:0,state:{turn,throttle:M.throttle,fire:M.fire,src:M.steer&&!M.stick?'TILT + TOUCH':'TOUCH'}}]}});
// phone buzz with the pad rumble (Android; iPhones have no vibration API)
const rumble=Input.rumble;Input.rumble=(slot,strong,ms)=>{rumble(slot,strong,ms);if(slot===0&&navigator.vibrate&&lastPlay)try{navigator.vibrate(Math.round(ms*strong*.6))}catch(e){}};

/* ── fullscreen, landscape and wake lock ── */
function tryFullscreen(){const d=document.documentElement,rq=d.requestFullscreen||d.webkitRequestFullscreen;
  if(!document.fullscreenElement&&!document.webkitFullscreenElement&&rq)try{const p=rq.call(d,{navigationUI:'hide'});p&&p.catch&&p.catch(()=>{})}catch(e){}
  try{screen.orientation&&screen.orientation.lock&&screen.orientation.lock('landscape').catch(()=>{})}catch(e){}}
// any tap on a menu button counts as the user gesture browsers require
document.addEventListener('click',e=>{if(e.target.closest&&e.target.closest('.btn'))tryFullscreen()},true);
M.fullscreen=tryFullscreen;
let wake=null,lastPlay=false;
async function wakeLock(on){try{if(on&&!wake&&navigator.wakeLock&&document.visibilityState==='visible'){wake=await navigator.wakeLock.request('screen');wake.addEventListener('release',()=>{wake=null})}
  else if(!on&&wake){const w=wake;wake=null;await w.release()}}catch(e){wake=null}}
function watch(){const play=document.body.dataset.s==='play';if(play!==lastPlay){lastPlay=play;wakeLock(play);if(!play){M.fire=false;M.throttle=0;M.stick=0}}}
new MutationObserver(watch).observe(document.documentElement,{subtree:true,attributes:true,attributeFilter:['data-s']});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&lastPlay)wakeLock(true)});
M.wakeLocked=()=>!!wake;
})();
