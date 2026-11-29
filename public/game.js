'use strict';
const S = Terrain.SIZE, H = Terrain.H, $ = id => document.getElementById(id);
const socket = io();
const GUNS = ['m16', 'k2', 'sniper'], GN = { m16: 'M16', k2: 'K2', sniper: 'SNIPER' };
const GAP = { m16: 90, k2: 110, sniper: 1000 }, AUTO = { m16: 1, k2: 1, sniper: 0 }, MAG = { m16: 30, k2: 30, sniper: 5 };
const REC = { m16: .004, k2: .007, sniper: .03 };
const ITEM_NAME = { m16: 'M16', k2: 'K2', sniper: 'Sniper', ammo_m16: 'M16 탄약', ammo_k2: 'K2 탄약', ammo_sniper: 'Sniper 탄약', medkit: '구급상자' };
let user = null, G = null, keys = {}, yaw = 0, pitch = 0, locked = false, mouseDown = false, ads = false, fov = 75, lastSend = 0, vmKick = 0, adsT = 0;

/* ---------- 사운드 (WebAudio 합성) ---------- */
let AC = null; const ac = () => AC || (AC = new (window.AudioContext || window.webkitAudioContext)());
function burst(dur, freq, vol) {
  const a = ac(), n = Math.floor(a.sampleRate * dur), b = a.createBuffer(1, n, a.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 2;
  const s = a.createBufferSource(); s.buffer = b; const f = a.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = freq;
  const g = a.createGain(); g.gain.value = vol; s.connect(f); f.connect(g); g.connect(a.destination); s.start();
}
function tone(f, dur, vol, type = 'sine') {
  const a = ac(), o = a.createOscillator(), g = a.createGain(); o.type = type; o.frequency.value = f;
  g.gain.setValueAtTime(vol, a.currentTime); g.gain.exponentialRampToValueAtTime(.001, a.currentTime + dur);
  o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + dur);
}
const gunSnd = (w, v) => { if (v <= 0) return; w === 'sniper' ? burst(.7, 900, v) : w === 'k2' ? burst(.2, 1800, .6 * v) : burst(.18, 2500, .5 * v); };
let engine = null;
function engineOn() { const a = ac(), o = a.createOscillator(), g = a.createGain(); o.type = 'sawtooth'; o.frequency.value = 50; g.gain.value = .06; o.connect(g); g.connect(a.destination); o.start(); engine = { o, g }; }
function engineOff() { if (engine) { engine.o.stop(); engine = null; } }

/* ---------- Three.js 기본 ---------- */
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); renderer.shadowMap.enabled = true;
$('cv').appendChild(renderer.domElement);
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(75, 1, .1, 500);
camera.rotation.order = 'YXZ'; scene.add(camera);
scene.background = new THREE.Color(0x9ec9f0); scene.fog = new THREE.Fog(0xb8d4ee, 80, 320);
scene.add(new THREE.HemisphereLight(0xdfefff, 0x4a5a30, .75));
const sun = new THREE.DirectionalLight(0xfff2d6, .9); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -50, right: 50, top: 50, bottom: -50, near: 1, far: 300 }); scene.add(sun, sun.target);
const flashLight = new THREE.PointLight(0xffc060, 0, 12); camera.add(flashLight); flashLight.position.set(.2, -.1, -1);
function resize() { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); }
addEventListener('resize', resize); resize();

