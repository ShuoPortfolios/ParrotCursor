// 覆蓋視窗：把 Rust 送來的滑鼠事件交給 Parrot.View。
'use strict';

(async () => {
  const { core, event } = window.__TAURI__;
  const CASTS = { trio: ['sun', 'ringneck', 'senegal'] };
  const CALM = 1 / 31, NAP = 1 / 16; // 沒什麼動作時每秒 30 格、全部睡著後 15 格，省電
  let settings = await core.invoke('load');
  const voice = new Parrot.Voice();
  let view = null, cast = '', size = 0, scale = 1, busy = false, busyT = 0, shown = true, looping = true, stirred = 0;

  // 大小跟著滑鼠所在螢幕的縮放倍率走，不同 DPI 的螢幕看起來才會一樣大
  const configure = () => {
    voice.set(settings.sound, settings.chatty, settings.volume);
    if (!view) return;
    if (cast !== settings.cast) { cast = settings.cast; view.setCast(CASTS[cast] || [cast]); size = 0; }
    const want = ((cast === 'trio' ? settings.trio_size : settings.size) * scale) / devicePixelRatio;
    if (want !== size) { size = want; view.setSize(want); }
    view.setSleepAfter(settings.sleep);
  };
  const begin = (x, y) => { // 第一次知道滑鼠在哪，就從旁邊飛進來
    cast = settings.cast;
    view = Parrot.demo = new Parrot.View(document.body, { cast: CASTS[cast] || [cast], x: x + (x < innerWidth / 2 ? 700 : -700), y: Math.max(80, y - 260), sleepAfter: settings.sleep, voice });
    configure();
  };

  const on = {
    move(px, py, s) {
      const x = px / devicePixelRatio, y = py / devicePixelRatio;
      scale = s;
      if (!view) begin(x, y);
      configure();
      view.flock.pointer(x, y);
    },
    down() { const f = view.flock; f.press(f.px, f.py); },
    up() { view.flock.release(); },
    tap() { on.down(); on.up(); },
    wheel() { view.flock.wheel(); },
    busy(yes) { busy = !!yes; busyT = 0; },
  };
  await event.listen('input', ({ payload: [kind, ...args] }) => { stirred = performance.now(); if (view || kind === 'move' || kind === 'busy') on[kind](...args); });
  await event.listen('settings', ({ payload }) => { settings = payload; configure(); });

  let last = performance.now(), saved = 0;
  const tick = (now) => {
    if (!shown) { looping = false; return; }
    requestAnimationFrame(tick);
    const dt = Math.max(0, now - last) / 1000; // 第一格的時間戳可能早於 last
    last = now;
    if (!view) return;
    const { members } = view.flock;
    saved += Math.min(dt, 0.05);
    const asleep = members.every((c) => c.sleeping && c.sleepT > 4);
    const calm = now - stirred > 1200 && !view.flock.scene && members.every((c) => !c.busy && c.danceAmt < 0.05);
    if (saved < (asleep ? NAP : calm ? CALM : 0)) return;
    if (busy) { // Windows 在忙：歪著頭等
      busyT += saved;
      members.forEach((c, i) => { if (!c.busy && c.sleepT < 0) c.play({ name: 'tilt', t: busyT, roll: 0.5 * Math.sin(busyT * 2.4 - i * 0.6) }); });
    }
    view.frame(saved);
    saved = 0;
  };
  requestAnimationFrame(tick);
  await event.listen('status', ({ payload: [on] }) => { // 躲起來時完全停止繪圖
    shown = on;
    if (on && !looping) { looping = true; last = performance.now(); requestAnimationFrame(tick); }
  });
  await core.invoke('load'); // 都準備好了，請 Rust 重送目前的狀態
})();
