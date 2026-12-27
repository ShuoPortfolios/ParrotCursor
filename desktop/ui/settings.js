// 設定視窗：每次更動立刻儲存，畫面上的鸚鵡馬上跟著變。
'use strict';

(async () => {
  const { core, event } = window.__TAURI__;
  const $ = (id) => document.getElementById(id);
  const fail = (e) => { $('error').hidden = false; $('error').textContent = '沒有存成功：' + e; };
  const casts = [...Object.entries(Parrot.SPECIES).map(([k, v]) => [k, v.label, [k]]), ['trio', '三隻一起', Object.keys(Parrot.SPECIES)]];
  $('casts').insertAdjacentHTML('beforeend', casts.map(([k, label]) => `<label class="pick"><input type="radio" name="cast" value="${k}"><canvas width="360" height="184"></canvas><span>${label}</span></label>`).join(''));

  // 每張卡片畫出本尊
  const source = document.createElement('canvas'), renderer = new Parrot.Renderer(source);
  renderer.resize(400, 1);
  document.querySelectorAll('.pick canvas').forEach((card, i) => {
    const g = card.getContext('2d'), names = casts[i][2], n = names.length, px = n > 1 ? 270 : 330;
    names.forEach((name, j) => {
      const sp = Parrot.SPECIES[name], x = card.width / 2 + (j - (n - 1) / 2) * 100 - (n > 1 ? 0 : 10);
      renderer.draw(Parrot.solve(Parrot.pose({ t: j, heading: -42 * Parrot.rad }, sp), sp), sp);
      g.drawImage(source, x - px / 2, 172 - px / 2 - (Parrot.CENTER_V / Parrot.BOX) * px, px, px); // 腳站在同一條線上
    });
  });

  const voice = new Parrot.Voice();
  const hear = () => { const names = casts.find(([k]) => k === s.cast)[2]; voice.sample({ species: Parrot.SPECIES[names[Math.floor(Math.random() * names.length)]] }); };

  let s = null;
  const sizeKey = () => (s.cast === 'trio' ? 'trio_size' : 'size');
  const show = (next) => {
    s = next;
    document.querySelector(`[name=cast][value=${s.cast}]`).checked = true;
    $('size').value = s[sizeKey()];
    $('sleep').value = s.sleep;
    $('size-out').value = s[sizeKey()] + ' px';
    $('sleep-out').value = s.sleep + ' 秒';
    $('sound').checked = s.sound;
    $('chatty').checked = s.chatty;
    $('volume').value = s.volume;
    $('volume-out').value = s.volume + '%';
    $('sound-more').className = s.sound ? '' : 'off';
    for (const id of ['chatty', 'volume', 'hear']) $(id).disabled = !s.sound;
    voice.set(s.sound, s.chatty, s.volume);
    $('dot').checked = s.dot;
    $('hide_fullscreen').checked = s.hide_fullscreen;
  };
  await event.listen('settings', ({ payload }) => show(payload)); // 從系統匣改的也會同步過來
  await event.listen('status', ({ payload: [, contested] }) => { $('contested').hidden = !contested; });
  show(await core.invoke('load'));
  $('autostart').checked = await core.invoke('autostart', {});

  $('hear').addEventListener('click', hear);
  $('volume').addEventListener('change', hear); // 放開滑桿時叫一聲，馬上知道多大聲
  document.querySelector('main').addEventListener('input', async ({ target }) => {
    try {
      if (target.id === 'autostart') { target.checked = await core.invoke('autostart', { on: target.checked }); return; }
      const next = { ...s };
      if (target.name === 'cast') next.cast = target.value;
      else if (target.id === 'size') next[sizeKey()] = +target.value;
      else if (target.id === 'sleep' || target.id === 'volume') next[target.id] = +target.value;
      else next[target.id] = target.checked;
      show(next);
      await core.invoke('save', { settings: next });
      $('error').hidden = true;
    } catch (e) { fail(e); }
  });
})();