const M = c => new THREE.MeshLambertMaterial({ color: c });
let world = null, colliders = [];
function buildWorld(seed) {
  const r = Terrain.rng(seed ^ 0x9e37); world = new THREE.Group(); colliders = [];
  const N = 140, g = new THREE.PlaneGeometry(2 * S, 2 * S, N, N); g.rotateX(-Math.PI / 2);
  const p = g.attributes.position, col = new Float32Array(p.count * 3), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i), h = H(x, z); p.setY(i, h);
    const sl = Math.abs(H(x + 2, z) - h) + Math.abs(H(x, z + 2) - h);
    if (h > 38 || sl > 3.2) c.setRGB(.45, .43, .4); else if (h > 28) c.setRGB(.5, .55, .38); else c.setHSL(.25 + (r() - .5) * .03, .5, .27 + Math.min(Math.max(h, 0), 12) * .004);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.computeVertexNormals();
  const t = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true })); t.receiveShadow = true; world.add(t);
  const m = new THREE.Matrix4(), nearSpawn = (x, z) => Math.hypot(Math.abs(x) - 180, Math.abs(z) - 180) < 15;
  // 나무 (인스턴싱)
  const NT = 500, trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(.25, .35, 4, 6), M(0x5b3a1e), NT), leaf = new THREE.InstancedMesh(new THREE.ConeGeometry(2, 6, 7), M(0x1f5a2a), NT);
  for (let n = 0; n < NT;) {
    const x = (r() * 2 - 1) * (S - 5), z = (r() * 2 - 1) * (S - 5), h = H(x, z); if (h > 40 || nearSpawn(x, z)) continue;
    const s = .8 + r() * .7; m.makeScale(s, s, s).setPosition(x, h + 2 * s, z); trunk.setMatrixAt(n, m);
    m.makeScale(s, s, s).setPosition(x, h + 6 * s, z); leaf.setMatrixAt(n, m); colliders.push({ x, z, r: .6 * s }); n++;
  }
  trunk.castShadow = leaf.castShadow = true; world.add(trunk, leaf);
  // 바위
  const NR = 120, rocks = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1.2), M(0x7d7d78), NR);
  for (let n = 0; n < NR;) {
    const x = (r() * 2 - 1) * (S - 5), z = (r() * 2 - 1) * (S - 5), h = H(x, z); if (nearSpawn(x, z)) continue;
    const s = .6 + r() * 1.6; m.makeScale(s, s * .7, s).setPosition(x, h + .3 * s, z); rocks.setMatrixAt(n, m); colliders.push({ x, z, r: 1.1 * s }); n++;
  }
  rocks.castShadow = true; world.add(rocks);
  // 풀 (장식)
  const NG = 2500, grass = new THREE.InstancedMesh(new THREE.ConeGeometry(.12, .7, 3), M(0x3f8f2f), NG);
  for (let n = 0; n < NG;) { const x = (r() * 2 - 1) * S, z = (r() * 2 - 1) * S, h = H(x, z); if (h > 30) continue; m.makeScale(1, .6 + r(), 1).setPosition(x, h + .3, z); grass.setMatrixAt(n++, m); }
  world.add(grass);
  // 버려진 건물
  for (let n = 0; n < 10;) {
    const x = (r() * 2 - 1) * (S - 30), z = (r() * 2 - 1) * (S - 30), h = H(x, z); if (h > 18 || nearSpawn(x, z)) continue; n++;
    const hy = Math.max(H(x - 3, z - 2.5), H(x + 3, z - 2.5), H(x - 3, z + 2.5), H(x + 3, z + 2.5));
    const b = new THREE.Mesh(new THREE.BoxGeometry(6, 5, 5), M(0xb8a98a)); b.position.set(x, hy + .5, z); b.castShadow = b.receiveShadow = true;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(4.8, 2, 4), M(0x7a3b2e)); roof.position.set(x, hy + 4, z); roof.rotation.y = Math.PI / 4; roof.castShadow = true;
    world.add(b, roof); colliders.push({ x, z, hx: 3, hz: 2.5 });
  }
  scene.add(world);
}
function collide(o, mg = .4) {
  for (const c of colliders) {
    const dx = o.x - c.x, dz = o.z - c.z;
    if (c.r !== undefined) { const d = Math.hypot(dx, dz), mn = c.r + mg; if (d < mn && d > 1e-4) { o.x = c.x + dx / d * mn; o.z = c.z + dz / d * mn; } }
    else { const px = c.hx + mg - Math.abs(dx), pz = c.hz + mg - Math.abs(dz); if (px > 0 && pz > 0) { if (px < pz) o.x += Math.sign(dx || 1) * px; else o.z += Math.sign(dz || 1) * pz; } }
  }
}

