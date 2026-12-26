# Super Dogfight 2026: online multiplayer

Two players, two browsers, no game server. One browser **hosts** and runs the real game. The other **joins** as a guest: it sends its keys and draws what the host tells it.

Everything is static files on GitHub Pages. The only outside services are:

- the free **PeerJS cloud server** (`0.peerjs.com`), used only to introduce the two browsers;
- **Google's public STUN servers**, which tell each browser its public address.

After the introduction, game traffic goes directly between the two browsers over WebRTC.

## Files

| File | What it does |
|---|---|
| `dogfight.html` | The game. Its online code (marked `ONLINE`) holds host and guest logic, the lobby, rematch, disconnects and the ping indicator. |
| `dogfight-netcode.js` | No dependencies. Contains the snapshot and input codecs, the guest's snapshot buffer (clock sync, interpolation), the latency/loss simulator, the loopback link and the debug panel. Exposes `window.NetCode`. |
| `dogfight-net.js` | The transport: PeerJS plus a second WebRTC data channel, room codes, heartbeat and disconnect detection. This file holds the **TURN config**. Exposes `window.DogNet`. |

PeerJS 1.5.5 is pinned and loaded from jsDelivr with a subresource-integrity hash. It is fetched only when a player picks HOST ONLINE or JOIN ONLINE, so local play never touches the network.

## How a match works

```
 HOST (plane 1, red)                                   GUEST (plane 2, blue)
 ───────────────────                                   ─────────────────────
 runs the game at 60 ticks/s                           sends its input every tick ─┐
 plane 1 ← own keys (WASD + Space)                                                  │
 plane 2 ← guest's latest input  ◄──────── input, 6 B, 60/s, unreliable ───────────┘
 │
 ├─ every 2nd tick ── snapshot, ~30–90 B, 30/s, unreliable ──►  snapshot buffer
 │                                                              renders ~100 ms in the past,
 │                                                              interpolating between snapshots
 └─ events (hit, kill, score, win, …) ── reliable, ordered ──►  played when the render clock
                                                                reaches the event's tick
```

- **The host decides everything.** Hits, kills, crashes, scores and the winner happen only on the host. The guest never runs game logic for the planes, so the two screens can't disagree about the score.
- **Fixed timestep.** The game logic runs in fixed 1/60 s ticks, whatever the display's frame rate. Drawing interpolates between ticks. At the same seed and inputs, a 60 Hz and a 144 Hz screen give identical results.
- **Seeded randomness.** The game logic has its own random generator, seeded per match (`start.seed`). Visual effects use `Math.random`. Front clouds are positioned from the seed and the match clock, so both players see the same clouds.
- **Fixed field.** The playing field (width and ceiling) is locked when a match starts. The host sends its size in `start`, and the guest's camera fits that field to its own window. Resizing a window mid-match changes the zoom, never the field.

### Who flies what

- The host is **player 1 (red)** and the guest is **player 2 (blue)**.
- Both fly with the player-1 keys, **WASD + Space**.
- Online, the score bar labels your own side **YOU**.

## Channels

Both channels share one `RTCPeerConnection`.

| | Reliable `'r'` | Unreliable `'u'` |
|---|---|---|
| Carried by | PeerJS `DataConnection` (`reliable: true`, `serialization: 'json'`) | A data channel opened by us: `createDataChannel('sdf-u', {negotiated: true, id: 7, ordered: false, maxRetransmits: 0})` |
| Format | JSON objects | Binary (`ArrayBuffer`) |
| Used for | Match start, events, rematch, away, ping, heartbeat | Snapshots (host → guest), inputs (guest → host) |
| On loss | Retransmitted, in order | Dropped: the next snapshot or input replaces it |

**Why not PeerJS's own `reliable: false`?** In PeerJS 1.5.5 it only sets `ordered: false`. Lost packets would still be retransmitted, and a stale snapshot is worse than none. The negotiated channel needs no extra signalling: both sides create it with the same `id` once the PeerJS connection is open.

## Message formats

All binary numbers are big-endian (the `DataView` default).

### Snapshot (host → guest, `'u'`, every 2nd tick = 30 Hz)

```
header   8 B   type u8 = 1 · match u8 · seq u16 · tick u32
plane ×2 10 B  x i16 (×100) · y i16 (×100) · angle u16 (full turn = 65536) · speed u8 (×6)
               · flags u8 · roll u8 (full turn = 256) · bank i8 (×200)
         flags: bits 0–1 state (0 fly, 1 fall, 2 dead) · bit 2 spawn protection
                · bit 3 throttle on · bits 4–5 turn direction + 1
shots    1 B   count u8 (max 40)
         14 B each: slot u8 · owner u8 · tick u32 · x i16 (×100) · y i16 (×100)
                    · angle u16 · speed u8 · life u8 (×200, seconds)
```

- `match` is the match number. The guest ignores snapshots from a previous match.
- `seq` counts snapshots, wrapping at 65536. The debug panel uses it to measure loss.
- `tick` is host ticks since the match started. The guest's clock sync and interpolation run on it.
- Each snapshot repeats every bullet fired in the last 15 ticks, so one lost snapshot loses no shots. The guest keys bullets by `slot:tick`, creates each once, and then flies it itself (bullets travel in straight lines).
- Typical size is 29 B plus 14 B per recent bullet, usually 30–90 B.

