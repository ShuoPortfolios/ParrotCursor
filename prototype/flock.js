// 一群鸚鵡：把滑鼠事件分配給每一隻，安排站位，並在閒置時導演彼此的互動。
// 只有一隻時完全交給 Controller 自己處理。
'use strict';

{
  const { Controller, PECK, ELEV, rad } = Parrot;
  const { sin, cos, hypot, sign, PI, min, max } = Math;
  const SIN = sin(ELEV);
  const clamp = (x, a = 0, b = 1) => min(b, max(a, x));
  const smooth = (a, b, x) => ((x = clamp((x - a) / (b - a))), x * x * (3 - 2 * x));
  const SIDE = { x: sin(68 * rad) * PECK.reach, y: -cos(68 * rad) * PECK.reach * SIN }; // 游標旁構得到的位置（單位）

  // 互動清單。cast：參與隻數；gap：兩隻面對面的距離（單位）；dur：秒
  const SCENES = (Parrot.SCENES = {
    groom: { label: '互相理毛', cast: 2, gap: 50, dur: 7 },
    kiss: { label: '餵食親親', cast: 2, gap: 62, dur: 4.6 },
    squabble: { label: '鬥嘴', cast: 2, gap: 62, dur: 3.4 },
    tilt: { label: '一起歪頭', cast: 3, dur: 4.4 },
    chase: { label: '繞圈追逐', cast: 3, dur: 5.5 },
  });

  const permutations = (a) => (a.length < 2 ? [a] : a.flatMap((v, i) => permutations([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [v, ...r])));

  Parrot.Flock = class {
    // width：畫面寬度，用來決定往哪一側站才不會跑出去
    constructor(names, { x = 0, y = 0, scale = 1, width = Infinity, sleepAfter = 20, random = Math.random, onPeck = () => {}, onSnore = () => {}, onSay = () => {}, onHeart = () => {}, onFeather = () => {} } = {}) {
      Object.assign(this, { random, width, onSay, onHeart, onFeather });
      this.members = names.map((name, i) => {
        const c = new Controller({ x: x + i * 60 * scale, y, scale, species: Parrot.SPECIES[name], random, onPeck, onSay, onSnore: () => onSnore(c) });
        c.solo = names.length === 1;
        c.pace = [1, 0.88, 1.1][i % 3];
        c.lag = c.solo ? 0 : [0, 0.14, 0.07][i % 3]; // 反應時間各不相同
        c.danceShift = i * 0.3;
        c.nextAct = 4 + i * 2.5;
        return c;
      });
      this.px = this.ax = x; this.py = this.ay = y; this.t = 0; this.still = 0; this.trail = [];
      this.side = 1; this.order = this.members.map((_, i) => i);
      this.scene = null; this.nextScene = 4; this.lastScene = ''; this.huddling = false;
      this.scale = scale; this.sleepAfter = sleepAfter;
    }
    get scale() { return this._scale; }
    set scale(v) { this._scale = v; this.members.forEach((c) => (c.scale = v)); }
    get sleepAfter() { return this._sleepAfter; }
    set sleepAfter(v) { this._sleepAfter = v; this.members.forEach((c) => (c.sleepAfter = v)); }
    get solo() { return this.members.length === 1; }

    // ---- 輸入 ----
    pointer(x, y) {
      if (hypot(x - this.ax, y - this.ay) > 3) { this.stir(); this.ax = x; this.ay = y; } // 累計位移，慢慢移也算有動
      this.px = x; this.py = y;
      this.trail.push([this.t, x, y]);
    }
    press(x, y) {
      this.pointer(x, y);
      this.stir();
      this.members.forEach((c) => c.stir());
      // 沒在忙的、離得最近的那隻去啄；連點時自然輪流
      const cost = (c) => hypot(c.x - x, c.y - y) + (c.peckT >= 0 || c.pending ? 90 * this.scale : 0);
      this.picked = this.members.reduce((a, b) => (cost(b) < cost(a) ? b : a));
      this.picked.press(x, y);
    }
    release() { this.members.forEach((c) => c.release()); }
    wheel() { this.stir(); this.members.forEach((c) => c.wheel()); }
    stir() { this.still = 0; this.nextScene = 3 + this.random() * 2; this.scene = null; this.huddling = false; }

    // 立刻演某個互動（檢視用），或 'huddle'、'dance'
    request(name) {
      this.stir();
      this.members.forEach((c) => c.stir());
      if (name === 'dance') this.members.forEach((c) => (c.beatLeft = 5));
      else if (name === 'huddle') this.still = this.sleepAfter;
      else this.begin(name);
    }

    // ---- 每格更新 ----
    update(dt) {
      if (dt <= 0) return;
      this.t += dt;
      this.still += dt;
      this.members.forEach((c) => (c.width = this.width));
      if (this.solo) {
        const c = this.members[0];
        for (const [, x, y] of this.trail) c.pointer(x, y);
        this.trail.length = 0;
        c.update(dt);
        return;
      }
      this.feed();
      this.arrange();
      this.direct(dt);
      this.members.forEach((c) => c.update(dt));
      this.spread(dt);
    }

    // 每隻看到的游標略有延遲；正在啄或搬運的那隻則是即時的
    feed() {
      for (const c of this.members) {
        const until = this.t - (c.down || c.pending || c.holding ? 0 : c.lag);
        for (const [t, x, y] of this.trail) if (t > (c.seen ?? -1) && t <= until) { c.pointer(x, y); c.seen = t; }
      }
      this.trail = this.trail.filter(([t]) => t > this.t - 0.5);
    }

    // 站位：游標兩側各一隻，第三隻站在同側外圍
    arrange() {
      const { members, scale: s, px, py } = this;
      const mean = members.reduce((a, c) => a + c.x, 0) / members.length - px;
      if (!this.scene && !this.huddling) { // 表演途中不換邊
        if (Math.abs(mean) > 12 * s) this.side = sign(mean);
        if (px + 125 * s > this.width) this.side = -1;
        else if (px < 125 * s) this.side = 1;
      }
      const d = this.side, holder = members.find((c) => c.holding || (c.down && c.down.drag));
      members.forEach((c) => (c.gaze = null));

      if (holder) { // 一隻在搬運，其他的跟在兩旁抬頭看
        members.filter((c) => c !== holder).sort((a, b) => b.x - a.x).forEach((c, i) => {
          c.station = { x: px + (i ? -1 : 1) * 60 * s, y: py + 38 * s, yaw: (i ? 1 : -1) * 72 * rad };
          c.gaze = { x: px, y: py + 38 * s, pitch: -0.45 };
        });
        holder.station = null;
        return;
      }
      const slots = [
        { x: px + d * SIDE.x * s, y: py + SIDE.y * s },
        { x: px - d * SIDE.x * s, y: py + SIDE.y * s },
        { x: px + d * (SIDE.x + 50) * s, y: py + 12 * s },
      ];
      // 選總移動量最小的分配；目前的分配有優待，避免來回換位
      const cost = (o) => o.reduce((a, m, k) => a + hypot(members[m].x - slots[k].x, members[m].y - slots[k].y), 0);
      const best = permutations(this.order).reduce((a, b) => (cost(b) < cost(a) ? b : a));
      if (cost(best) < cost(this.order) * 0.75 - 8 * s) this.order = best;
      this.order.forEach((m, k) => (members[m].station = slots[k]));
    }

    // ---- 導演 ----
    direct(dt) {
      const { members } = this;
      const quiet = members.every((c) => !c.pending && c.peckT < 0 && !c.holding && c.danceAmt < 0.05);
      if (!quiet) { this.scene = null; return; }

      if (this.still > this.sleepAfter && !this.scene) return this.huddle(dt);
      if (this.scene) return this.run(dt);
      if (members.every((c) => !c.busy && !c.moving && c.sleepT < 0) && (this.nextScene -= dt) < 0) {
        const names = Object.keys(SCENES).filter((n) => n !== this.lastScene);
        this.begin(names[Math.floor(this.random() * names.length)]);
      }
    }

    begin(name) {
      const def = SCENES[name], ids = this.members.map((_, i) => i);
      if (def.cast === 2) ids.splice(Math.floor(this.random() * 3), 1);
      const cast = ids.map((i) => this.members[i]).sort((a, b) => a.x - b.x); // 左邊的站左邊，不必交叉
      if (name === 'chase') cast.splice(0, 3, ...[1, 0, 2].map((k) => this.members[this.order[k]])); // 照繞圈方向排先後
      this.lastScene = name;
      this.scene = { name, def, cast, t: 0, wait: 0, playing: false, fx: 0.6, flip: this.random() < 0.5 ? 1 : 0 };
    }

    run(dt) {
      const sc = this.scene, { def, cast, name } = sc, s = this.scale, d = this.side;
      if (def.cast === 2) {
        // 兩隻在游標旁面對面，第三隻到另一側看戲
        const cx = this.px + d * (SIDE.x + 40) * s, cy = this.py + 4 * s;
        cast.forEach((c, i) => (c.station = { x: cx + (i ? 1 : -1) * (def.gap / 2) * s, y: cy, yaw: (i ? -1 : 1) * PI / 2, exact: true }));
        const other = this.members.find((c) => !cast.includes(c));
        other.station = { x: this.px - d * SIDE.x * s, y: this.py + SIDE.y * s, yaw: d * 68 * rad };
        other.gaze = { x: cx, y: cy };
      }
      if (!sc.playing) {
        const ready = cast.every((c) => !c.busy && !c.moving && c.lift < 0.5 && c.sleepT < 0 && (def.cast === 3 || Math.abs(Math.atan2(sin(c.station.yaw - c.heading), cos(c.station.yaw - c.heading))) < 0.06));
        sc.wait += dt;
        if (ready) sc.playing = true;
        else if (sc.wait > 6) { this.scene = null; this.nextScene = 2; }
        return;
      }
      sc.t += dt;
      const t = sc.t, left = def.dur - t;
      if (left <= 0) { this.finish(sc); return; }
      const beat = (sc.fx -= dt) < 0; // 特效的節拍
      const mid = { x: (cast[0].x + cast[1].x) / 2, y: (cast[0].y + cast[1].y) / 2 };

      if (name === 'groom') { // 前半一隻理、後半換手
        const swap = smooth(def.dur / 2 - 0.35, def.dur / 2 + 0.35, t);
        cast.forEach((c, i) => c.play({ name, t, gap: def.gap, give: i === sc.flip ? 1 - swap : swap }));
        if (beat) { sc.fx = 2.2; this.onHeart(mid.x, mid.y - 50 * s, s); this.onSay('groom', cast[t < def.dur / 2 ? 1 - sc.flip : sc.flip]); } // 被理毛的那隻發出滿足的咕嚕聲
      } else if (name === 'kiss') {
        cast.forEach((c) => c.play({ name, t, gap: def.gap }));
        if (beat) { sc.fx = 0.75; this.onHeart(mid.x, mid.y - 46 * s, s); this.onSay('kiss', cast[Math.floor(this.random() * 2)]); }
      } else if (name === 'squabble') {
        const push = sin(t * 2 * PI * 1.15) * smooth(0, 0.3, t) * smooth(0, 0.3, left);
        cast.forEach((c, i) => c.play({ name, t, push: i === sc.flip ? push : -push }));
        if (beat) { sc.fx = 0.55; const c = cast[Math.floor(this.random() * 2)]; this.onFeather(c.x, c.y - 30 * s, s, c.species.color.base); this.onSay('squabble', c); }
      } else if (name === 'tilt') { // 一隻接一隻歪頭，再一起換邊
        const angle = (i) => 0.55 * (smooth(0.2, 0.42, t - i * 0.28) - 2 * smooth(2.1, 2.35, t - i * 0.05) + smooth(3.7, 4, t));
        cast.forEach((c, i) => {
          c.play({ name, t, roll: angle(i) });
          if (t - dt < 0.25 + i * 0.28 && t >= 0.25 + i * 0.28) this.onSay('tilt', c);
        });
      } else if (name === 'chase') {
        if (beat) { sc.fx = 0.9; this.onSay('chase', cast[Math.floor(this.random() * 3)]); }
        const w = -d * 2.7, start = d > 0 ? PI : 0, R = 66 * s;
        cast.forEach((c, i) => {
          const a = start + w * t + (d * i * 2 * PI) / 3;
          c.station = { x: this.px + cos(a) * R, y: this.py + sin(a) * R * 0.5, vx: -sin(a) * w * R, vy: cos(a) * w * R * 0.5 };
          c.play({ name, t, lead: i === 0 });
        });
      }
    }

    finish(sc) {
      this.scene = null;
      this.nextScene = 3 + this.random() * 4;
      if (sc.name === 'squabble' || sc.name === 'chase') sc.cast.forEach((c, i) => { if (i !== sc.flip) c.start('ruffle'); });
    }

    // 三隻擠成一團睡：最胖的在前面中間、臉朝前，兩旁的朝外站、把頭往後埋向同伴
    huddle(dt) {
      const { members, scale: s, side: d } = this;
      if (!this.huddling) {
        this.huddling = true;
        this.nap = 0;
        const wide = members.reduce((a, b) => (b.species.body[0] > a.species.body[0] ? b : a));
        const [l, r] = members.filter((c) => c !== wide).sort((a, b) => a.x - b.x);
        this.row = [l, wide, r];
      }
      const cx = this.px + d * (SIDE.x + 42) * s;
      this.row.forEach((c, i) => {
        c.station = { x: cx + (i - 1) * 33 * s, y: this.py + (i === 1 ? 5 : -3) * s, yaw: [-60, -d * 12, 60][i] * rad, exact: true };
      });
      if (this.row.some((c) => (c.busy || c.moving) && c.sleepT < 0)) return;
      this.nap += dt;
      this.row.forEach((c, i) => {
        c.sleepStyle = i === 1 ? 'front' : 'tuck';
        if (this.nap > [0.9, 0.2, 1.8][i] && c.sleepT < 0) { c.doze(); c.snore = 1 + i * 0.6; }
      });
    }

    // 走路時不要疊在一起
    spread(dt) {
      const { members, scale: s } = this;
      const free = (c) => !c.holding && !(this.scene && this.scene.playing) && !c.flying && c.sleepT < 0 && !(c.station && c.station.exact);
      for (let i = 0; i < members.length; i++)
        for (let j = i + 1; j < members.length; j++) {
          const a = members[i], b = members[j];
          if (!free(a) || !free(b)) continue;
          const dx = (a.x - b.x) / s || 0.01, dy = (a.y - b.y) / s / 0.5, dist = hypot(dx, dy);
          if (dist > 27) continue;
          const push = ((27 - dist) / dist) * 5 * dt * s;
          a.x += dx * push; b.x -= dx * push;
          a.y += dy * push * 0.5; b.y -= dy * push * 0.5;
        }
    }
  };
}