/* ---------- 모델 ---------- */
function gunModel(t) {
  const g = new THREE.Group(), B = (w, h, d, c, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), M(c)); m.position.set(x, y, z); g.add(m); };
  const [len, c] = { m16: [.7, 0x2b2b2b], k2: [.65, 0x3d4a32], sniper: [1.05, 0x1d1d1d] }[t];
  B(.06, .1, len, c, 0, 0, -len / 2); B(.04, .04, .35, 0x111111, 0, .01, -len - .15); B(.05, .16, .1, 0x111111, 0, -.12, -len * .55); B(.06, .12, .08, c, 0, -.08, -.05); B(.05, .1, .25, c, 0, -.02, .15);
  if (t === 'sniper') { const s = new THREE.Mesh(new THREE.CylinderGeometry(.03, .03, .3, 8), M(0x111111)); s.rotation.x = Math.PI / 2; s.position.set(0, .09, -len * .45); g.add(s); }
  const mz = new THREE.Mesh(new THREE.SphereGeometry(.07, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffd060 })); mz.position.set(0, .01, -len - .35); mz.visible = false; g.add(mz); g.userData.muz = mz;
  return g;
}
const vms = {}; GUNS.forEach(n => { vms[n] = gunModel(n); vms[n].visible = false; camera.add(vms[n]); });
function human() {
  const g = new THREE.Group(), box = (w, h, d, c, x, y, z, p = g) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), M(c)); m.position.set(x, y, z); m.castShadow = true; p.add(m); };
  box(.5, .7, .28, 0x4a5d3a, 0, 1.05, 0);
  const head = new THREE.Mesh(new THREE.SphereGeometry(.2, 12, 8), M(0xd8a98a)); head.position.y = 1.62; head.castShadow = true; g.add(head);
  const limb = (x, y, h) => { const p = new THREE.Group(); p.position.set(x, y, 0); g.add(p); box(.18, h, .2, 0x2c3a4a, 0, -h / 2, 0, p); return p; };
  g.userData.l1 = limb(-.13, .7, .7); g.userData.l2 = limb(.13, .7, .7); limb(-.33, 1.38, .6); limb(.33, 1.38, .6);
  g.userData.guns = {}; GUNS.forEach(n => { const m = gunModel(n); m.scale.setScalar(.8); m.position.set(.3, 1.15, -.1); m.visible = false; g.add(m); g.userData.guns[n] = m; });
  return g;
}
function vehModel(type) {
  const g = new THREE.Group(), box = (w, h, d, c, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), M(c)); m.position.set(x, y, z); m.castShadow = true; g.add(m); };
  const wheel = (r, w, x, y, z) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w, 12), M(0x151515)); m.rotation.z = Math.PI / 2; m.position.set(x, y, z); m.castShadow = true; g.add(m); };
  if (type === 'car') { box(2, .7, 4.2, 0xb02a2a, 0, .75, 0); box(1.7, .6, 2, 0x222a33, 0, 1.4, .4); [[-1, -1.4], [1, -1.4], [-1, 1.4], [1, 1.4]].forEach(([x, z]) => wheel(.4, .3, x, .4, z)); }
  else { wheel(.38, .08, 0, .38, -.75); wheel(.38, .08, 0, .38, .75); box(.1, .1, 1.5, 0x2a6fb0, 0, .75, 0); box(.7, .06, .06, 0x111111, 0, 1.05, -.65); }
  return g;
}
function itemModel(t) {
  const col = t === 'medkit' ? 0xffffff : t.startsWith('ammo') ? 0xd8b030 : 0x333333;
  const g = new THREE.Group();
  if (GUNS.includes(t)) { const m = gunModel(t); m.scale.setScalar(1.3); m.position.z = .5; g.add(m); }
  else { const b = new THREE.Mesh(new THREE.BoxGeometry(.5, .35, .35), M(col)); g.add(b); if (t === 'medkit') { const c = new THREE.Mesh(new THREE.BoxGeometry(.2, .37, .12), M(0xd22)); g.add(c); } }
  const ring = new THREE.Mesh(new THREE.RingGeometry(.5, .6, 20), new THREE.MeshBasicMaterial({ color: 0xffe080, side: THREE.DoubleSide })); ring.rotation.x = -Math.PI / 2; ring.position.y = -.5; g.add(ring);
  return g;
}