### Input (guest → host, `'u'`, every tick = 60 Hz)

```
6 B   type u8 = 2 · seq u16 · turn i8 (×127, + = left) · throttle i8 (×127: −1 brake · 0 cruise · +1 full) · bits u8 (1 fire)
```

- This is the input layer's state (see CONTROLS.md), so analog pads and tilt steering cross the network unchanged.
- Keyboard values (−1, 0, +1) survive the ×127 round trip exactly.

- The host keeps only the newest input. It compares `seq` with wrap-around and drops anything older.
- If no input arrives for 250 ms (guest tab hidden, packets lost), the host treats plane 2's keys as released.

### Reliable messages (`'r'`, JSON)

| Message | Direction | Meaning |
|---|---|---|
| `{t:'hello'}` | guest → host | Connected. The host starts a match. |
| `{t:'start', m, seed, hw, top}` | host → guest | New match: match number, seed, field half-width and ceiling. |
| `{t:'rematch'}` | guest → host | The guest pressed REMATCH. |
| `{t:'ready', id:0}` | host → guest | The host pressed REMATCH. The host starts the match when both are ready. |
| `{t:'away', on}` | both ways | My tab was hidden (`true`) or is visible again (`false`). |
| `{t:'ping', c}` / `{t:'pong', c}` | guest → host → guest | Round trip for the debug panel. `c` is the guest's `performance.now()`. |
| event | host → guest | Any game event in `hit, kill, crash, score, win, collide, over`, plus `m` (match) and `tick`. |

Event fields, as the game logic emits them:

