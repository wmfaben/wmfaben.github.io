/* Super Dogfight 2026: online transport (PeerJS + WebRTC data channels).
   Two channels between host and guest, both on the same RTCPeerConnection:
     'r' reliable, ordered, JSON  → PeerJS DataConnection (events, start, ping/pong, heartbeat)
     'u' unreliable, unordered, binary → our own negotiated RTCDataChannel {ordered:false, maxRetransmits:0}
         (snapshots host→guest, inputs guest→host). PeerJS's own reliable:false only sets ordered:false,
         so lost packets would still be retransmitted; that's why we open this channel ourselves.
   Signalling uses the free PeerJS cloud server (0.peerjs.com); after connecting, traffic is peer-to-peer.
   See NETWORKING.md. */
(()=>{'use strict';

/* ── ICE servers ──
   Google STUN finds the public address; that is enough for most home networks.
   For strict NATs / corporate networks fill in a TURN server (relays the traffic), e.g.
     const TURN={urls:['turn:turn.example.com:3478','turns:turn.example.com:5349'],username:'user',credential:'secret'};
   Empty by default: no TURN is used. */
const TURN={urls:[],username:'',credential:''};
const ICE=[{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302']}].concat(TURN.urls.length?[TURN]:[]);

const PEERJS_SRC='https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js',
      PEERJS_SRI='sha384-x0YgkOr/3UOZP2CRDxGW9e0Q+2Qjyr3uJrm4xU32Y7ZCNAo7Cc7bjhrZMi/dwczu';
const PREFIX='sdf26-',                         // namespaces our room ids on the shared PeerJS server
      ALPHA='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',// no 0/O, 1/I: easy to read out loud
      CODE_LEN=5,UCH_ID=7,HB_MS=1000,TIMEOUT_MS=6000,CONNECT_MS=20000;

let peerjsP=null;
function loadPeerJS(){ // only fetched when online play is chosen; local play never loads it
  if(window.Peer)return Promise.resolve();
  return peerjsP||(peerjsP=new Promise((res,rej)=>{const s=document.createElement('script');
    s.src=PEERJS_SRC;s.integrity=PEERJS_SRI;s.crossOrigin='anonymous';
    s.onload=()=>res();s.onerror=()=>{peerjsP=null;rej(new Error('could not load PeerJS (offline?)'))};document.head.appendChild(s)}))}

const newCode=()=>Array.from({length:CODE_LEN},()=>ALPHA[Math.floor(Math.random()*ALPHA.length)]).join('');
const cleanCode=c=>[...String(c||'').toUpperCase()].filter(ch=>ALPHA.includes(ch)).join('').slice(0,CODE_LEN);
const validCode=c=>c.length===CODE_LEN&&[...c].every(ch=>ALPHA.includes(ch));
const ERRS={'peer-unavailable':'NO GAME WITH THAT CODE','network':'CANNOT REACH THE MATCHMAKING SERVER','server-error':'MATCHMAKING SERVER ERROR',
  'socket-error':'CANNOT REACH THE MATCHMAKING SERVER','socket-closed':'MATCHMAKING SERVER CLOSED','browser-incompatible':'THIS BROWSER CANNOT PLAY ONLINE',
  'webrtc':'CONNECTION FAILED (TRY ANOTHER NETWORK)','ssl-unavailable':'NEEDS HTTPS'};

/* A session wraps one Peer and at most one connection.
   cb.onStatus(state, info): 'loading' | 'signalling' | 'waiting' {code} | 'connecting' | 'connected' | 'closed' {reason} | 'error' {msg}
   Once 'connected', session.link is {send(ch,data), onmessage:null} — the same shape as the loopback link. */
function session(role,cb,code){
  const S={role,code,link:null,peer:null,conn:null,uch:null,closed:false,hb:0,watch:0,lastRx:0,rtt:null};
  const status=(st,info)=>{S.state=st;cb.onStatus&&cb.onStatus(st,info||{})};
  const fail=(msg)=>{if(S.closed)return;status('error',{msg});S.close(true)};
  const lost=(reason)=>{if(S.closed)return;const was=S.state==='connected';S.close(true);status('closed',{reason,was})};

  S.close=(silent)=>{if(S.closed)return;S.closed=true;clearInterval(S.hb);clearTimeout(S.watch);
    try{S.conn&&S.conn.open&&S.conn.send({t:'_bye'})}catch(e){}
    setTimeout(()=>{try{S.uch&&S.uch.close()}catch(e){}try{S.conn&&S.conn.close()}catch(e){}try{S.peer&&S.peer.destroy()}catch(e){}},50);
    if(!silent)status('closed',{reason:'you left'})};

  function wire(conn){ // a PeerJS DataConnection is open: add the unreliable channel on the same peer connection
    S.conn=conn;status('connecting');
    const pc=conn.peerConnection,u=pc.createDataChannel('sdf-u',{negotiated:true,id:UCH_ID,ordered:false,maxRetransmits:0});
    u.binaryType='arraybuffer';S.uch=u;
    const link={onmessage:null,send(ch,data){if(S.closed)return;
      try{if(ch==='u'){if(u.readyState==='open')u.send(data)}else if(conn.open)conn.send(data)}catch(e){}}};
    const rx=()=>{S.lastRx=performance.now()};
    conn.on('data',d=>{rx();if(!d||typeof d!=='object')return;
      if(d.t==='_hb'){conn.open&&conn.send({t:'_hba',c:d.c});return}
      if(d.t==='_hba'){S.rtt=performance.now()-d.c;return}
      if(d.t==='_bye'){lost('the other player left');return}
      if(d.t==='_full'){fail('THAT GAME IS ALREADY FULL');return}
      link.onmessage&&link.onmessage('r',d)});
    u.onmessage=e=>{rx();link.onmessage&&link.onmessage('u',e.data)};
    conn.on('close',()=>lost('connection closed'));
    conn.on('error',()=>lost('connection error'));
    pc.addEventListener('connectionstatechange',()=>{if(pc.connectionState==='failed')lost('connection failed')});
    const ready=()=>{if(S.closed||S.state==='connected')return;S.link=link;rx();
      S.hb=setInterval(()=>{if(performance.now()-S.lastRx>TIMEOUT_MS)return lost('no answer from the other player');
        try{conn.open&&conn.send({t:'_hb',c:performance.now()})}catch(e){}},HB_MS);
      status('connected')};
    if(u.readyState==='open')ready();else u.onopen=ready}

  const opts={config:{iceServers:ICE},debug:0};
  Promise.resolve().then(()=>{if(S.closed)return;status('loading');return loadPeerJS()}).then(()=>{if(S.closed)return; // first status after we've returned S
    if(!window.RTCPeerConnection)return fail(ERRS['browser-incompatible']);
    status('signalling');
    if(role==='host'){
      let tries=0;const open=()=>{S.code=newCode();const p=S.peer=new Peer(PREFIX+S.code,opts);
        p.on('open',()=>{if(!S.closed)status('waiting',{code:S.code})});
        p.on('connection',c=>{
          if(S.conn||S.closed){c.on('open',()=>{c.send({t:'_full'});setTimeout(()=>c.close(),300)});return} // one guest only
          c.on('open',()=>wire(c))});
        p.on('error',e=>{if(e.type==='unavailable-id'&&tries++<5){p.destroy();open();return}   // code taken: pick another
          if(S.state==='connected'&&e.type!=='peer-unavailable')return;                         // signalling hiccups don't matter once connected
          fail(ERRS[e.type]||('ERROR: '+e.type))});
        p.on('disconnected',()=>{if(S.state==='waiting'&&!S.closed)p.reconnect()})};           // keep the room listed while waiting
      open()}
    else{
      const p=S.peer=new Peer(opts);
      S.watch=setTimeout(()=>{if(S.state!=='connected')fail('COULD NOT CONNECT (TRY ANOTHER NETWORK)')},CONNECT_MS);
      p.on('open',()=>{if(S.closed)return;status('connecting');
        const c=p.connect(PREFIX+code,{reliable:true,serialization:'json'});c.on('open',()=>wire(c))});
      p.on('error',e=>{if(S.state==='connected'&&e.type!=='peer-unavailable')return;fail(ERRS[e.type]||('ERROR: '+e.type))})}
  },e=>fail('CANNOT LOAD ONLINE MODULE (OFFLINE?)'));
  return S}

/* VERSION '2026-12-26.1' (bump in every dogfight file together; shown on the start screen) */
window.DogNet={VERSION:'2026-12-26.1',
  host:cb=>session('host',cb),
  join:(code,cb)=>session('guest',cb,cleanCode(code)),
  cleanCode,validCode,CODE_LEN,ALPHA,
  joinLink:code=>{const u=new URL(location.href);u.search='';u.hash='';u.searchParams.set('join',code);return u.toString()},
  ICE};
})();