/* ---------- 로그인 / 로비 ---------- */
function showScreen(id) { ['login', 'lobby'].forEach(s => $(s).classList.toggle('hide', s !== id)); }
function login(nick, auto) {
  socket.emit('register', { nickname: nick, playerId: localStorage.pid }, r => {
    if (r.error) { if (!auto) $('err').textContent = r.error; return; }
    user = r.user; localStorage.pid = user.id; localStorage.nick = user.nickname; enterLobby();
  });
}
function enterLobby() {
  showScreen('lobby'); $('lbName').textContent = user.nickname;
  socket.emit('stats', u => { user = u; $('lbStats').textContent = `승 ${u.wins} · 패 ${u.losses} · 처치 ${u.kills}`; });
  $('lbStatus').textContent = '매칭 시작을 눌러 상대를 찾으세요'; $('btnQueue').classList.remove('hide'); $('btnCancel').classList.add('hide');
}
$('btnLogin').onclick = () => { ac().resume(); login($('nick').value.trim()); };
$('nick').onkeydown = e => { if (e.key === 'Enter') $('btnLogin').click(); };
$('btnQueue').onclick = () => { ac().resume(); socket.emit('queue'); };
$('btnCancel').onclick = () => { socket.emit('unqueue'); enterLobby(); };
socket.on('queued', () => { $('lbStatus').textContent = '상대를 찾는 중... (1/2 대기 중)'; $('btnQueue').classList.add('hide'); $('btnCancel').classList.remove('hide'); });
socket.on('lobby', d => { $('lbCount').textContent = `접속 중 ${d.online}명 · 매칭 대기 ${d.waiting}명`; });
socket.on('connect', () => { if (!user && localStorage.nick) login(localStorage.nick, true); });
socket.on('disconnect', () => { if (G && !G.ended) showEnd(false, '서버와 연결이 끊겼습니다'); user = null; });
$('btnBack').onclick = () => { socket.emit('leave'); cleanup(); user ? enterLobby() : (showScreen('login'), localStorage.nick && login(localStorage.nick, true)); };

/* ---------- 게임 시작/종료 ---------- */
function startGame(d) {
  buildWorld(d.seed);
  G = { sid: d.you.sid, name: d.you.name, pos: new THREE.Vector3(d.you.x, d.you.y, d.you.z), vy: 0, grounded: true, hp: d.hp, inv: { guns: {}, ammo: { m16: 0, k2: 0, sniper: 0 }, med: 0 },
    cur: null, drive: null, spd: 0, dead: false, ended: false, items: new Map(), vehs: [], reloadUntil: 0, lastShot: 0, stepT: 0, tracers: [], muz: 0, hitT: 0,
    opp: { sid: d.opp.sid, name: d.opp.name, mesh: human(), t: { x: d.opp.x, y: d.opp.y, z: d.opp.z, ry: 0, pitch: 0, w: null, mv: false, veh: null, vry: 0 }, dead: false } };
  yaw = Math.atan2(d.you.x, d.you.z); pitch = 0; fov = 75; ads = false;
  G.opp.mesh.position.set(d.opp.x, d.opp.y, d.opp.z); scene.add(G.opp.mesh);
  d.items.forEach(it => { const m = itemModel(it.type); m.position.set(it.x, it.y + .8, it.z); scene.add(m); G.items.set(it.id, { d: it, mesh: m }); });
  d.veh.forEach(v => { const m = vehModel(v.type); m.position.set(v.x, v.y, v.z); m.rotation.y = v.ry; scene.add(m); G.vehs.push({ d: v, mesh: m }); });
  $('tl').innerHTML = `나: <b>${G.name}</b><br>상대: <b>${G.opp.name}</b>`;
  $('lobby').classList.add('hide'); $('login').classList.add('hide'); $('hud').classList.remove('hide'); $('end').classList.add('hide'); $('click').classList.remove('hide');
  $('msg').textContent = ''; updHud();
}
function cleanup() {
  engineOff(); document.exitPointerLock(); locked = false;
  if (G) { scene.remove(G.opp.mesh); G.items.forEach(i => scene.remove(i.mesh)); G.vehs.forEach(v => scene.remove(v.mesh)); G.tracers.forEach(t => scene.remove(t.m)); }
  if (world) scene.remove(world); world = null; G = null;
  $('hud').classList.add('hide'); $('end').classList.add('hide'); $('click').classList.add('hide'); $('scope').style.display = 'none';
  Object.values(vms).forEach(v => v.visible = false); camera.fov = 75; camera.updateProjectionMatrix();
}
function showEnd(win, sub) {
  if (!G) return; G.ended = true; document.exitPointerLock(); engineOff();
  $('end').className = win ? 'win' : 'lose'; $('endT').textContent = win ? 'WIN' : 'DEFEAT';
  $('endS').textContent = sub || (win ? '승리를 기록했습니다!' : '패배했습니다'); $('click').classList.add('hide');
  if (win) { tone(520, .15, .2, 'triangle'); setTimeout(() => tone(660, .15, .2, 'triangle'), 150); setTimeout(() => tone(880, .35, .2, 'triangle'), 300); }
}
socket.on('start', startGame);
socket.on('end', d => showEnd(d.winner === socket.id));
socket.on('correct', d => { if (G && G.drive === null && G.pos.distanceTo(new THREE.Vector3(d.x, d.y, d.z)) > 8) { G.pos.set(d.x, d.y, d.z); G.vy = 0; } });

