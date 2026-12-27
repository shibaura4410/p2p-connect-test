'use strict';
// 直接通信の部分。画面には触らない。紹介役(PeerServer)には接続の相談だけを送る。
const SLOTS = 4, FAIL_MS = 20000, SILENT_MS = 2500, RETRY_MS = 8000, MAX_RETRY = 6, GLARE_MS = 2000, CHECK_MS = 1000;
const SIGNAL = 'wss://0.peerjs.com/peerjs?key=peerjs&version=1.5.5';
const ICE = { iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] };
const rnd = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');

class Net {
  constructor({ room, info, store, on }) {
    Object.assign(this, { room, info, store, on });
    this.peers = new Map(); this.queue = []; this.closed = false; this.wsFails = 0;
    const s = store.get(); this.slot = s ? s.slot : 1; this.token = s ? s.token : rnd(16);
    this.tick = setInterval(() => this.watch(), 500);
  }
  id(slot) { return `ct-${this.room}-${slot}`; }

  // ---- 紹介役との通信 ----
  open() {
    if (this.closed) return;
    clearTimeout(this.wsTimer);
    if (this.ws) { this.ws.onclose = this.ws.onmessage = null; try { this.ws.close(); } catch {} }
    this.ready = false;
    const ws = this.ws = new WebSocket(`${SIGNAL}&id=${this.id(this.slot)}&token=${this.token}`);
    this.wsTimer = setTimeout(() => { if (ws === this.ws && !this.ready) this.wsLost(); }, 10000);
    ws.onmessage = e => { if (ws === this.ws) { let m; try { m = JSON.parse(e.data); } catch { return; } this.onSignal(m); } };
    ws.onclose = () => { if (ws === this.ws) this.wsLost(); };
  }
  wsLost() {
    if (this.closed) return;
    clearTimeout(this.wsTimer);
    const was = this.ready; this.ready = false;
    if (this.ws) { this.ws.onclose = this.ws.onmessage = null; try { this.ws.close(); } catch {} this.ws = null; }
    this.wsFails++;
    if (!was) this.on('signal', this.wsFails > 2 ? 'fail' : 'retry');
    this.wsTimer = setTimeout(() => this.open(), Math.min(1000 * 2 ** this.wsFails, 15000));
  }
  onSignal(m) {
    this.on('raw', m);
    if (m.type === 'OPEN') {
      clearTimeout(this.wsTimer); this.ready = true; this.wsFails = 0;
      this.store.set({ slot: this.slot, token: this.token });
      this.on('signal', 'open');
      const q = this.queue; this.queue = []; q.forEach(x => this.raw(x));
      for (let s = 1; s <= SLOTS; s++) if (s !== this.slot && !this.alive(s) && !this.checking(s)) this.ask(s);
      return;
    }
    if (m.type === 'ID-TAKEN') {
      clearTimeout(this.wsTimer);
      this.ws.onclose = this.ws.onmessage = null; this.ws.close(); this.ws = null;
      if (this.slot >= SLOTS) { this.closed = true; this.on('signal', 'full'); return; }
      this.slot++; this.token = rnd(16); this.open(); return;
    }
    if (m.type === 'ERROR' || m.type === 'INVALID-KEY') { this.wsLost(); return; }
    const x = m.src && m.src.match(/^ct-(.+)-([1-4])$/);
    if (!x || x[1] !== this.room || +x[2] === this.slot) return;
    const slot = +x[2], p = m.payload, peer = this.peers.get(slot);
    if (m.type === 'EXPIRE') { if (peer && !peer.connected && !peer.hasRemote) this.drop(peer); return; }
    if (!p) return;
    if (m.type === 'OFFER' && p.sdp) {
      // 同時に申し込んだ時は、番号の大きい方の申し込みを使う
      if (peer && this.waiting(peer, GLARE_MS) && this.slot > slot) return;
      if (peer) peer.away = false;
      this.answer(slot, p); return;
    }
    if (!peer || peer.cid !== p.connectionId || !peer.pc) return;
    if (m.type === 'ANSWER' && p.sdp) this.remote(peer, p.sdp).catch(() => this.fail(peer));
    if (m.type === 'CANDIDATE' && p.candidate) { if (peer.hasRemote) peer.pc.addIceCandidate(p.candidate).catch(() => {}); else peer.ice.push(p.candidate); }
  }
  waiting(p, ms = RETRY_MS) { return !!p.mine && !p.hasRemote && Date.now() - p.began < ms; }
  // 戻った直後は、前の接続が生きているかを先に確かめる
  checking(slot) { const p = this.peers.get(slot); return !!p && p.state === 'open' && !!p.wait && Date.now() - p.wait.at < CHECK_MS; }
  drop(p) { p.cid = null; if (p.pc) { p.pc.onicecandidate = null; try { p.pc.close(); } catch {} } this.peers.delete(p.slot); this.on('change'); }
  raw(o) { if (this.ready && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); else if (this.queue.length < 100) this.queue.push(o); }
  send(slot, type, payload) { this.raw({ type, dst: this.id(slot), payload }); }

