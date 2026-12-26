/* Super Dogfight 2026: tilt steering (motion sensors) for phones and tablets.
   Hold the phone sideways and turn it like a steering wheel, or tip it left/right if you hold it flat. The angle used
   is how far gravity leans towards the screen's left or right edge (asin of that component), so it works for any
   hold between upright and flat, and the same in landscape-left and landscape-right (screen.orientation.angle). A neutral angle is captured when a match starts
   and with the ◎ button. Deadzone, sensitivity (full turn at 35° ÷ sensitivity) and invert come from the settings.
   Needs HTTPS. iOS also needs DeviceOrientationEvent.requestPermission() from a tap. Without a sensor or permission
   the joystick is used. Plugs into dogfight-mobile.js as Mobile.steer. See CONTROLS.md. */
(()=>{'use strict';
const M=window.Mobile;if(!M||!M.touch)return;
const KEY='superdogfight2026.controls';
const DEF={steer:null,sens:1,dz:3,inv:false};                     // steer: 'tilt' | 'stick' | null (not asked yet)
function load(){try{return Object.assign({},DEF,JSON.parse(localStorage.getItem(KEY))||{})}catch(e){return Object.assign({},DEF)}}
const S=load();
function save(){try{localStorage.setItem(KEY,JSON.stringify(S))}catch(e){}}
M.settings=S;M.saveSettings=save;
const angN=d=>((d+180)%360+360)%360-180;
/* VERSION '2026-12-26.1' (bump in every dogfight file together; shown on the start screen) */
M.GYRO_VERSION='2026-12-26.1';
const G={state:'off',raw:null,smooth:null,neutral:null,last:0,err:''};  // state: off · asking · waiting · on · failed
M.gyro=G;

/* ── sensor → steering angle (degrees, + = wheel turned anticlockwise) ── */
const scrAngle=()=>{const o=screen.orientation;return o&&typeof o.angle==='number'?o.angle:typeof window.orientation==='number'?window.orientation:0};
function onOrient(e){if(e.beta==null||e.gamma==null)return;
  const b=e.beta*Math.PI/180,g=e.gamma*Math.PI/180;
  const ux=-Math.cos(b)*Math.sin(g),uy=Math.sin(b);              // "up" (against gravity) in device x/y, from the W3C angle convention
  const t=scrAngle()*Math.PI/180,up=ux*Math.sin(t)+uy*Math.cos(t),right=ux*Math.cos(t)-uy*Math.sin(t);
  const a=Math.asin(Math.max(-1,Math.min(1,right)))*180/Math.PI;  // left edge up / wheel anticlockwise = positive (= turn left)
  G.n=(G.n||0)+1;G.ev={b:e.beta,g:e.gamma,up};
  G.raw=a;G.smooth=G.smooth==null?a:G.smooth+angN(a-G.smooth)*.35;  // light low-pass: ~40 ms at 60 Hz
  if(G.neutral==null)G.neutral=G.smooth;G.last=performance.now();
  if(G.state==='waiting'){G.state='on';document.body.classList.add('gyro');hint()}}
function turn(){if(G.state!=='on'||G.smooth==null||performance.now()-G.last>800)return 0;
  const d=angN(G.smooth-G.neutral),max=35/Math.max(.3,S.sens),dz=Math.max(0,S.dz);
  const m=Math.abs(d)<dz?0:Math.min(1,(Math.abs(d)-dz)/Math.max(1,max-dz));
  return(S.inv?-1:1)*Math.sign(d)*m}
M.gyroInfo=()=>`TILT ${G.state}${G.err?' ('+G.err+')':''} · angle ${G.smooth==null?'–':G.smooth.toFixed(1)+'°'} · neutral ${G.neutral==null?'–':G.neutral.toFixed(1)+'°'} · screen ${scrAngle()}° · events ${G.n||0}`+
  (G.ev?`\n     beta ${G.ev.b.toFixed(1)} · gamma ${G.ev.g.toFixed(1)} · secure ${window.isSecureContext} · setting ${S.steer} · sens ${S.sens} · dz ${S.dz}° · inv ${S.inv}`:`\n     secure ${window.isSecureContext} · setting ${S.steer}`);
M.recenter=()=>{if(G.smooth!=null)G.neutral=G.smooth;Input.toast('STEERING CENTRED')};

/* ── turning it on: permission (iOS), then wait for real sensor data ── */
let listening=false;
function listen(){if(!listening){listening=true;addEventListener('deviceorientation',onOrient)}}
function fail(msg){G.state='failed';G.err=msg;M.steer=null;document.body.classList.remove('gyro');hint();Input.toast(msg)}
async function enable(){                                           // call from a tap (user gesture)
  G.tried=true;
  if(!window.isSecureContext)return fail('TILT NEEDS HTTPS · USING JOYSTICK');
  if(!('DeviceOrientationEvent' in window))return fail('NO MOTION SENSOR · USING JOYSTICK');
  G.state='asking';
  try{if(typeof DeviceOrientationEvent.requestPermission==='function'){const r=await DeviceOrientationEvent.requestPermission();
      if(r!=='granted')return fail('MOTION NOT ALLOWED · USING JOYSTICK')}}
  catch(e){return fail('MOTION NOT ALLOWED · USING JOYSTICK')}
  G.state='waiting';M.steer={turn};listen();
  setTimeout(()=>{if(G.state==='waiting')fail('NO MOTION SENSOR · USING JOYSTICK')},1500)}
M.enableTilt=enable;
function hint(){const h=document.querySelector('#tc .hint');if(h)h.textContent=G.state==='on'?'TILT TO STEER':'STEER'}

/* ── the first time a match is started on a touch device: tilt or joystick? ── */
const css=document.createElement('style');css.textContent=`
#motion{position:fixed;inset:0;z-index:45;display:none;align-items:center;justify-content:center;background:rgba(8,8,30,.7);padding:12px}
#motion.on{display:flex}
#motion .box{text-align:center;max-width:520px}
#motion .ph{display:inline-block;width:64px;height:34px;border:4px solid #ffe46b;border-radius:8px;margin:4px 0 14px;animation:wheel 2.4s ease-in-out infinite}
@keyframes wheel{0%,100%{transform:rotate(0)}25%{transform:rotate(-22deg)}75%{transform:rotate(22deg)}}`;
document.head.appendChild(css);
const box=document.createElement('section');box.id='motion';box.className='screen';
box.innerHTML=`<div class="box"><h2 class="px">TILT TO STEER?</h2><div class="ph"></div>
<p>Hold the phone sideways and turn it like a steering wheel. Thrust and fire stay on the right.</p>
<div class="btns"><button class="btn go" id="bTilt" data-padfirst>TAP TO ENABLE MOTION</button><button class="btn" id="bStick">USE JOYSTICK</button></div>
<p class="foot" style="display:block">You can change this later in the settings.</p></div>`;
document.body.appendChild(box);
let pending=null;
function ask(btn){pending=btn;box.classList.add('on')}
function choose(tilt){S.steer=tilt?'tilt':'stick';save();box.classList.remove('on');
  const go=()=>{const b=pending;pending=null;if(b)b.click()};
  if(tilt)enable().finally(go);else{G.state='off';M.steer=null;go()}}
box.querySelector('#bTilt').addEventListener('click',()=>choose(true));
box.querySelector('#bStick').addEventListener('click',()=>choose(false));
const STARTS=['b1P','b2P','bHost','bJoinO'];
document.addEventListener('click',e=>{const b=e.target.closest&&e.target.closest('button');if(!b||!STARTS.includes(b.id))return;
  if(S.steer===null){e.stopImmediatePropagation();e.preventDefault();ask(b);return}            // ask once, then carry on
  if(S.steer==='tilt'&&!G.tried)enable()},true);                                             // iOS asks again after a reload
// a ?join link starts without a tap: ask for motion permission on the first tap anywhere instead
document.addEventListener('click',()=>{if(S.steer==='tilt'&&!G.tried)enable()},true);

/* neutral angle at every match start */
let wasPlay=false;
new MutationObserver(()=>{const p=document.body.dataset.s==='play';if(p&&!wasPlay&&G.smooth!=null)G.neutral=G.smooth;wasPlay=p})
  .observe(document.body,{attributes:true,attributeFilter:['data-s']});
})();