| Event | Fields |
|---|---|
| `hit` | `id` (plane hit), `x`, `y`, `b` (bullet slot), `bt` (bullet's fire tick) |
| `kill` | `id`, `x`, `y`, `big`, `ground` |
| `crash` | `id` |
| `score` | `id`, `kind` (`shot`/`crash`), `x`, `y`, `score: [p1, p2]`, `pts`, `add`, `why` |
| `win` | `id` |
| `collide`, `over` | none |

`shot` and `dust` events are never sent. The guest creates them itself from the snapshot's bullet records.

The transport also uses internal messages, which the game never sees:

| Message | Meaning |
|---|---|
| `_hb` / `_hba` | Heartbeat every second. The answer gives the round-trip time for the ping dot. |
| `_bye` | Sent when you leave or close the tab, so the other side knows at once. |
| `_full` | Sent to a third player trying to join. |

## The guest's picture

`NetCode.SnapBuffer` turns uneven snapshot arrivals into smooth motion:

1. **Host clock estimate.** Each snapshot gives "host time − local time". The estimate uses the fastest packet of the last second, smoothed, so a slow packet doesn't drag it back.
2. **Adaptive delay.**
   - The guest draws the game `delay` behind its estimate of the host clock.
   - The delay starts at 100 ms. It grows to cover the measured jitter (95th percentile over 3 s) plus one lost snapshot, up to 250 ms.
   - It grows quickly and shrinks slowly.
3. **Smooth render clock.** The render clock follows real time and never runs backwards. It is steered towards (host clock − delay) by at most ±15 % speed, and jumps only if it is more than 0.5 s off.
4. **Interpolation, with extrapolation as a fallback.**
   - Planes are drawn between the two snapshots around the render time.
   - If the next snapshot hasn't arrived, planes keep their last course for up to 100 ms instead of freezing.
   - There is no smoothing across a respawn or a screen wrap.
5. **Events** are queued and played when the render clock reaches their `tick`. Explosions and score banners therefore line up with the interpolated planes.

## Lobby, connection and disconnects

- **Room codes:**
  - 5 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (no 0/O or 1/I).
  - The PeerJS id is `sdf26-` + code. If the id is taken, a new code is drawn.
  - The join link is `dogfight.html?join=CODE`. Opening it joins at once and cleans the address bar.
- **Transport states** (`DogNet` `onStatus`): `loading` → `signalling` → `waiting {code}` (host) or `connecting` (guest) → `connected`. The session ends with `closed {reason}` or `error {msg}`.
- **One guest per room.** A third player is told the game is full.
- **Leaving:**
  - Online, Esc (or Q/P) opens "LEAVE MATCH?" while the game keeps running. Y/Enter leaves, Esc stays.
  - Leaving or closing the tab sends `_bye`.
  - The other player's game freezes on "CONNECTION LOST" with a way back to the menu.
- **Silent failures:**
  - If the peer connection reports `failed`, the session closes at once.
  - If nothing at all arrives for 6 s, the other player counts as gone.
  - A guest that can't connect within 20 s gets an error.
- **Hidden tabs.**
  - Browsers stop drawing hidden tabs, and with it the host's game.
  - Each side sends `away` when its tab is hidden. The other sees "PLAYER 2 IS AWAY" or "THE HOST IS AWAY · GAME FROZEN".
  - The heartbeat runs on a timer, so it keeps going and a hidden tab doesn't count as a disconnect.
- **Rematch.** Both players press Space. The host starts the new match when both are ready.

## ICE: STUN and TURN

Google STUN (`stun.l.google.com:19302`, `stun1.l.google.com:19302`) is always used. It works for most home networks.

Some networks block direct connections: strict or symmetric NAT, corporate and some mobile networks. There, two players can't connect without a **TURN server** to relay the traffic. TURN is **off by default**. To turn it on, fill in the config object at the top of `dogfight-net.js`:

```js
const TURN={urls:[],username:'',credential:''};                    // default: no TURN

const TURN={urls:['turn:turn.example.com:3478?transport=udp',     // example
                  'turn:turn.example.com:3478?transport=tcp',
                  'turns:turn.example.com:5349'],
            username:'user',credential:'secret'};
```

With any URL set, it is added to the ICE servers after STUN. WebRTC uses TURN only when a direct path fails.

- **Where to get one:**
  - Run [coturn](https://github.com/coturn/coturn) on a small VPS.
  - Or use a hosted TURN service.
  - Relayed traffic for one match is only a few KB/s each way.
- **Credentials are public.** Anything in a static page can be read by anyone. Use a TURN account limited to this purpose, or a service with short-lived or domain-restricted credentials. Don't use credentials that cost real money if they leak.
- **Checking it:** put the same TURN details into Google's Trickle ICE page. It should return `relay` candidates.

## Bandwidth

- **Snapshots, host → guest:** 30/s × ~30–90 B, roughly 3.5–5 KB/s including packet overhead (IP, UDP, DTLS and SCTP headers add ~85 B per packet).
- **Inputs, guest → host:** 60/s × 6 B, roughly 5 KB/s with overhead. The overhead dominates here.
- **Events and heartbeat:** negligible.

## Testing and debugging

- **Two windows, one computer:**
  1. Run `python3 -m http.server 8000` in the repo.
  2. Open `http://localhost:8000/misc/games/dogfight.html` twice.
  3. Press **3** in one window and **4** in the other, then type the code.
- **Loopback, one window:** `dogfight.html?loopback` runs the host in a small iframe, with the computer flying red. It needs no network or PeerJS. It shows the guest's picture next to the host's "truth".
- **Simulated network:** add `&lat=120&jitter=25&loss=10` to any URL, loopback or online.
  - `lat` is the one-way delay in ms; `jitter` is ±ms; `loss` is the percentage of unreliable packets dropped.
  - A "lost" reliable message is delayed instead of dropped, as a retransmit would be.
  - Each window simulates its own sending direction.
- **Debug panel: press N** when online. It shows the simulated settings, ping, snapshot rate and loss, current delay, buffer depth and extrapolated frames on the guest, and the input rate on the host.
- **Hooks for automated tests:**
  - `window.SDF_ONLINE.info()` gives state, role, code, rtt, score, ready, away, lost and frozen.
  - `SDF_ONLINE.uch()` shows the unreliable channel's settings.
  - In loopback, `window.SDF_NET` gives the planes' positions.

## Known limitations

- **Your own plane lags on the guest.** Your keys go to the host and back, and the result is drawn behind the newest snapshot. Your plane reacts about one round trip + ~100 ms late: roughly 0.15–0.2 s on a good connection, more on a bad one. The host has no lag. Client-side prediction would fix this (see next steps).
- **Host advantage.** The host sees the present and the guest sees the past. In close fights, timing favours the host.
- **The match lives in the host's tab.** If the host hides the tab, the game freezes. If the host leaves, the match ends. No one can take over as host.
- **No reconnection.** A dropped connection ends the match. Players start again from the menu with a new room code.
- **The PeerJS cloud server is required.** It is free and has no guarantees. If it's down or blocked, players can't find each other, although a running match continues.
- **No TURN by default.** Players behind strict NAT can't connect until a TURN server is configured.
- **Two players only.** There is no spectating, no lobby list (you share a code), no chat and no accounts. Nothing online is saved: high scores stay local and 1-player only.
- **No anti-cheat.** The host could modify its game. This is a game for friends.
- **Keyboard only, as in local play.**

## Next steps

1. **Client-side prediction for the guest's own plane.**
   - The guest moves plane 2 immediately from local keys, using the same deterministic flight code.
   - The host adds "last input seq processed" to each snapshot.
   - When a snapshot arrives, the guest resets plane 2 to the host's state at that seq and replays the newer inputs. Small differences are blended out.
   - Hits and scores stay host-decided.
2. **Lag-compensated hits.** When the guest fires, the host checks hits against where the guest saw the target. This reduces the host advantage.
3. **Reconnect within a grace period.** Keep the match frozen for ~15 s and let the guest rejoin with the same code.
4. **Fallback signalling.** Run our own PeerJS server, or another signalling server, if the cloud one proves unreliable.
5. **TURN with short-lived credentials,** fetched from a tiny serverless function instead of hard-coded.
6. **Touch or gamepad controls** (the Gamepad API), which would also help online play on laptops.
