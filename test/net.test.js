// 紹介役と WebRTC を真似た部品で、入室・満員・つなぎ直しの流れを確かめる
const assert = require('assert');
const clients = new Map(); let netDown = new Set();
global.document = { hidden: false };
global.WebSocket = class { constructor(u) { const p = new URL(u).searchParams; this.id = p.get('id'); this.token = p.get('token'); this.readyState = 0;
    setTimeout(() => { const c = clients.get(this.id); if (c && c.token !== this.token) return this.rx({ type: 'ID-TAKEN' }); clients.set(this.id, this); this.readyState = 1; this.rx({ type: 'OPEN' }); }, 5); }
  rx(m) { this.onmessage && this.onmessage({ data: JSON.stringify(m) }); }
  send(s) { const m = JSON.parse(s); if (m.type === 'HEARTBEAT') return; if ((m.type === 'OFFER' || m.type === 'ANSWER') && !(m.payload.sdp && m.payload.connectionId)) { this.close(); this.onclose && this.onclose(); return; } const d = clients.get(m.dst); setTimeout(() => d ? d.rx({ ...m, src: this.id }) : this.rx({ type: 'EXPIRE', src: m.dst }), 5); }
  close() { this.readyState = 3; if (clients.get(this.id) === this) clients.delete(this.id); } };
const pcs = new Map(); let n = 0, block = false;
class DC { constructor(pc) { this.pc = pc; this.readyState = 'connecting'; this.bufferedAmount = 0; } send(s) { const o = this.other; if (o && !this.pc.dead && !o.pc.dead) setTimeout(() => o.onmessage && o.onmessage({ data: s }), 2); } }
global.RTCPeerConnection = class { constructor() { this.n = ++n; pcs.set(this.n, this); } createDataChannel() { return this.dc = new DC(this); }
  async createOffer() { return { type: 'offer', sdp: '' + this.n }; } async createAnswer() { return { type: 'answer', sdp: '' + this.n }; } async setLocalDescription() {}
  async setRemoteDescription(d) { const o = pcs.get(+d.sdp); if (d.type === 'offer') { this.o = o; return; } if (block) return;
    const a = this.dc, b = new DC(o); a.other = b; b.other = a; a.readyState = b.readyState = 'open'; o.ondatachannel && o.ondatachannel({ channel: b }); a.onopen && a.onopen(); }
  async addIceCandidate() {} close() { this.dead = true; } async getStats() { return new Map(); } };
const { Net } = require('../net.js'); const wait = ms => new Promise(r => setTimeout(r, ms));
const mk = (room, name) => { let s; const ev = []; const x = new Net({ room, info: { name }, store: { get: () => s, set: v => s = v }, on: (t, v) => ev.push([t, v]) }); x.ev = ev; x.open(); return x; };
const ok = (x, k) => [...x.peers.values()].filter(p => p.state === 'open').length === k;
(async () => {
  const a = mk('r1', 'A'); await wait(40); const b = mk('r1', 'B'), c = mk('r1', 'C'), d = mk('r1', 'D'); await wait(300);
  assert.deepEqual([a, b, c, d].map(x => x.slot).sort(), [1, 2, 3, 4]); [a, b, c, d].forEach(x => assert(ok(x, 3), 'mesh')); console.log('ok 4人が全員つながる');
  const e = mk('r1', 'E'); await wait(100); assert(e.ev.some(v => v[0] === 'signal' && v[1] === 'full')); e.stop(); console.log('ok 5人目は満員');
  const f = mk('r2', 'F'); await wait(100); assert.equal(f.peers.size, 0); f.stop(); console.log('ok 別の部屋とは混ざらない');
  for (const [who, nm] of [[a, '小さい番号'], [d, '大きい番号']]) {
    who.peers.forEach(p => p.pc.dead = true); await wait(3200); assert([a, b, c, d].filter(x => x !== who).every(x => x.peers.get(who.slot).silent), 'silent');
    who.resume(5000); await wait(2200); [a, b, c, d].forEach(x => assert(ok(x, 3), 'back')); const bk = who.ev.filter(v => v[0] === 'back'); assert.equal(bk.length, 3); assert(bk.every(v => !v[1].kept)); console.log(`ok ${nm}の人が離れて戻ると、つなぎ直す`, Math.round(bk[0][1].ms)); }
  for (const w of [a, d]) { // 離れたと伝えた相手には申し込まず、戻った側から短い時間でつながる
    const rest = [a, b, c, d].filter(x => x !== w), cids = rest.map(x => x.peers.get(w.slot).cid); w.all({ t: 'hide' }); await wait(20); w.peers.forEach(p => p.pc.dead = true); clearInterval(w.tick); await wait(3000);
    rest.forEach((x, i) => { const p = x.peers.get(w.slot); p.last -= 20000; assert(p.silent && p.away); }); await wait(700); rest.forEach((x, i) => assert.equal(x.peers.get(w.slot).cid, cids[i], '離れた相手に申し込まない'));
    w.tick = setInterval(() => w.watch(), 500); w.ev.length = 0; w.peers.forEach(p => { p.last = 0; }); w.resume(20000); await wait(1800); [a, b, c, d].forEach(x => assert(ok(x, 3), 'hide-back')); const bk = w.ev.filter(v => v[0] === 'back'); assert.equal(bk.length, 3); assert(bk.every(v => v[1].ms < 1700)); rest.forEach(x => assert(x.peers.get(w.slot).stops.length && !x.peers.get(w.slot).away)); }
  console.log('ok 画面を離れた相手は待ち、戻った側からつなぎ直す');
  { [a, d].forEach(w => w.peers.forEach(p => p.pc.dead = true)); await wait(3000); a.resume(5000); d.resume(5000); await wait(2600); [a, b, c, d].forEach(x => assert(ok(x, 3), 'glare')); console.log('ok 2人が同時に戻ってもつながる'); }
  b.ev.length = 0; b.resume(1000); await wait(300); assert(b.ev.filter(v => v[0] === 'back').every(v => v[1].kept)); console.log('ok 切れていなければそのまま再開');
  [a, b, c, d].forEach(x => x.stop()); block = true; const g = mk('r3', 'G'); await wait(30); const h = mk('r3', 'H'); await wait(100); g.peers.get(2).began -= 21000; h.peers.forEach(p => { p.hasRemote = true; p.began -= 21000; }); await wait(700); assert.equal(h.peers.get(1).state, 'fail'); assert.equal(g.peers.get(2).state, 'fail'); g.stop(); h.stop(); console.log('ok つながらない時は失敗と出る');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