/* ---------- 서버 이벤트 ---------- */
socket.on('inv', inv => {
  if (!G) return; G.inv = inv;
  if (!G.cur || !inv.guns[G.cur]) G.cur = GUNS.find(g => inv.guns[g]) || null; updHud();
});
socket.on('reloading', d => { if (G) G.reloadUntil = performance.now() + d.ms; });
socket.on('hp', d => { if (G && d.id === G.sid) { G.hp = d.hp; updHud(); } });
socket.on('item_gone', d => { if (!G) return; const it = G.items.get(d.id); if (it) { scene.remove(it.mesh); G.items.delete(d.id); } if (d.by === G.sid) tone(880, .12, .15, 'triangle'); });
socket.on('veh', d => { if (!G) return; const v = G.vehs[d.id]; v.d.driver = d.driver; if (d.x !== undefined) { v.mesh.position.set(d.x, d.y, d.z); v.mesh.rotation.y = d.ry; } });
socket.on('opp', d => { if (G) G.opp.t = d; });
socket.on('shot', d => {
  if (!G) return;
  const a = new THREE.Vector3(...d.o), b = new THREE.Vector3(...d.e);
  if (d.by === G.sid) a.add(b.clone().sub(a).normalize().multiplyScalar(.8)).y -= .12;
  const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color: 0xffe9a0, transparent: true }));
  scene.add(line); G.tracers.push({ m: line, t: .07 });
  if (d.by !== G.sid) gunSnd(d.w, Math.max(0, 1 - a.distanceTo(camera.position) / 160));
});
socket.on('hit', d => {
  if (!G) return;
  const sp = new THREE.Mesh(new THREE.SphereGeometry(.15, 6, 6), new THREE.MeshBasicMaterial({ color: 0xff3030 })); sp.position.set(...d.at); scene.add(sp); G.tracers.push({ m: sp, t: .15 });
  if (d.to === G.sid) { G.hp = d.hp; updHud(); $('flash').style.opacity = 1; setTimeout(() => $('flash').style.opacity = 0, 120); burst(.12, 400, .5); if (d.hp <= 0) { G.dead = true; ads = false; } }
  else { if (d.hp <= 0) G.opp.dead = true; if (d.by === G.sid) { $('hit').style.opacity = 1; setTimeout(() => $('hit').style.opacity = 0, 150); tone(1200, .06, .15, 'square'); } }
  updHud();
});

