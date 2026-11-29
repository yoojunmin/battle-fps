require('dotenv').config();
const express = require('express'), http = require('http'), crypto = require('crypto');
const { Server } = require('socket.io');
const T = require('./public/terrain.js');

const app = express();
app.use(express.static(__dirname + '/public'));
app.get('/health', (q, r) => r.send('ok'));
const server = http.createServer(app), io = new Server(server);

// 총기 수치는 서버에만 신뢰한다 (클라이언트가 보낸 데미지는 사용하지 않음)
const W = { m16: { dmg: 2.5, gap: 90, mag: 30, rl: 2200, pack: 30 }, k2: { dmg: 5, gap: 110, mag: 30, rl: 2200, pack: 30 }, sniper: { dmg: 75, gap: 1000, mag: 5, rl: 3000, pack: 5 } };
const MAXHP = 150, S = T.SIZE;
const clamp = v => Math.max(-S + 2, Math.min(S - 2, v));

/* ---------- DB (Render PostgreSQL / 없으면 메모리) ---------- */
let pool = null; const mem = new Map();
async function initDb() {
  if (!process.env.DATABASE_URL) { console.log('DATABASE_URL 없음 → 메모리 저장소 사용 (재시작 시 기록 초기화)'); return; }
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false } });
  await pool.query(`
    create table if not exists players(id text primary key, nickname text not null, wins int not null default 0, losses int not null default 0, kills int not null default 0, created_at timestamptz default now());
    create unique index if not exists players_nick on players(lower(nickname));
    create table if not exists games(id serial primary key, winner_id text, loser_id text, winner_name text, loser_name text, weapon text, duration_s int, ended_at timestamptz default now());`);
  console.log('PostgreSQL 연결 완료');
}
async function register(nick, pid) {
  if (pool) {
    if (pid) { const u = (await pool.query('select * from players where id=$1', [pid])).rows[0]; if (u && u.nickname.toLowerCase() === nick.toLowerCase()) return u; }
    try { return (await pool.query('insert into players(id,nickname) values($1,$2) returning *', [crypto.randomUUID(), nick])).rows[0]; }
    catch (e) { if (e.code === '23505') return null; throw e; }
  }
  const u = mem.get(pid); if (u && u.nickname.toLowerCase() === nick.toLowerCase()) return u;
  for (const x of mem.values()) if (x.nickname.toLowerCase() === nick.toLowerCase()) return null;
  const n = { id: crypto.randomUUID(), nickname: nick, wins: 0, losses: 0, kills: 0 }; mem.set(n.id, n); return n;
}
async function getUser(id) { return pool ? (await pool.query('select * from players where id=$1', [id])).rows[0] : mem.get(id); }

/* ---------- 매칭 / 방 ---------- */
const queue = [];
const lobbyInfo = () => io.emit('lobby', { online: io.engine.clientsCount, waiting: queue.length });
const invOf = p => ({ guns: p.guns, ammo: p.ammo, med: p.med });
const other = (room, p) => room.ps.find(x => x !== p);