  // ---- 相手ごとの直接通信 ----
  peer(slot) {
    if (!this.peers.has(slot)) this.peers.set(slot, { slot, state: 'wait', info: {}, ice: [], retry: 0, last: 0, stops: [] });
    return this.peers.get(slot);
  }
  alive(slot) { const p = this.peers.get(slot); return !!p && p.state === 'open' && Date.now() - p.last < SILENT_MS; }
  make(slot, cid) {
    const p = this.peer(slot);
    if (p.pc) { p.pc.onicecandidate = p.pc.ondatachannel = null; if (p.dc) p.dc.onmessage = p.dc.onopen = null; try { p.pc.close(); } catch {} }
    Object.assign(p, { cid, ice: [], hasRemote: false, dc: null, state: p.connected ? 'back' : 'connecting', began: Date.now() });
    const pc = p.pc = new RTCPeerConnection(ICE);
    pc.onicecandidate = e => { if (e.candidate) this.send(slot, 'CANDIDATE', { candidate: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate, type: 'data', connectionId: cid }); };
    this.on('change');
    return p;
  }
  async offer(slot) {
    const p = this.make(slot, 'dc_' + rnd(12)), cid = p.cid; p.mine = true;
    this.wire(p, p.pc.createDataChannel('d', { ordered: false, maxRetransmits: 0 }));
    try {
      const o = await p.pc.createOffer(); await p.pc.setLocalDescription(o);
      if (p.cid === cid) this.send(slot, 'OFFER', { sdp: { type: o.type, sdp: o.sdp }, type: 'data', connectionId: cid, label: cid, reliable: false, serialization: 'json' });
    } catch { if (p.cid === cid) this.fail(p); }
  }
  async answer(slot, m) {
    const cid = m.connectionId, p = this.make(slot, cid); p.mine = false;
    p.pc.ondatachannel = e => this.wire(p, e.channel);
    try {
      await this.remote(p, m.sdp); if (p.cid !== cid) return;
      const a = await p.pc.createAnswer(); await p.pc.setLocalDescription(a);
      if (p.cid === cid) this.send(slot, 'ANSWER', { sdp: { type: a.type, sdp: a.sdp }, type: 'data', connectionId: cid });
    } catch { if (p.cid === cid) this.fail(p); }
  }
  async remote(p, sdp) {
    const pc = p.pc; await pc.setRemoteDescription(sdp); if (p.pc !== pc) return;
    p.hasRemote = true; p.ice.splice(0).forEach(c => pc.addIceCandidate(c).catch(() => {}));
  }
  wire(p, dc) {
    p.dc = dc; const cid = p.cid;
    const up = () => {
      if (p.cid !== cid || p.state === 'open') return;
      p.first = !p.connected;
      Object.assign(p, { state: 'open', connected: true, retry: 0, last: Date.now(), took: Date.now() - p.began, asked: 0 });
      this.on('change'); [1500, 4000].forEach(ms => setTimeout(() => p.cid === cid && this.stats(p), ms));
      const hi = n => { if (p.cid === cid && n) { this.data(p, { t: 'info', info: this.info }); setTimeout(hi, 400, n - 1); } }; hi(5);
      setTimeout(() => { if (p.first && p.cid === cid) { p.first = false; this.on('log', `${this.nameOf(p)}と直接つながりました（${(p.took / 1000).toFixed(1)}秒）`); } }, 1200);
    };
    dc.onopen = up; if (dc.readyState === 'open') up();
    dc.onmessage = e => { if (p.cid !== cid) return; let m; try { m = JSON.parse(e.data); } catch { return; } up(); this.onData(p, m); };
  }
  nameOf(p) { return String((p.info && p.info.name) || `${p.slot}番`).slice(0, 8) + 'さん'; }
  onData(p, m) {
    const now = Date.now(), gap = now - p.last;
    p.last = now; if (m.t !== 'hide' && now - (p.hideAt || 0) > 1500) p.away = false;
    if (p.silent) {
      p.silent = false; p.stops.push(gap);
      this.on('log', `${this.nameOf(p)}から${(gap / 1000).toFixed(1)}秒ぶりに届きました`);
      this.on('change');
    }
    if (p.wait) { const w = p.wait; p.wait = null; const ms = now - w.at;
      this.on('back', { p, ms, away: w.away, kept: w.cid === p.cid }); }
    if (m.t === 'ping') this.data(p, { t: 'pong', at: m.at });
    if (m.t === 'pong') p.rtt = Math.max(0, now - m.at);
    if (m.t === 'info' && m.info) { p.info = { name: String(m.info.name || '').slice(0, 8), net: String(m.info.net || '').slice(0, 6) }; }
    if (m.t === 'pos') { p.x = +m.x; p.y = +m.y; }
    if (m.t === 'hide') { p.away = true; p.hideAt = now; this.on('log', `${this.nameOf(p)}が画面を離れました`); this.on('change'); }
  }
  data(p, o) { if (p.dc && p.dc.readyState === 'open' && p.dc.bufferedAmount < 65536) try { p.dc.send(JSON.stringify(o)); } catch {} }
  all(o) { this.peers.forEach(p => this.data(p, o)); }
  fail(p) { p.state = 'fail'; this.on('log', `${this.nameOf(p)}とは直接つながりませんでした`); this.on('change'); }
  ask(slot) { const p = this.peer(slot); if (this.waiting(p)) return; p.asked = Date.now(); this.offer(slot); }

