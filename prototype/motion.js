// 鸚鵡的動作，以及把滑鼠事件變成動作的控制器。
//
// 每個動作都是純函式（時間 → 姿勢），所以同一個時間點永遠得到同一個畫面，方便逐格檢查。
// 姿勢由下往上疊：站立 → 走路 → 飛行 → 閒置小動作 → 睡覺 → 點頭 → 啄 → 搬運游標。
'use strict';

{
  const { rad, add, apply, frame, beakTip, beakFront, ELEV } = Parrot;
  const { sin, cos, PI, hypot, atan2, max, min, exp, abs, sign } = Math;
  const TAU = PI * 2;
  const clamp = (x, a = 0, b = 1) => min(b, max(a, x));
  const mix = (a, b, t) => a + (b - a) * t;
  const mixV = (a, b, t) => a.map((x, i) => mix(x, b[i], t));
  const smooth = (a, b, x) => ((x = clamp((x - a) / (b - a))), x * x * (3 - 2 * x));
  const wrap = (a) => atan2(sin(a), cos(a));
  const env = (u, a, b) => smooth(0, a, u) * (1 - smooth(1 - b, 1, u)); // 進場、維持、退場

  // 啄一下的時間軸（秒）與構得到的距離
  const PECK = (Parrot.PECK = { wind: 0.09, hit: 0.16, hold: 0.24, end: 0.5, reach: 36, near: 25, far: 44 });
  // 閒置小動作的長度（秒）
  const ACTS = (Parrot.ACTS = { preen: 3, stretch: 2.6, ruffle: 0.9 });

  const rest = ({ stand }) => ({
    heading: 0,
    bodyX: 0, bodyY: stand.bodyY, bodyZ: 0,
    yaw: 0, pitch: stand.pitch * rad, roll: 0,
    head: [...stand.head],
    headYaw: 0, headPitch: 0, headRoll: 0,
    jaw: 0, lid: 1, pin: 0, puff: 0,
    tailElev: 15 * rad, tailSide: 0, fan: 0,
    wings: [0, 1].map(() => ({ spread: 0, flap: 0, sweep: 0.2, bend: 0 })),
    feet: [
      { x: stand.foot, y: 0, z: 1, yaw: -0.12, pitch: 0 },
      { x: -stand.foot, y: 0, z: 1, yaw: 0.12, pitch: 0 },
    ],
    lift: 0, aloft: 0, swing: 0, pivot: [0, 0],
  });
  // 把整個姿勢從 a 混到 b（結構相同，逐一混合數值）
  const blend = (a, b, t) => {
    if (typeof a === 'number') return mix(a, b, t);
    if (Array.isArray(a)) return a.map((v, i) => blend(v, b[i], t));
    return Object.fromEntries(Object.keys(a).map((k) => [k, blend(a[k], b[k], t)]));
  };
  const openWings = (p, amount) => p.wings.forEach((w) => (w.spread = max(w.spread, amount)));

  // 呼吸與重心微移
  const idle = (p, t, amt) => {
    const breath = sin(t * 2.3) * amt;
    p.bodyY += breath * 0.35;
    p.head[1] += breath * 0.6;
    p.pitch += breath * 0.8 * rad;
    p.tailElev += sin(t * 2.3 - 0.8) * 1.6 * rad * amt;
    p.bodyX += sin(t * 0.55) * 0.7 * amt;
    p.roll -= sin(t * 0.55) * 1.6 * rad * amt;
  };

  // 鸚鵡是內八、左右搖擺的走法。phase 每 1 為一個完整步態（左右各一步），fast 0..1 為急走程度。
  const STANCE = 0.58;
  Parrot.stride = (fast) => mix(23, 40, fast);
  const walk = (p, phase, amt, fast) => {
    const len = Parrot.stride(fast);
    const c = phase * TAU;
    p.feet.forEach((f, i) => {
      const u = (((phase + i * 0.5) % 1) + 1) % 1;
      const half = (len * STANCE) / 2;
      let z, y = 0, pitch = 0;
      if (u < STANCE) {
        z = mix(half, -half, u / STANCE);
        pitch = -smooth(0.8, 1, u / STANCE) * 0.45; // 離地前踮起
      } else {
        const s = (u - STANCE) / (1 - STANCE);
        z = mix(-half, half, smooth(0, 1, s));
        y = sin(s * PI) * mix(4.6, 7, fast);
        pitch = mix(-0.7, 0.35, s);
      }
      const inward = i ? 1 : -1;
      f.z = mix(f.z, z, amt);
      f.x += inward * 1.7 * amt; // 腳踩向中線
      f.y += y * amt;
      f.pitch += pitch * amt;
      f.yaw += inward * 0.2 * amt;
    });
    // 腳 0（+X）在 phase 約 0.29 時承重，身體就往那邊倒
    const sway = sin(c - 0.29 * TAU + PI / 2) * amt;
    const bob = cos(2 * (c - 0.29 * TAU)) * amt;
    const wag = mix(1, 0.6, fast);
    p.bodyX += sway * 2.5 * wag;
    p.roll -= sway * 10 * rad * wag;
    p.yaw += sin(c - 0.29 * TAU) * 7 * rad * amt * wag;
    p.bodyY += bob * 1.1 - fast * 1.5 * amt;
    p.pitch -= (7 + fast * 15) * rad * amt;
    p.head[0] += sway * 1.5 * wag;
    p.head[1] += bob * 0.5 - (1.5 + fast * 6) * amt;
    p.head[2] += (2.5 + fast * 6 + sin(2 * c) * 1.3) * amt; // 每步向前頓一下
    p.headRoll += sway * 3 * rad;
    p.headPitch += 5 * rad * amt;
    p.tailSide += sin(c - 0.9) * 9 * rad * amt;
    p.tailElev -= (3 + fast * 6) * rad * amt;
    openWings(p, fast * 0.12 * amt);
  };

  // 飛行。beat 每 1 為一次拍翅；flare 1 是起飛與落地時身體立起、張尾煞車。
  const fly = (p, a, beat, flare, bank, sp) => {
    const c = cos(beat * TAU), by = sp.stand.bodyY;
    p.wings.forEach((w) => {
      w.spread = max(w.spread, a);
      w.flap = mix(w.flap, (mix(16, 8, flare) + 50 * c) * rad, a);
      w.sweep = mix(w.sweep, mix(0.22, -0.2, flare), a);
      w.bend = mix(w.bend, sin(beat * TAU) * -1.1, a); // 翅尖落後於翅根
    });
    p.lift -= c * 2 * a; // 翅膀往下壓時身體上抬
    p.pitch = mix(p.pitch, mix(17, 56, flare) * rad, a);
    p.roll += bank * a;
    p.head = mixV(p.head, [0, by + mix(10, 18.5, flare), mix(16.5, 9.5, flare)], a);
    p.headPitch = mix(p.headPitch, mix(3, 16, flare) * rad, a);
    p.headRoll += bank * 0.3 * a;
    p.tailElev = mix(p.tailElev, mix(9, 34, flare) * rad, a);
    p.fan = mix(p.fan, flare * 0.7, a);
    p.feet.forEach((f, i) => {
      f.x = mix(f.x, (i ? -1 : 1) * 5, a);
      f.y = mix(f.y, by - mix(13, 17, flare), a);
      f.z = mix(f.z, mix(-9, 5, flare), a);
      f.pitch = mix(f.pitch, mix(-1.25, 0.45, flare), a);
    });
  };

  // 閒置小動作。u 為 0..1 的進度，side 為動作做在哪一側（+1 是 +X）
  const acts = {
    preen(p, u, side) { // 轉頭理翅膀的羽毛
      const a = env(u, 0.16, 0.14), nib = sin(u * ACTS.preen * TAU * 5.5) * a;
      const w = p.wings[side > 0 ? 0 : 1];
      p.head = mixV(p.head, [side * 6.5, p.head[1] - 3.5, 3 + sin(u * 9) * 1.6], a);
      p.headYaw = mix(p.headYaw, side * 1.95, a);
      p.headPitch = mix(p.headPitch, 40 * rad, a) + nib * 5 * rad;
      p.headRoll = mix(p.headRoll, side * -0.2, a);
      p.jaw = max(p.jaw, abs(nib) * 0.3);
      p.lid = min(p.lid, mix(1, 0.55, a));
      p.puff += 0.7 * a;
      p.roll += side * 5 * rad * a;
      w.spread = max(w.spread, 0.16 * a);
    },
    stretch(p, u, side) { // 同側的翅膀和腳一起往後伸
      const a = env(u, 0.3, 0.25), i = side > 0 ? 0 : 1, w = p.wings[i], f = p.feet[i];
      w.spread = max(w.spread, 0.95 * a);
      w.flap = mix(w.flap, -38 * rad, a);
      w.sweep = mix(w.sweep, 1.0, a);
      f.z = mix(f.z, -13, a); f.y = mix(f.y, 3.5, a); f.pitch = mix(f.pitch, -0.9, a);
      p.bodyX -= side * 3 * a;
      p.roll += side * 9 * rad * a;
      p.pitch -= 16 * rad * a;
      p.head = add(p.head, [-side * 2 * a, -3 * a, 5 * a]);
      p.fan += 0.8 * a;
      p.tailSide += side * 0.18 * a;
      p.lid = min(p.lid, mix(1, 0.5, a));
    },
    ruffle(p, u) { // 蓬起來抖一抖
      const a = env(u, 0.2, 0.35), s = sin(u * ACTS.ruffle * TAU * 9) * a;
      p.puff += 1.9 * a;
      p.roll += s * 6 * rad;
      p.yaw += s * 5 * rad;
      p.headRoll -= s * 15 * rad;
      p.tailSide += s * 0.3;
      p.lid = min(p.lid, mix(1, 0.15, a));
      openWings(p, 0.14 * a);
    },
  };

  // 睡覺：先打瞌睡（drowsy），再把頭往後轉、埋進背羽（tuck），縮起一隻腳
  Parrot.sleepStages = (s) => ({ drowsy: smooth(0, 0.7, s), tuck: smooth(2, 3.5, s) });
  const sleep = (p, t, { drowsy, tuck }, side, sp, style) => {
    const nod = max(0, sin(t * 2.6)) ** 3 * drowsy * (1 - tuck);
    p.head = add(p.head, [0, -1.5 * drowsy - nod * 2.5, nod * 1.5]);
    p.headPitch += (6 * drowsy + nod * 20) * rad;
    p.lid = min(p.lid, mix(1, 0.3 - nod * 0.3, drowsy));
    if (tuck <= 0) return;
    const breath = sin(t * 1.5) * tuck, [, hy] = sp.stand.head;
    if (style === 'front') { // 縮著脖子、臉朝前睡
      p.head = mixV(p.head, [0, hy - 5.5 + breath * 0.4, sp.stand.head[2] - 1.5], tuck);
      p.headYaw = mix(p.headYaw, side * 0.25, tuck);
      p.headPitch = mix(p.headPitch, 20 * rad, tuck);
      p.headRoll = mix(p.headRoll, side * 0.16, tuck);
    } else {
      p.head = mixV(p.head, [side * 2.4, hy - 4.4 + breath * 0.4, -0.6], tuck);
      p.headYaw = mix(p.headYaw, side * 2.62, tuck);
      p.headPitch = mix(p.headPitch, 24 * rad, tuck);
      p.headRoll = mix(p.headRoll, side * -0.12, tuck);
    }
    p.lid = min(p.lid, 1 - tuck);
    p.puff += (1.7 + breath * 0.45) * tuck;
    p.bodyY -= 1.2 * tuck;
    p.pitch += 4 * rad * tuck;
    const f = p.feet[side > 0 ? 0 : 1];
    f.y += 7 * tuck; f.z += 2 * tuck; f.x -= side * 1.5 * tuck; f.pitch += 0.7 * tuck;
    p.bodyX -= side * 1.6 * tuck;
  };

  // 跟著滾輪點頭跳舞
  const dance = (p, phase, a) => {
    const down = (1 - cos(phase * TAU)) / 2, sway = sin(phase * PI);
    p.head = add(p.head, [sway * 3.5 * a, -down * 8 * a, down * 5 * a]);
    p.headPitch += (down * 26 - 6) * rad * a;
    p.headRoll += sway * 0.22 * a;
    p.bodyY -= down * 2.2 * a;
    p.bodyX += sway * 1.8 * a;
    p.roll -= sway * 7 * rad * a;
    p.pitch -= down * 9 * rad * a;
    p.tailElev -= down * 14 * rad * a;
    p.pin = max(p.pin, down * a);
    openWings(p, 0.1 * a);
  };

  // 頭往目標砸下去，喙尖在 PECK.hit 時剛好落在目標點；頭的位置由喙尖反推。
  const peck = (p, s, target, sp) => {
    if (s < 0 || s >= PECK.end) return;
    const strike = clamp((s - PECK.wind) / (PECK.hit - PECK.wind));
    const w = s < PECK.hold ? strike * strike : 1 - smooth(PECK.hold, PECK.end, s);
    const wind = s < PECK.hit ? smooth(0, PECK.wind, s) * (1 - strike) : 0;
    const settle = sin(smooth(PECK.hold + 0.05, PECK.end, s) * PI) * 0.6;

    const tip = apply(frame(0, -58 * rad, 0), beakTip(sp));
    const hit = add(target, tip.map((x) => -x));
    p.head = mixV(add(p.head, [0, wind * 2.5 + settle, -wind * 3.5 - settle]), hit, w);
    p.headPitch = mix(p.headPitch - wind * 14 * rad, 58 * rad, w);
    p.headYaw *= 1 - w;
    p.headRoll *= 1 - w;
    p.pitch = mix(p.pitch + wind * 6 * rad, -8 * rad, w);
    p.bodyY = mix(p.bodyY, sp.stand.bodyY - 2, w);
    p.bodyZ = mix(p.bodyZ - wind * 1.5, clamp(target[2] - 28, 0, 9), w);
    p.tailElev = mix(p.tailElev, -14 * rad, w); // 尾巴翹起當平衡
    p.jaw = max(p.jaw, 0.5 * wind, 0.45 * (1 - strike) * (s > PECK.wind && s < PECK.hit ? 1 : 0));
    if (s > PECK.hit) p.jaw = max(p.jaw, abs(sin((s - PECK.hit) * 38)) * 0.22 * (1 - smooth(0.3, 0.45, s)));
    p.pin = max(p.pin, wind, w);
    openWings(p, 0.07 * w);
  };

  // 搬運：拍著翅膀懸在游標上方，兩隻腳抓住它。effort 是吃力的程度（0 懸停、1 全速）
  const GRIP = 9; // 腳抓握的高度
  const carry = (p, beat, a, effort, sp) => {
    const c = cos(beat * TAU), y = GRIP + 21 - c * mix(1.3, 2.2, effort); // 翅膀往下壓時身體上抬，腳仍抓在原處
    p.bodyX *= 1 - a; p.bodyY = mix(p.bodyY, y, a); p.bodyZ = mix(p.bodyZ, 0, a);
    p.pitch = mix(p.pitch, mix(50, 30, effort) * rad, a);
    p.roll *= 1 - a; p.yaw *= 1 - a;
    p.head = mixV(p.head, [0, y + mix(18, 13.5, effort), mix(9.5, 14.5, effort)], a);
    p.headPitch = mix(p.headPitch, mix(20, 8, effort) * rad, a);
    p.headYaw *= 1 - a; p.headRoll *= 1 - a;
    p.wings.forEach((w) => {
      w.spread = mix(w.spread, 1, a);
      w.flap = mix(w.flap, (14 + mix(40, 50, effort) * c) * rad, a);
      w.sweep = mix(w.sweep, mix(-0.15, 0.2, effort), a);
      w.bend = mix(w.bend, sin(beat * TAU) * -1.1, a);
    });
    p.tailElev = mix(p.tailElev, (mix(30, 14, effort) - c * 4) * rad, a);
    p.tailSide *= 1 - a;
    p.fan = mix(p.fan, mix(0.75, 0.35, effort), a);
    p.feet.forEach((f, i) => {
      f.x = mix(f.x, (i ? -1 : 1) * 3.6, a);
      f.y = mix(f.y, GRIP, a);
      f.z = mix(f.z, 2, a);
      f.yaw = mix(f.yaw, 0, a);
      f.pitch = mix(f.pitch, -0.35, a);
    });
    p.lift = mix(p.lift, 0, a);
    p.jaw *= 1 - a;
    p.aloft = a;
  };

  // ---- 和同伴的互動 ----
  // 兩隻面對面時，對方在自己的 +Z 方向、距離 gap 處。t 是互動開始後的秒數。
  // 伸頭讓喙上的一點（offset）碰到 target，身體跟著前傾
  const reachTo = (p, target, offset, pitch, roll, a) => {
    const from = p.head;
    const to = add(target, apply(frame(0, -pitch, roll), offset).map((x) => -x));
    p.head = mixV(from, to, a);
    p.headYaw *= 1 - a;
    p.headPitch = mix(p.headPitch, pitch, a);
    p.headRoll = mix(p.headRoll, roll, a);
    p.bodyZ += (to[2] - from[2]) * 0.35 * a;
    p.bodyY += (to[1] - from[1]) * 0.2 * a;
    p.pitch += ((to[1] - from[1]) * 0.9 - (to[2] - from[2]) * 1.1) * rad * a;
  };
  const social = {
    // give 1：替對方理頭上的羽毛；0：低頭閉眼享受
    groom(p, { t, give, gap }, sp) {
      const nib = sin(t * TAU * 4.5), a = give, b = 1 - give;
      if (a > 0.001) {
        reachTo(p, [sin(t * 1.7) * 3, 36.5 + sin(t * 1.1) * 1.5 + nib * 0.5, gap - 21.5], beakTip(sp), 16 * rad, sin(t * 1.7) * 0.15, a);
        p.jaw = max(p.jaw, abs(nib) * 0.28 * a);
        p.lid = min(p.lid, mix(1, 0.7, a));
      }
      p.head = mixV(p.head, [sin(t * 1.3) * 0.8, 30, 11.5], b);
      p.headPitch = mix(p.headPitch, 44 * rad + nib * 0.02, b);
      p.headRoll = mix(p.headRoll, 0.14 * sin(t * 1.3), b);
      p.headYaw *= 1 - b;
      p.lid = min(p.lid, a);
      p.puff += 1.3 * b;
      p.bodyY -= 1 * b;
    },
    // 喙碰喙，一起上下點頭
    kiss(p, { t, gap }, sp) {
      const pump = sin(t * TAU * 1.5);
      reachTo(p, [0, 35.5 + pump * 1.8, gap / 2], beakFront(sp), (4 + pump * 5) * rad, 0.24, 1);
      p.jaw = max(p.jaw, 0.1 + 0.08 * pump);
      p.lid = min(p.lid, 0.35);
      p.puff += 0.6;
      p.tailElev -= pump * 4 * rad;
    },
    // push 1：張嘴往前撲；-1：往後閃
    squabble(p, { t, push }) {
      const go = max(0, push), back = max(0, -push);
      p.head = add(p.head, [0, -3 * go + 3 * back, 13 * go - 5 * back]);
      p.headPitch += (10 * go - 14 * back) * rad;
      p.jaw = max(p.jaw, 0.15 + 0.5 * go + 0.25 * back);
      p.bodyZ += 7 * go - 4 * back;
      p.pitch += (-20 * go + 9 * back) * rad;
      p.tailElev -= 16 * go * rad;
      p.fan += 0.7;
      p.puff += 0.9;
      p.pin = 1;
      p.wings.forEach((w) => {
        w.spread = max(w.spread, 0.38 + 0.4 * back);
        w.flap = (34 + sin(t * TAU * 5) * 16) * rad;
      });
    },
    // 好奇歪頭
    tilt(p, { roll }) {
      p.headRoll = roll;
      p.headYaw *= 0.3;
      p.headPitch += 5 * rad;
      p.head = add(p.head, [-roll * 3, abs(roll) * 1.5, 2]);
      p.pin = max(p.pin, abs(roll) * 0.8);
      p.lid = 1;
    },
    // 追逐時張嘴、半開翅膀
    chase(p, { t, lead }) {
      p.jaw = max(p.jaw, lead ? 0.12 : 0.3 + 0.12 * sin(t * 20));
      openWings(p, 0.3);
      p.wings.forEach((w) => { w.flap = (18 + sin(t * TAU * 4) * 14) * rad; });
    },
  };

  // 組合出某一刻的姿勢
  Parrot.pose = (q, sp) => {
    const {
      t = 0, heading = 0, look = [0, 0, 0], lid = 1,
      walkAmt = 0, phase = 0, fast = 0,
      air = 0, beat = 0, flare = 0, bank = 0, lift = 0,
      act = null, actU = 0, actAmt = 1, side = 1,
      scene = null, sceneAmt = 1,
      sleepT = -1, wake = 0, sleepStyle = 'tuck',
      danceAmt = 0, dancePhase = 0,
      peckT = -1, target = [0, 0.4, PECK.reach],
      carryAmt = 0, effort = 0,
    } = q;
    let p = rest(sp);
    p.heading = heading;
    p.lift = lift;
    p.lid = lid;
    idle(p, t, 1 - walkAmt);
    if (walkAmt > 0.001) walk(p, phase, walkAmt, fast);
    p.headYaw += look[0]; p.headPitch += look[1]; p.headRoll += look[2];
    if (air > 0.001) fly(p, air, beat, flare, bank, sp);
    if (act) {
      const before = actAmt < 1 && structuredClone(p);
      acts[act](p, clamp(actU), side);
      if (before) p = blend(before, p, actAmt);
    }
    if (scene) {
      const before = sceneAmt < 1 && structuredClone(p);
      social[scene.name](p, scene, sp);
      if (before) p = blend(before, p, smooth(0, 1, sceneAmt));
    }
    if (sleepT > 0) {
      const st = Parrot.sleepStages(sleepT);
      sleep(p, t, { drowsy: st.drowsy * (1 - wake), tuck: st.tuck * (1 - wake) }, side, sp, sleepStyle);
    }
    if (danceAmt > 0.001) dance(p, dancePhase, danceAmt);
    peck(p, peckT, target, sp);
    if (carryAmt > 0.001) carry(p, beat, carryAmt, effort, sp);
    return p;
  };

  // 喙尖在鳥座標中的位置
  Parrot.tipOf = (p, sp) => add(p.head, apply(frame(p.headYaw, -p.headPitch, p.headRoll), beakTip(sp)));
  // 兩腳抓握處：游標所在的位置
  Parrot.gripOf = ({ feet: [l, r], lift }) => [(l.x + r.x) / 2, (l.y + r.y) / 2 - 2 + lift, (l.z + r.z) / 2 + 1.5];
  // 鳥座標 → 相對於腳底的畫面位移（單位，y 向下）
  Parrot.project = (v, heading) => {
    const x = cos(heading) * v[0] + sin(heading) * v[2], z = cos(heading) * v[2] - sin(heading) * v[0];
    return [x, z * sin(ELEV) - v[1] * cos(ELEV)];
  };

  // ---- 控制器 ---------------------------------------------------------------
  // 滑鼠位置視為地面上的一點，鳥站在它旁邊、喙剛好構得到的距離，因此不會蓋住目標。
  const SIN = sin(ELEV);
  const STAND = 68 * rad; // 停下時的朝向：側面、略轉向觀看者
  const RUN = 1150, FLY = 2800; // 最高速度 px/s
  const DRAG = 8; // 按住後移動超過幾 px 算拖曳

  Parrot.Controller = class {
    // sleepAfter：滑鼠靜止幾秒後睡著
    constructor({ x = 0, y = 0, scale = 1.5, species = Parrot.SPECIES.sun, sleepAfter = 20, random = Math.random, onPeck = () => {}, onSnore = () => {}, onSay = () => {} } = {}) {
      Object.assign(this, { x, y, scale, species, sleepAfter, random, onPeck, onSnore, onSay }); // onSay：遇到了可能會叫的事
      this.px = this.ax = x; this.py = this.ay = y; this.flick = 0; // flick：游標近期的最高速度
      this.side = 1; // 鳥在滑鼠的右邊(1)或左邊(-1)
      this.heading = -STAND;
      this.t = 0; this.vx = 0; this.vy = 0;
      this.phase = 0; this.fast = 0; this.walkAmt = 0; this.moving = false;
      this.flying = false; this.air = 0; this.lift = 0; this.flare = 1; this.beat = 0; this.bank = 0;
      this.peckT = -1; this.target = [0, 0.4, PECK.reach]; this.pending = null; this.struck = true;
      this.down = null; this.holding = false; this.carryAmt = 0; this.swing = 0; this.swingV = 0; this.effort = 0; this.aside = [0, 0];
      this.width = Infinity; // 畫面寬度，由 Flock 更新
      this.still = 0; this.act = null; this.actT = 0; this.actAmt = 1; this.actEnd = false; this.nextAct = 5; this.actSide = 1;
      this.sleeping = false; this.sleepT = -1; this.wake = 0; this.snore = 0;
      this.danceAmt = 0; this.dancePhase = 0; this.beatLeft = 0;
      // 由 Flock 指揮時使用
      this.solo = true; this.pace = 1; this.danceShift = 0;
      this.station = null; // 指定站位 { x, y, yaw?, exact? }；沒有就站在滑鼠旁
      this.gaze = null; // 注視的畫面座標 { x, y }
      this.scene = null; this.sceneAmt = 0; this.sceneOn = false;
      this.sleepStyle = 'tuck';
      this.sing = 0; this.singFor = 1; // 正在叫：剩餘與全長（秒）
      this.look = [0, 0, 0]; this.lookTo = [0, 0, 0]; this.nextLook = 0.8;
      this.blinkT = 9; this.nextBlink = 1.6; this.lid = 1;
    }

    // ---- 輸入 ----
    pointer(x, y) {
      const d = hypot(x - this.px, y - this.py);
      this.moved = (this.moved || 0) + d;
      if (hypot(x - this.ax, y - this.ay) > 3) { this.stir(); this.ax = x; this.ay = y; } // 累計位移，慢慢移也算有動
      this.px = x; this.py = y;
      if (this.down && hypot(x - this.down.x, y - this.down.y) > DRAG) this.down.drag = true;
    }
    press(x, y) { this.pointer(x, y); this.stir(); this.down = { x, y, drag: false }; this.pending = { x, y }; }
    release() {
      this.down = null;
      if (!this.holding) return;
      // 放開游標，帶著一點餘速撲著翅膀落地
      const v = hypot(this.vx, this.vy), keep = min(1, (350 * this.scale) / max(v, 1));
      this.side = this.px < 40 * this.scale ? 1 : this.px > this.width - 40 * this.scale ? -1 : -this.dir; // 落在身後那側，不必轉身
      Object.assign(this, { holding: false, flying: true, moving: true, flare: 1, vx: this.vx * keep, vy: this.vy * keep });
    }
    speak(seconds) { this.sing = this.singFor = seconds; }
    wheel() { this.stir(); if (!this.beatLeft) this.onSay('dance', this); this.beatLeft = min(this.beatLeft + 0.35, 2.2); }
    stir() {
      this.still = 0;
      this.nextAct = 4 + this.random() * 3;
      if (this.act !== 'ruffle') this.actEnd = true; // 被打斷就淡出
      if (this.sleeping) this.sleeping = false;
    }
    doze() { // 睡著
      if (this.sleeping || this.sleepT >= 0) return;
      this.sleeping = true; this.sleepT = 0; this.wake = 0; this.snore = 1.2;
      this.onSay('doze', this);
      this.actSide = this.heading < 0 ? 1 : -1;
    }
    play(scene) { this.scene = scene; this.sceneOn = true; if (this.act) this.actEnd = true; } // 每格由 Flock 更新內容
    start(act) { this.act = act; this.actT = 0; this.actAmt = 1; this.actEnd = false; this.actSide = this.heading < 0 ? 1 : -1; } // 做在觀看者看得到的那一側

    // 目標點相對於鳥的方向與距離（換算回鳥的單位）
    toward(x, y) {
      const dx = (x - this.x) / this.scale, dz = (y - this.y) / this.scale / SIN;
      return { dist: hypot(dx, dz), yaw: atan2(dx, dz) };
    }

    // ---- 每格更新 ----
    update(dt) {
      if (dt <= 0) return;
      this.t += dt;
      this.still += dt;
      this.sing = max(0, this.sing - dt);
      this.flick = max((this.moved || 0) / dt, this.flick * exp(-dt * 5));
      this.moved = 0;
      this.rest(dt);
      if (this.holding) this.haul(dt); else this.travel(dt);
      this.strike(dt);
      this.face(dt);
    }

    travel(dt) {
      const s = this.scale, k = (rate) => 1 - exp(-dt * rate);
      if (this.pending && this.down && this.down.drag) this.pending = { x: this.px, y: this.py };
      const goal = this.pending || (this.peckT >= 0 && !this.struck ? this.strikeAt : { x: this.px, y: this.py }); // 啄下去的途中先看著要啄的點

      const off = this.x - goal.x;
      if (abs(off) > 8 * s) this.side = sign(off);
      const post = this.pending ? null : this.station;
      const spot = post || { x: goal.x + this.side * sin(STAND) * PECK.reach * s, y: goal.y - cos(STAND) * PECK.reach * SIN * s };
      const dx = spot.x - this.x, dy = spot.y - this.y;
      const dist = hypot(dx, dy);

      const pecking = this.peckT >= 0, asleep = this.wake < 1 && this.sleepT > 2;
      const aim = (this.aim = this.toward(goal.x, goal.y));
      const reachable = (this.reachable = aim.dist > PECK.near && aim.dist < PECK.far);

      if (dist > (post && post.exact ? 2.5 : 11) * s || (this.pending && !reachable)) this.moving = true; // 要啄但構不到，也得挪過去
      if (post && post.vx !== undefined) this.moving = true;
      else if (dist < 1.2 || (this.pending && reachable && !this.flying)) this.moving = false;
      const go = this.moving && !pecking && !asleep;

      // 夠遠，而且游標是甩過去的（或遠到走不划算）就起飛
      if (go && !this.flying && (dist > 260 * s || (dist > 130 * s && (this.flick > 900 || this.pending)))) { this.flying = true; this.beat = 0; this.onSay('fly', this); }
      if (this.flying && (dist < 5 * s || !go)) this.flying = false;

      const want = !go ? 0 : this.flying ? min(FLY, 90 + dist * 6 * this.pace) : min(RUN, 50 + dist * 5.5 * this.pace);
      const ux = dist ? dx / dist : 0, uy = dist ? dy / dist : 0;
      const grip = k(!go ? 20 : this.flying ? 9 : 11);
      const track = go && post && post.vx !== undefined; // 站位本身在移動：跟著它的速度，才不會切內線
      this.vx += ((track ? post.vx + dx * 6 : ux * want) - this.vx) * grip;
      this.vy += ((track ? post.vy + dy * 6 : uy * want) - this.vy) * grip;
      const speed = hypot(this.vx, this.vy);
      if (go) {
        const cap = track ? 1 : min(1, dist / max(speed * dt, 1e-6));
        this.x += this.vx * dt * cap;
        this.y += this.vy * dt * cap;
      }

      const near = 1 - smooth(25, 120, dist / s); // 接近落點：立身、張尾、下降
      this.lift += ((this.flying ? mix(28, 3, near) : 0) - this.lift) * k(this.flying ? 9 : 13);
      this.air += ((this.flying || this.lift > 2.5 ? 1 : 0) - this.air) * k(this.flying ? 16 : 11);
      this.flare += ((this.flying ? max(near, 1 - smooth(0, 14, this.lift)) : 1) - this.flare) * k(12);
      this.beat += dt * mix(5.2, 7.5, this.flare);

      const run = this.flying ? 0 : speed;
      this.fast = max(smooth(96, 427, run / s), track ? 0.75 : 0); // 以身長計的速度，小隻才不會跑成大步
      this.walkAmt += ((go && !this.flying ? smooth(5, 60, run) : 0) - this.walkAmt) * k(14);
      // 步頻跟著實際位移走，腳才不會滑；上限避免急走時糊成一團
      if (go) this.phase += min(run / s / Parrot.stride(this.fast), 6.5) * dt;

      let want2 = this.heading;
      if (track) want2 = atan2(this.vx, this.vy / 0.6);
      else if (go && dist > (this.flying ? 45 * s : 4)) want2 = atan2(dx, dy / 0.6);
      else if (!asleep && post && post.yaw !== undefined) want2 = post.yaw;
      else if (this.flying) want2 = atan2(goal.x - spot.x, (goal.y - spot.y) / SIN); // 落地前先轉成落地後的朝向
      else if (!asleep && (!pecking || !this.struck) && aim.dist > 10) want2 = aim.yaw;
      const turn = wrap(want2 - this.heading);
      this.heading = wrap(this.heading + turn * k(this.pending || pecking ? 26 : 11));
      this.bank += (clamp(-turn * 0.9, -0.6, 0.6) - this.bank) * k(8);

      this.carryAmt *= exp(-dt * 9);
      this.swing *= exp(-dt * 12);
      this.swingV = 0;
      this.busy = go || pecking || this.air > 0.1 || !!this.pending;
    }

    // 搬運游標：腳釘在游標上，身體往移動的方向傾；起步時慢半拍、煞車時往前衝
    haul(dt) {
      const s = this.scale, k = (rate) => 1 - exp(-dt * rate), was = this.vx;
      this.still = 0; this.busy = true; this.flying = this.moving = false;
      this.vx += ((this.px - this.lastPx) / dt - this.vx) * k(14);
      this.vy += ((this.py - this.lastPy) / dt - this.vy) * k(14);
      this.lastPx = this.px; this.lastPy = this.py;
      this.effort += (smooth(30, 900, hypot(this.vx, this.vy) / s) - this.effort) * k(6);
      this.beat += dt * mix(4.4, 7.2, this.effort);
      if (this.peckT >= 0 && (this.peckT += dt) >= PECK.end) this.peckT = -1;

      if (abs(this.vx) > 90 * s) this.dir = sign(this.vx);
      // 快到畫面頂端時上方放不下，改飛在游標旁邊、臉朝著它
      const low = max(0, 68 * s - this.py), beside = smooth(0, 40 * s, low);
      if (low > 0) this.dir = this.px < 75 * s ? -1 : this.px > this.width - 75 * s ? 1 : this.dir;
      this.aside[0] += (-this.dir * 36 * s * beside - this.aside[0]) * k(9);
      this.aside[1] += (low - this.aside[1]) * k(20);

      const lean = -clamp(this.vx / s / 1500, -0.42, 0.42) * (1 - beside * 0.6);
      this.swingV += (110 * (lean - this.swing) - 11 * this.swingV + clamp((this.vx - was) / dt / s, -9000, 9000) * 0.0022) * dt;
      this.swing = clamp(this.swing + this.swingV * dt, -0.7, 0.7);
      this.heading = wrap(this.heading + wrap(this.dir * mix(36, 60, this.effort) * rad - this.heading) * k(9));

      this.carryAmt += (1 - this.carryAmt) * k(13);
      this.air += (1 - this.air) * k(13); // 底下疊著飛行，放開時直接接上
      this.flare += (1 - this.flare) * k(13);
      this.walkAmt *= 1 - k(13); this.lift *= 1 - k(13); this.bank *= 1 - k(13);
      this.slack = this.slack.map((v) => v * (1 - k(11)));
      this.pin();
    }
    pin() {
      const [u, v] = Parrot.project(Parrot.gripOf(this.pose()), this.heading);
      this.x = this.px - u * this.scale + this.slack[0] + this.aside[0];
      this.y = this.py - v * this.scale + this.slack[1] + this.aside[1];
      this.pivot = [u, -v];
    }

    grab() { // 跳起來抓住游標；和目前位置的落差留給 slack 慢慢收掉
      const { x, y, px, py } = this;
      Object.assign(this, { holding: true, pending: null, struck: true, lastPx: px, lastPy: py, vx: 0, vy: 0, effort: 0.6, dir: sign(this.heading) || 1, slack: [0, 0], aside: [0, 0] });
      this.pin();
      this.slack = [x - this.x, y - this.y];
      this.x = x; this.y = y;
      this.onSay('grab', this);
    }

    strike(dt) {
      if (this.holding) return;
      const pecking = this.peckT >= 0;
      // 開始拖曳而且夠近，就飛起來抓住
      if (this.down && this.down.drag && (this.pending || pecking) && this.sleepT < 2 && hypot(this.px - this.x, this.py - this.y) < 70 * this.scale) { this.grab(); return; }
      // 構得到就出手；連點時從回收途中直接接下一啄
      if (this.pending && this.reachable && this.air < 0.3 && this.carryAmt < 0.02 && (!pecking || this.peckT > 0.4) && abs(wrap(this.aim.yaw - this.heading)) < 0.35) {
        // 收回途中再啄：從頭目前的高度直接往下，不回到起點
        const height = 1 - smooth(PECK.hold, PECK.end, this.peckT);
        this.peckT = pecking ? mix(PECK.wind, PECK.hit, Math.sqrt(height)) : 0;
        this.struck = false;
        this.strikeAt = this.pending;
        this.pending = null;
      }
      if (this.peckT < 0) return;
      const drag = this.down && this.down.drag;
      if (!this.struck) {
        if (drag) this.strikeAt = { x: this.px, y: this.py };
        const a = this.toward(this.strikeAt.x, this.strikeAt.y), off = wrap(a.yaw - this.heading);
        if (drag && a.dist > PECK.far + 6) { this.peckT = -1; this.pending = this.strikeAt; return; } // 游標跑掉了，繼續追
        this.target = [sin(off) * a.dist, 0.4, cos(off) * a.dist];
      }
      this.peckT += dt;
      if (!this.struck && this.peckT >= PECK.hit) { this.struck = true; this.onPeck(this.strikeAt.x, this.strikeAt.y); this.onSay('peck', this); }
      if (this.struck && this.down) this.peckT = min(this.peckT, PECK.hold); // 按著不放就一直低頭啄著
      if (this.peckT >= PECK.end) this.peckT = -1;
    }

    // 閒置：小動作 → 打瞌睡 → 睡著；一有動靜就醒來抖一抖
    rest(dt) {
      const calm = !this.busy && !this.scene && this.danceAmt < 0.05;
      if (this.scene) {
        this.sceneAmt = clamp(this.sceneAmt + (this.sceneOn ? dt / 0.3 : -dt / 0.18));
        if (!this.sceneOn && this.sceneAmt <= 0) this.scene = null;
      }
      this.sceneOn = false; // 沒有被續播就淡出
      if (this.act) {
        if (this.actEnd) this.actAmt -= dt / 0.14; else this.actT += dt / ACTS[this.act];
        if (this.actT >= 1 || this.actAmt <= 0) this.act = null;
      }
      if (calm && !this.act && !this.sleeping && this.sleepT < 0) {
        if (this.solo && this.still > this.sleepAfter) this.doze();
        else if ((this.nextAct -= dt) < 0) {
          const r = this.random();
          this.start(r < 0.45 ? 'preen' : r < 0.75 ? 'stretch' : 'ruffle');
          this.nextAct = 4 + this.random() * 3;
        }
      }
      if (this.sleeping) {
        this.sleepT += dt;
        if (this.sleepT > 3.5 && (this.snore -= dt) < 0) { this.snore = 1.5; this.onSnore(); }
      } else if (this.sleepT >= 0 && (this.wake += dt / 0.3) >= 1) {
        const deep = this.sleepT > 2.6;
        this.sleepT = -1; this.wake = 0;
        if (deep && !this.pending) this.start('ruffle');
        if (deep) this.onSay('wake', this);
      }

      this.beatLeft = max(0, this.beatLeft - dt);
      this.danceAmt += ((this.beatLeft > 0 && !this.busy ? 1 : 0) - this.danceAmt) * (1 - exp(-dt * 10));
      this.dancePhase = this.danceAmt > 0.02 ? this.dancePhase + dt * 2.4 : 0;
    }

    // 視線與眨眼。鳥轉頭是「一格一格」的：停住、快速甩到新角度、再停住
    face(dt) {
      const r = this.random, quiet = this.busy || this.act || this.scene || this.sleepT >= 0;
      if ((this.nextLook -= dt) < 0) {
        this.nextLook = 0.7 + r() * 2.4;
        this.lookTo = [(r() - 0.5) * 1.5, (r() - 0.35) * 0.4, r() < 0.3 ? (r() < 0.5 ? -1 : 1) * 0.5 : (r() - 0.5) * 0.12];
      }
      if (this.gaze) {
        const g = this.toward(this.gaze.x, this.gaze.y);
        this.lookTo = [clamp(wrap(g.yaw - this.heading), -1.3, 1.3), this.gaze.pitch || 0, this.lookTo[2]];
      }
      const k = 1 - exp(-dt * 22);
      this.look = this.look.map((v, i) => v + ((quiet ? 0 : this.lookTo[i]) - v) * k);
      this.blinkT += dt;
      if ((this.nextBlink -= dt) < 0) { this.blinkT = 0; this.nextBlink = 1.8 + r() * 3.6; }
      this.lid = this.blinkT < 0.16 ? abs(this.blinkT / 0.08 - 1) : 1;
    }

    pose() {
      const { t, heading, look, lid, walkAmt, phase, fast, air, beat, flare, bank, lift, act, sleepT, wake, danceAmt, dancePhase, danceShift, peckT, target, carryAmt, effort, scene, sceneAmt, sleepStyle } = this;
      const p = Parrot.pose({
        t, heading, look, lid, walkAmt, phase, fast, air, beat, flare, bank, lift,
        act, actU: this.actT, actAmt: this.actAmt, side: this.actSide, sleepT, wake, sleepStyle, scene, sceneAmt,
        danceAmt, dancePhase: dancePhase + danceShift, peckT, target, carryAmt, effort,
      }, this.species);
      if (this.sing > 0) { // 嘴巴跟著叫聲開合，脖子伸一下
        const a = smooth(0, 0.05, this.sing) * smooth(0, 0.04, this.singFor - this.sing);
        p.jaw = max(p.jaw, (0.3 + 0.16 * sin(t * 55)) * a);
        p.head[1] += 1.2 * a;
      }
      p.swing = this.swing;
      p.pivot = this.pivot || [0, 0];
      return p;
    }
  };
}