function makePlayer(s, x, z) {
  return { sid: s.id, uid: s.data.user.id, name: s.data.user.nickname, x, z, y: T.H(x, z), ry: 0, pitch: 0, hp: MAXHP, guns: {}, ammo: { m16: 0, k2: 0, sniper: 0 }, med: 0, veh: null, last: 0, rl: null, mv: false, w: null, t: Date.now() };
}
function makeRoom(a, b) {
  const seed = (Math.random() * 2 ** 31) | 0, r = T.rng(seed), id = crypto.randomUUID();
  const sp = [[-180, -180], [180, 180]];
  const items = []; let n = 0;
  const add = (type, x, z) => items.push({ id: n++, type, x, z, y: T.H(x, z) });
  sp.forEach(([sx, sz]) => { const k = -Math.sign(sx); add('m16', sx - k * 6, sz - k * 4); add('ammo_m16', sx - k * 8, sz - k * 6); add('k2', sx + k * 5, sz - k * 7); add('ammo_k2', sx + k * 7, sz - k * 5); add('medkit', sx - k * 3, sz + k * 6); });
  const types = ['m16', 'k2', 'sniper', 'ammo_m16', 'ammo_k2', 'ammo_sniper', 'ammo_m16', 'ammo_k2', 'medkit', 'medkit', 'sniper', 'ammo_sniper'];
  for (let i = 0; i < 36; i++) add(types[i % types.length], (r() * 2 - 1) * (S - 20), (r() * 2 - 1) * (S - 20));
  const veh = [];
  for (let i = 0; i < 6; i++) { const x = (r() * 2 - 1) * (S - 40), z = (r() * 2 - 1) * (S - 40); veh.push({ id: i, type: i < 3 ? 'car' : 'bike', x, z, y: T.H(x, z), ry: r() * 6.28, driver: null }); }
  const pa = makePlayer(a, sp[0][0], sp[0][1]), pb = makePlayer(b, sp[1][0], sp[1][1]);
  const room = { id, seed, ps: [pa, pb], items, veh, over: false, t0: Date.now(), members: 2 };
  [[a, pa, pb], [b, pb, pa]].forEach(([s, me, op]) => {
    s.join(id); s.data.room = room; s.data.p = me;
    s.emit('start', { seed, hp: MAXHP, you: { sid: me.sid, name: me.name, x: me.x, y: me.y, z: me.z }, opp: { sid: op.sid, name: op.name, x: op.x, y: op.y, z: op.z }, items, veh });
  });
}
async function endGame(room, win, lose, weapon) {
  if (room.over) return; room.over = true;
  io.to(room.id).emit('end', { winner: win.sid });
  try {
    if (pool) {
      await pool.query('update players set wins=wins+1, kills=kills+1 where id=$1', [win.uid]);
      await pool.query('update players set losses=losses+1 where id=$1', [lose.uid]);
      await pool.query('insert into games(winner_id,loser_id,winner_name,loser_name,weapon,duration_s) values($1,$2,$3,$4,$5,$6)', [win.uid, lose.uid, win.name, lose.name, weapon || null, Math.round((Date.now() - room.t0) / 1000)]);
    } else { const a = mem.get(win.uid), b = mem.get(lose.uid); if (a) { a.wins++; a.kills++; } if (b) b.losses++; }
  } catch (e) { console.error('DB 기록 실패', e.message); }
}
function leaveRoom(s) {
  const room = s.data.room, p = s.data.p; if (!room) return;
  if (!room.over) endGame(room, other(room, p), p);
  s.leave(room.id); s.data.room = null; s.data.p = null; room.members--;
}
const dropQueue = s => { const i = queue.indexOf(s); if (i >= 0) queue.splice(i, 1); };
const normDir = d => { if (!Array.isArray(d) || d.length !== 3 || !d.every(Number.isFinite)) return null; const l = Math.hypot(...d); return l < .5 ? null : d.map(v => v / l); };