/* ---------- HUD ---------- */
function updHud() {
  if (!G) return; const hp = Math.max(0, G.hp);
  $('hpf').style.width = hp / 150 * 100 + '%'; $('hpf').style.background = hp > 75 ? '#4cd964' : hp > 40 ? '#f5c542' : '#ff4040'; $('hptxt').textContent = `${Math.ceil(hp)} / 150`;
  const g = G.cur && G.inv.guns[G.cur]; $('ammo').innerHTML = G.cur ? `${GN[G.cur]}<br><b>${g ? g.mag : 0}</b> / ${G.inv.ammo[G.cur]}` : '무기 없음';
  $('inv').innerHTML = GUNS.map((w, i) => `<div class="slot ${G.cur === w ? 'on' : G.inv.guns[w] ? '' : 'off'}">${i + 1}. ${GN[w]}<br>${G.inv.guns[w] ? G.inv.guns[w].mag + ' / ' + G.inv.ammo[w] : '-'}</div>`).join('') + `<div class="slot ${G.inv.med ? '' : 'off'}">H 구급상자<br>x${G.inv.med}</div>`;
  $('tr').innerHTML = `남은 플레이어: <b>${G.dead ? 1 : G.opp.dead ? 1 : 2}</b><br>상태: ${G.ended ? '종료' : G.dead ? '사망' : '전투 중'}`;
}

/* ---------- 입력 ---------- */
$('click').onclick = () => { ac().resume(); renderer.domElement.requestPointerLock(); };
let lockAt = 0;
function releaseInput() { keys = {}; mouseDown = false; ads = false; }
addEventListener('blur', releaseInput);
document.addEventListener('pointerlockchange', () => { locked = document.pointerLockElement === renderer.domElement; lockAt = performance.now(); if (!locked) releaseInput(); if (G && !G.ended) $('click').classList.toggle('hide', locked); });
addEventListener('mousemove', e => { if (!locked || !G || G.dead || performance.now() - lockAt < 150) return;
  if (Math.abs(e.movementX) > 150 || Math.abs(e.movementY) > 150) return; const k = camera.fov / 75 * .0022; yaw -= e.movementX * k; pitch = Math.max(-1.45, Math.min(1.45, pitch - e.movementY * k)); });
addEventListener('mousedown', e => { if (!locked || !G) return; if (e.button === 0) { mouseDown = true; tryShoot(); } if (e.button === 2) ads = true; });
addEventListener('mouseup', e => { if (e.button === 0) mouseDown = false; if (e.button === 2) ads = false; });
addEventListener('contextmenu', e => e.preventDefault());
addEventListener('keyup', e => keys[e.code] = false);
addEventListener('keydown', e => {
  keys[e.code] = true; if (!G || !locked || G.dead) return;
  if (e.code === 'KeyR' && G.cur) socket.emit('reload', G.cur);
  if (e.code === 'KeyH') socket.emit('heal');
  if (e.code === 'KeyE') interact();
  const n = { Digit1: 'm16', Digit2: 'k2', Digit3: 'sniper' }[e.code];
  if (n && G.inv.guns[n] && G.drive === null) { G.cur = n; updHud(); }
});
function nearest() {
  let best = null, bd = 1e9; const P = G.pos;
  G.items.forEach(i => { const d = Math.hypot(i.d.x - P.x, i.d.z - P.z); if (d < 3.5 && d < bd) { bd = d; best = { k: 'item', o: i }; } });
  G.vehs.forEach(v => { const d = Math.hypot(v.d.x - P.x, v.d.z - P.z); if (!v.d.driver && d < 4.5 && d < bd) { bd = d; best = { k: 'veh', o: v }; } });
  return best;
}
function interact() {
  if (G.drive !== null) {
    const v = G.vehs[G.drive], d = v.d; socket.emit('veh_exit'); G.drive = null; engineOff();
    G.pos.set(d.x + Math.cos(d.ry) * 2.4, H(d.x, d.z), d.z - Math.sin(d.ry) * 2.4); G.vy = 0; return;
  }
  const n = nearest(); if (!n) return;
  if (n.k === 'item') socket.emit('pickup', n.o.d.id);
  else socket.emit('veh_enter', n.o.d.id, ok => { if (ok && G && G.drive === null) { G.drive = n.o.d.id; G.spd = 0; yaw = n.o.d.ry; ads = false; engineOn(); } });
}
function tryShoot() {
  if (!G || G.dead || G.ended || G.drive !== null || !G.cur) return;
  const w = G.cur, g = G.inv.guns[w], now = performance.now();
  if (now < G.reloadUntil || now - G.lastShot < GAP[w]) return;
  if (!g || g.mag <= 0) { G.lastShot = now; tone(200, .04, .2, 'square'); return; }
  G.lastShot = now; g.mag--; updHud(); gunSnd(w, 1);
  const dir = new THREE.Vector3(); camera.getWorldDirection(dir);
  socket.emit('shoot', { w, dir: [dir.x, dir.y, dir.z] });
  pitch += REC[w] * (ads ? .6 : 1); yaw += (Math.random() - .5) * REC[w]; vmKick = 1; G.muz = .05; flashLight.intensity = 2;
}