  watch() {
    const now = Date.now();
    if (this.ready && now - (this.beat || 0) > 5000) { this.beat = now; this.raw({ type: 'HEARTBEAT' }); }
    this.peers.forEach(p => {
      if (p.state === 'open') {
        this.data(p, { t: 'ping', at: now });
        if (!p.silent && now - p.last > SILENT_MS) { p.silent = true; const after = p.away ? `（離れて${(Math.max(0, p.last - p.hideAt) / 1000).toFixed(1)}秒後が最後）` : ''; this.on('log', `${this.nameOf(p)}から届かなくなりました${after}`); this.on('change'); }
      }
      if ((p.state === 'connecting' || p.state === 'back') && now - p.began > FAIL_MS) {
        if (p.connected && (p.away || p.retry < MAX_RETRY)) { p.state = 'back'; p.began = now; } else if (p.connected || p.hasRemote) this.fail(p); else this.drop(p);
      }
      // 一度つながった相手が黙ったら、小さい番号の側からも大きい番号の側からも頼み直す
      // 画面を離れた相手は待つ。戻った側から申し込む
      const quiet = p.connected && !p.away && now - p.last > RETRY_MS;
      if (quiet && this.ready && !document.hidden && p.retry < MAX_RETRY && now - (p.asked || 0) > RETRY_MS) { p.retry++; this.ask(p.slot); }
    });
  }
  // 画面に戻った時
  resume(away) {
    const at = Date.now();
    if (away > 3000 || !this.ready) this.open();
    this.peers.forEach(p => {
      if (!p.connected) return;
      p.retry = 0; p.wait = { at, away, cid: p.cid };
      this.data(p, { t: 'ping', at });
      setTimeout(() => { if (p.wait && p.wait.at === at && !(p.state !== 'open' && this.waiting(p))) this.ask(p.slot); }, CHECK_MS);
    });
  }
  async stats(p) {
    if (p.state !== 'open' || !p.pc.getStats) return;
    try {
      const r = await p.pc.getStats(); let pair;
      r.forEach(s => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = r.get(s.selectedCandidatePairId); });
      if (!pair) r.forEach(s => { if (s.type === 'candidate-pair' && s.state === 'succeeded' && (s.nominated || s.selected)) pair = s; });
      if (pair) { const a = r.get(pair.localCandidateId), b = r.get(pair.remoteCandidateId); p.path = `${a ? a.candidateType : '?'}/${b ? b.candidateType : '?'}`; this.on('change'); }
    } catch {}
  }
  stop() { this.closed = true; clearInterval(this.tick); clearTimeout(this.wsTimer); if (this.ws) { this.ws.onclose = null; this.ws.close(); } this.peers.forEach(p => p.pc && p.pc.close()); }
}
if (typeof module !== 'undefined') module.exports = { Net, rnd };
