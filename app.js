'use strict';
(() => {
  const $ = id => document.getElementById(id), q = new URLSearchParams(location.search);
  const COLORS = ['#2f6fde', '#d9622b', '#2e9a5b', '#a24bc4'];

  // 1台の画面の中に2人分を並べる確認用（?self=1）
  if (q.has('self')) {
    $('enter').hidden = true; $('self').hidden = false; const room = rnd(10);
    ['a', 'b'].forEach((me, i) => { const f = document.createElement('iframe'); f.title = me; f.src = `./?me=${me}${q.has('debug') ? '&debug=1' : ''}&t=${Date.now()}#r=${room}`; setTimeout(() => $('self').append(f), i * 1500); });
    return;
  }
  const me = q.get('me') || '';
  const box = { get(k) { try { return JSON.parse(sessionStorage.getItem(k + me)); } catch { return null; } }, set(k, v) { try { sessionStorage.setItem(k + me, JSON.stringify(v)); } catch {} } };
  let room = (location.hash.match(/^#r=([a-z0-9]{6,20})$/) || [])[1], net, lines = [], backs = [], pos = { x: Math.random() * .6 + .2, y: Math.random() * .6 + .2 }, hiddenAt = 0, lock;
  if (room) $('go').textContent = '部屋に入る';
  const saved = box.get('info'); if (saved) { $('name').value = saved.name; }

  const log = t => { lines.push(`${new Date().toLocaleTimeString('ja-JP', { hour12: false })} ${t}`); if (lines.length > 200) lines.shift();
    const li = document.createElement('li'); li.textContent = lines[lines.length - 1]; $('log').prepend(li); while ($('log').children.length > 60) $('log').lastChild.remove(); };
  const STATE = { wait: '相手を待っています', connecting: 'つないでいます', back: 'つなぎ直しています', fail: '直接つながりませんでした' };
  const stateOf = p => p.away && (p.silent || p.state !== 'open') ? '相手が画面を離れています' : p.state === 'open' ? (p.silent ? '今は届いていません' : '直接つながっています') : STATE[p.state];
  const stopsOf = p => [...p.stops.map(s => `${(s / 1000).toFixed(1)}秒`), ...(p.silent ? [`今も途切れ中（${((Date.now() - p.last) / 1000).toFixed(0)}秒）`] : [])].join('、') || 'なし';
  function draw() {
    if (!net) return; const ul = $('peers'); ul.textContent = '';
    const list = [...net.peers.values()].filter(p => p.connected || p.hasRemote).sort((a, b) => a.slot - b.slot);
    if (!list.length) { const li = document.createElement('li'); li.textContent = 'まだ1人です。招待して、友だちが入るのを待ちます。'; ul.append(li); }
    list.forEach(p => { const li = document.createElement('li'), b = document.createElement('b'), s = document.createElement('span');
      b.textContent = net.nameOf(p) + (p.info.net ? `（${String(p.info.net).slice(0, 6)}）` : '');
      s.textContent = stateOf(p) + (p.state === 'open' && !p.silent && p.rtt != null ? `・往復${p.rtt}ミリ秒` : '');
      li.append(b, s); ul.append(li); });
  }
  const awake = async () => { try { lock = await navigator.wakeLock.request('screen'); } catch {} };

  function start(info) {
    if (!room) { room = rnd(10); history.replaceState(null, '', `${location.pathname}${location.search}#r=${room}`); }
    box.set('info', info);
    $('enter').hidden = true; $('room').hidden = false; awake();
    net = new Net({ room, info, store: { get: () => box.get('slot-' + room), set: v => box.set('slot-' + room, v) },
      on(type, v) {
        if (type === 'raw') { if (q.has('debug')) log(`受信 ${v.type} ${v.src || ''} ${(v.payload && (v.payload.connectionId || v.payload.msg)) || ''} 部屋${room} 番号${net.slot}`); return; }
        if (type === 'log') log(v);
        if (type === 'signal') { $('status').textContent = { open: `部屋に入りました（あなたは${net.slot}番）`, retry: '紹介役につなぎ直しています', fail: '紹介役につながりません。通信を確かめてください', full: 'この部屋は4人でいっぱいです' }[v]; if (v !== 'open') log($('status').textContent); }
        if (type === 'back') { backs.push({ name: net.nameOf(v.p), ms: v.ms, away: v.away, kept: v.kept }); log(`${(v.away / 1000).toFixed(0)}秒離れて戻り、${net.nameOf(v.p)}と${(v.ms / 1000).toFixed(1)}秒で${v.kept ? '再開（つながったまま）' : 'つなぎ直し'}`); }
        draw();
      } });
    net.open(); draw(); setInterval(draw, 1000);
    setInterval(() => net.all({ t: 'pos', x: pos.x, y: pos.y }), 66);
    requestAnimationFrame(paint);
  }
  const c = $('field');
  function paint() {
    const r = c.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2), w = Math.round(r.width * d), h = Math.round(r.height * d);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const g = c.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, r.width, r.height); g.textAlign = 'center'; g.font = '13px system-ui';
    const ink = getComputedStyle(document.body).color;
    const dot = (x, y, slot, name, dim) => { const X = 16 + x * (r.width - 32), Y = 16 + y * (r.height - 48); g.globalAlpha = dim ? .3 : 1; g.fillStyle = COLORS[slot - 1]; g.beginPath(); g.arc(X, Y, 14, 0, 7); g.fill(); g.fillStyle = ink; g.fillText(name, X, Y + 30); g.globalAlpha = 1; };
    net.peers.forEach(p => { if (p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1) dot(p.x, p.y, p.slot, net.nameOf(p), p.silent || p.state !== 'open'); });
    dot(pos.x, pos.y, net.slot, 'あなた', false);
    requestAnimationFrame(paint);
  }
  const move = e => { const r = c.getBoundingClientRect(), k = v => Math.min(1, Math.max(0, v)); pos = { x: k((e.clientX - r.left - 16) / (r.width - 32)), y: k((e.clientY - r.top - 16) / (r.height - 48)) }; };
  c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); move(e); });
  c.addEventListener('pointermove', e => { if (e.buttons) move(e); });

  document.addEventListener('visibilitychange', () => {
    if (!net) return;
    if (document.hidden) { hiddenAt = Date.now(); net.all({ t: 'hide' }); }
    else { const away = hiddenAt ? Date.now() - hiddenAt : 0; hiddenAt = 0; awake(); net.resume(away); }
  });
  $('form').addEventListener('submit', e => { e.preventDefault(); start({ name: $('name').value.trim() || '名なし', net: new FormData(e.target).get('net') }); });
  $('invite').addEventListener('click', async () => {
    const url = `${location.origin}${location.pathname}?openExternalBrowser=1#r=${room}`;
    if (navigator.share) { try { await navigator.share({ title: 'つながるか試すページ', url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    show(url, '招待リンクをコピーしました');
  });
  async function show(text, done) { $('out').value = text; $('out').hidden = false; try { await navigator.clipboard.writeText(text); log(done); } catch { $('out').select(); log('下の文を長押ししてコピーしてください'); } }
  $('copy').addEventListener('click', () => {
    const ps = [...net.peers.values()].filter(p => p.connected || p.hasRemote).map(p => `- ${net.nameOf(p)}（${p.info.net || '?'}）: ${stateOf(p)} / 種類 ${p.path || '?'} / 往復 ${p.rtt ?? '?'}ms / 接続 ${p.took ? (p.took / 1000).toFixed(1) + '秒' : '?'} / 途切れ ${stopsOf(p)}`);
    const bs = backs.map(b => `- ${(b.away / 1000).toFixed(0)}秒離れて、${b.name}と${(b.ms / 1000).toFixed(1)}秒で${b.kept ? '再開' : 'つなぎ直し'}`);
    show([`つながるか試した結果 ${new Date().toLocaleString('ja-JP')}`, `自分: ${net.info.name}（${net.info.net}）`, `端末: ${navigator.userAgent}`, '相手:', ...ps, '離れて戻った時:', ...(bs.length ? bs : ['- まだ']), '記録:', ...lines.slice(-40)].join('\n'), '結果をコピーしました');
  });
  $('leave').addEventListener('click', () => { net.stop(); location.reload(); });
  if (me) { $('name').value = me.toUpperCase(); document.querySelector('input[name=net]').checked = true; $('form').requestSubmit(); }
})();