/* ---------- 이동 ---------- */
function updateFoot(dt) {
  const P = G.pos; let f = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0), s = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0);
  if (G.dead) f = s = 0;
  const sp = (keys.ShiftLeft && f > 0 ? 8.5 : 5.5) * (ads ? .5 : 1), sn = Math.sin(yaw), cs = Math.cos(yaw);
  let dx = -sn * f + cs * s, dz = -cs * f - sn * s; const l = Math.hypot(dx, dz); if (l > 0) { dx /= l; dz /= l; }
  P.x += dx * sp * dt; P.z += dz * sp * dt; collide(P); P.x = Math.max(-S + 2, Math.min(S - 2, P.x)); P.z = Math.max(-S + 2, Math.min(S - 2, P.z));
  const gy = H(P.x, P.z);
  if (keys.Space && G.grounded && !G.dead) { G.vy = 6.5; G.grounded = false; }
  G.vy -= 20 * dt; P.y += G.vy * dt;
  if (P.y <= gy || (G.grounded && G.vy <= 0 && P.y - gy < .5)) { P.y = gy; G.vy = 0; G.grounded = true; } else G.grounded = false;
  G.moving = l > 0;
  if (G.moving && G.grounded) { G.stepT += dt; if (G.stepT > (sp > 6 ? .3 : .42)) { G.stepT = 0; burst(.07, 500, .12); } }
}
function updateDrive(dt) {
  const v = G.vehs[G.drive], d = v.d, car = d.type === 'car', mx = car ? 28 : 10, acc = car ? 14 : 6;
  const f = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0);
  if (keys.Space) G.spd -= Math.sign(G.spd) * Math.min(Math.abs(G.spd), 30 * dt);
  else if (f) G.spd += f * acc * dt; else G.spd -= Math.sign(G.spd) * Math.min(Math.abs(G.spd), 3 * dt);
  G.spd = Math.max(-mx * .3, Math.min(mx, G.spd));
  d.ry += ((keys.KeyA ? 1 : 0) - (keys.KeyD ? 1 : 0)) * Math.min(1, Math.abs(G.spd) / 5) * Math.sign(G.spd) * (car ? 1.2 : 1.6) * dt;
  d.x -= Math.sin(d.ry) * G.spd * dt; d.z -= Math.cos(d.ry) * G.spd * dt; collide(d, car ? 1.4 : .6);
  d.x = Math.max(-S + 3, Math.min(S - 3, d.x)); d.z = Math.max(-S + 3, Math.min(S - 3, d.z)); d.y = H(d.x, d.z);
  v.mesh.position.set(d.x, d.y, d.z); v.mesh.rotation.y = d.ry; G.pos.set(d.x, d.y, d.z); G.moving = Math.abs(G.spd) > .5;
  if (engine) engine.o.frequency.value = 45 + Math.abs(G.spd) * (car ? 5 : 9);
}