io.on('connection', s => {
  lobbyInfo();
  s.on('register', async (d, cb) => {
    try {
      const nick = String(d && d.nickname || '').trim();
      if (!/^[A-Za-z0-9가-힣_]{2,12}$/.test(nick)) return cb({ error: '닉네임은 2~12자 (한글/영문/숫자/_)' });
      const u = await register(nick, d.playerId);
      if (!u) return cb({ error: '이미 사용 중인 닉네임입니다' });
      s.data.user = u; cb({ ok: true, user: u });
    } catch (e) { console.error(e); cb({ error: '서버 오류' }); }
  });
  s.on('stats', async cb => { if (s.data.user) { const u = await getUser(s.data.user.id); s.data.user = u || s.data.user; cb(s.data.user); } });
  s.on('queue', () => {
    if (!s.data.user || s.data.room || queue.includes(s)) return;
    queue.push(s); s.emit('queued');
    if (queue.length >= 2) makeRoom(queue.shift(), queue.shift());
    lobbyInfo();
  });
  s.on('unqueue', () => { dropQueue(s); lobbyInfo(); });
  s.on('leave', () => { leaveRoom(s); lobbyInfo(); });
  s.on('disconnect', () => { dropQueue(s); leaveRoom(s); lobbyInfo(); });

  s.on('move', d => {
    const p = s.data.p, room = s.data.room; if (!p || !room || room.over || p.hp <= 0 || !d) return;
    if (![d.x, d.y, d.z, d.ry, d.pitch].every(Number.isFinite)) return;
    const now = Date.now(), dt = Math.max((now - p.t) / 1000, .25), sp = Math.hypot(d.x - p.x, d.z - p.z) / dt;
    p.t = now;
    if (sp > 60) return s.emit('correct', { x: p.x, y: p.y, z: p.z });
    p.x = clamp(d.x); p.z = clamp(d.z); p.y = d.y; p.ry = d.ry; p.pitch = d.pitch; p.mv = !!d.mv; p.w = d.w;
    if (p.veh !== null) Object.assign(room.veh[p.veh], { x: p.x, y: p.y, z: p.z, ry: Number(d.vry) || 0 });
    const q = other(room, p), qs = io.sockets.sockets.get(q.sid);
    if (qs) qs.volatile.emit('opp', { x: p.x, y: p.y, z: p.z, ry: p.ry, pitch: p.pitch, w: p.w, mv: p.mv, veh: p.veh, vry: Number(d.vry) || 0 });
  });

  s.on('pickup', id => {
    const p = s.data.p, room = s.data.room; if (!p || !room || room.over || p.hp <= 0 || p.veh !== null) return;
    const i = room.items.findIndex(it => it.id === id); if (i < 0) return;
    const it = room.items[i]; if (Math.hypot(it.x - p.x, it.z - p.z) > 4.5) return;
    if (it.type === 'medkit') p.med++;
    else if (it.type.startsWith('ammo_')) { const w = it.type.slice(5); p.ammo[w] += W[w].pack; }
    else if (p.guns[it.type]) p.ammo[it.type] += W[it.type].mag;
    else p.guns[it.type] = { mag: W[it.type].mag };
    room.items.splice(i, 1);
    io.to(room.id).emit('item_gone', { id, by: p.sid }); s.emit('inv', invOf(p));
  });

  s.on('reload', w => {
    const p = s.data.p, room = s.data.room; if (!p || !room || room.over || p.hp <= 0 || !W[w]) return;
    const g = p.guns[w]; if (!g || g.mag >= W[w].mag || p.ammo[w] <= 0 || p.rl) return;
    p.rl = w; s.emit('reloading', { w, ms: W[w].rl });
    setTimeout(() => {
      if (room.over || p.rl !== w) return;
      const n = Math.min(W[w].mag - g.mag, p.ammo[w]); g.mag += n; p.ammo[w] -= n; p.rl = null; s.emit('inv', invOf(p));
    }, W[w].rl);
  });

  s.on('heal', () => {
    const p = s.data.p, room = s.data.room; if (!p || !room || room.over || p.hp <= 0 || p.med <= 0 || p.hp >= MAXHP) return;
    p.med--; p.hp = Math.min(MAXHP, p.hp + 50);
    io.to(room.id).emit('hp', { id: p.sid, hp: p.hp }); s.emit('inv', invOf(p));
  });

  // 히트스캔: 서버가 Raycast(지형 가림 + 캡슐 판정)로 적중과 데미지를 결정
  s.on('shoot', d => {
    const p = s.data.p, room = s.data.room; if (!p || !room || room.over || p.hp <= 0 || p.veh !== null || !d) return;
    const w = W[d.w], g = p.guns[d.w]; if (!w || !g) return;
    const now = Date.now(); if (p.rl || g.mag <= 0 || now - p.last < w.gap * .9) return;
    const dir = normDir(d.dir); if (!dir) return;
    p.last = now; g.mag--;
    const o = [p.x, p.y + 1.6, p.z], q = other(room, p); let end = null, hit = false;
    for (let t = 0; t < 300; t += .5) {
      const x = o[0] + dir[0] * t, y = o[1] + dir[1] * t, z = o[2] + dir[2] * t;
      if (Math.abs(x) > S || Math.abs(z) > S || y < T.H(x, z)) { end = [x, y, z]; break; }
      if (q.hp > 0) { const cy = Math.max(q.y + .1, Math.min(q.y + 1.75, y)); if (Math.hypot(x - q.x, y - cy, z - q.z) < .55) { end = [x, y, z]; hit = true; break; } }
    }
    if (!end) end = o.map((v, i) => v + dir[i] * 300);
    io.to(room.id).emit('shot', { by: p.sid, o, e: end, w: d.w });
    s.emit('inv', invOf(p));
    if (hit) {
      q.hp = Math.max(0, q.hp - w.dmg);
      io.to(room.id).emit('hit', { to: q.sid, by: p.sid, hp: q.hp, w: d.w, at: end });
      if (q.hp <= 0) endGame(room, p, q, d.w);
    }
  });

  s.on('veh_enter', (id, cb) => {
    const p = s.data.p, room = s.data.room; if (!p || !room || room.over || p.hp <= 0 || p.veh !== null) return cb && cb(false);
    const v = room.veh[id]; if (!v || v.driver || Math.hypot(v.x - p.x, v.z - p.z) > 5.5) return cb && cb(false);
    v.driver = p.sid; p.veh = id; io.to(room.id).emit('veh', { id, driver: p.sid }); cb && cb(true);
  });
  s.on('veh_exit', () => {
    const p = s.data.p, room = s.data.room; if (!p || !room || p.veh === null) return;
    const v = room.veh[p.veh]; v.driver = null; io.to(room.id).emit('veh', { id: v.id, driver: null, x: v.x, y: v.y, z: v.z, ry: v.ry }); p.veh = null;
  });
});

const PORT = process.env.PORT || 3000;
initDb().then(() => server.listen(PORT, () => console.log('서버 실행: http://localhost:' + PORT)))
  .catch(e => { console.error('DB 초기화 실패:', e.message); process.exit(1); });