/* ---------- 메인 루프 ---------- */
let lastT = performance.now();
function loop(now) {
  requestAnimationFrame(loop); const dt = Math.min((now - lastT) / 1000, .05); lastT = now; if (!G) return;
  if (!G.ended && locked) {
    G.drive !== null ? updateDrive(dt) : updateFoot(dt);
    if (mouseDown && G.cur && AUTO[G.cur]) tryShoot();
    if (now - lastSend > 50) {
      lastSend = now; const vd = G.drive !== null ? G.vehs[G.drive].d : null;
      socket.volatile.emit('move', { x: G.pos.x, y: G.pos.y, z: G.pos.z, ry: yaw, pitch, w: G.cur, mv: !!G.moving, vry: vd ? vd.ry : 0 });
    }
  }
  // 카메라
  const eye = G.dead ? .4 : G.drive !== null ? (G.vehs[G.drive].d.type === 'car' ? 1.4 : 1.7) : 1.6;
  camera.position.set(G.pos.x, G.pos.y + eye, G.pos.z); camera.rotation.set(pitch, yaw, G.dead ? .6 : 0);
  const scoped = ads && G.cur === 'sniper' && G.drive === null, tf = scoped ? 16 : ads ? 55 : 75;
  fov += (tf - fov) * Math.min(1, dt * 12); camera.fov = fov; camera.updateProjectionMatrix();
  $('scope').style.display = scoped && adsT > .8 ? 'block' : 'none'; $('cross').style.display = scoped ? 'none' : 'block';
  adsT += ((ads ? 1 : 0) - adsT) * Math.min(1, dt * 12);
  // 총기 뷰모델
  GUNS.forEach(n => vms[n].visible = n === G.cur && G.drive === null && !G.dead && !(scoped && adsT > .8));
  const vm = G.cur && vms[G.cur];
  if (vm) {
    vmKick *= Math.max(0, 1 - dt * 14); const rp = Math.max(0, (G.reloadUntil - now) / 1000), rl = rp > 0 ? Math.sin(Math.min(1, (1 - rp / 2.2)) * Math.PI) : 0;
    const bob = G.moving && G.grounded ? Math.sin(now / 110) * .008 : 0;
    vm.position.set(.2 * (1 - adsT) + bob, -.2 + .07 * adsT - rl * .18 + Math.abs(bob), -.42 + .1 * adsT + vmKick * .06); vm.rotation.set(vmKick * .05 + rl * .6, 0, 0);
    G.muz -= dt; vm.userData.muz.visible = G.muz > 0; if (G.muz <= 0) flashLight.intensity = 0;
  }
  // 상대 / 차량 보간
  const o = G.opp, t = o.t, k = 1 - Math.exp(-15 * dt), m = o.mesh;
  if (t.veh !== null && G.vehs[t.veh]) {
    const vm2 = G.vehs[t.veh]; vm2.mesh.position.lerp(new THREE.Vector3(t.x, t.y, t.z), k); vm2.mesh.rotation.y = t.vry; vm2.d.x = t.x; vm2.d.z = t.z; vm2.d.ry = t.vry; m.visible = false;
  } else {
    m.visible = true; m.position.lerp(new THREE.Vector3(t.x, t.y, t.z), k);
    let dr = t.ry - m.rotation.y; dr = Math.atan2(Math.sin(dr), Math.cos(dr)); m.rotation.y += dr * k;
    const sw = t.mv ? Math.sin(now / 130) * .7 : 0; m.userData.l1.rotation.x = sw; m.userData.l2.rotation.x = -sw;
    GUNS.forEach(n => m.userData.guns[n].visible = n === t.w); m.rotation.z += ((o.dead ? Math.PI / 2 : 0) - m.rotation.z) * k;
  }
  // 아이템 회전 / 트레이서 / 프롬프트 / 태양
  G.items.forEach(i => i.mesh.rotation.y += dt);
  G.tracers = G.tracers.filter(tr => { tr.t -= dt; if (tr.t <= 0) { scene.remove(tr.m); return false; } return true; });
  const nr = !G.dead && !G.ended && nearest(), pr = $('prompt');
  if (G.drive !== null) { pr.textContent = 'E: 하차 · WASD 운전 · Space 브레이크'; pr.classList.remove('hide'); }
  else if (nr) { pr.textContent = nr.k === 'item' ? `E: ${ITEM_NAME[nr.o.d.type]} 획득` : `E: ${nr.o.d.type === 'car' ? '자동차' : '자전거'} 탑승`; pr.classList.remove('hide'); } else pr.classList.add('hide');
  const rp = (G.reloadUntil - now) / 1000; $('msg').textContent = rp > 0 ? 'RELOADING...' : '';
  sun.target.position.copy(G.pos); sun.position.set(G.pos.x + 80, G.pos.y + 120, G.pos.z + 40);
  renderer.render(scene, camera);
}
requestAnimationFrame(loop);
