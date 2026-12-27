// 鸚鵡的叫聲。全部即時合成，沒有任何錄音檔。
//
// 一聲叫由幾個音符組成；音符是一條音高曲線，加上品種的嗓音（泛音、沙啞、氣音）。
// synth 是純函式（樂句 → 取樣值），不需要喇叭就能檢查。
'use strict';

{
  const { sin, cos, PI, min, max, ceil, floor, exp, log } = Math;
  const TAU = PI * 2;
  const clamp = (x, a = 0, b = 1) => min(b, max(a, x));

  // pitch：基準音高 Hz；bright：泛音遞減的比例；rough：沙啞程度；breath：氣音
  const VOICES = {
    sun: { pitch: 1750, bright: 0.58, rough: 0.5, breath: 0.09 }, // 沙啞、熱情
    ringneck: { pitch: 2300, bright: 0.28, rough: 0.08, breath: 0.03 }, // 清亮、尖細
    senegal: { pitch: 1300, bright: 0.36, rough: 0.14, breath: 0.05 }, // 低一點，像吹口哨
  };
  for (const [name, voice] of Object.entries(VOICES)) Parrot.SPECIES[name].voice = { name, ...voice };

  // 樂句：f 是相對於基準音高的曲線，at 與 dur 是秒。可以依品種不同
  const CALLS = {
    pip: [{ at: 0, dur: 0.08, f: [1.1, 1.5, 1.25] }],
    chirp: [{ at: 0, dur: 0.09, f: [1, 1.4, 1.2], amp: 0.8 }, { at: 0.12, dur: 0.13, f: [1.2, 1.75, 1.1] }],
    ask: [{ at: 0, dur: 0.24, f: [1.05, 0.95, 1.2, 1.8], rough: 0.05 }],
    peep: [{ at: 0, dur: 0.055, f: [1.5, 1.85], rough: 0 }, { at: 0.1, dur: 0.055, f: [1.6, 1.95], rough: 0 }],
    coo: [{ at: 0, dur: 0.34, f: [0.5, 0.56, 0.47], rough: 0.75, growl: 27, amp: 0.8 }, { at: 0.38, dur: 0.26, f: [0.52, 0.45], rough: 0.75, growl: 24, amp: 0.55 }],
    squawk: [{ at: 0, dur: 0.21, f: [0.95, 1.35, 1.2, 0.8], rough: 0.8, bright: 0.72, breath: 0.16 }],
    trill: [0, 1, 2, 3, 4, 5].map((i) => ({ at: i * 0.085, dur: 0.07, f: i % 2 ? [1.55, 1.3] : [1.15, 1.45], amp: 0.65 + 0.07 * i })),
    call: {
      sun: [{ at: 0, dur: 0.17, f: [1.05, 1.6, 1.5, 1.15] }, { at: 0.21, dur: 0.23, f: [1.1, 1.72, 1.6, 1.05] }],
      ringneck: [{ at: 0, dur: 0.2, f: [0.95, 1.5, 1.45, 1.05] }, { at: 0.2, dur: 0.1, f: [1.1, 0.78], amp: 0.8 }],
      senegal: [{ at: 0, dur: 0.15, f: [0.9, 1.7] }, { at: 0.18, dur: 0.24, f: [1.6, 1.65, 0.95] }],
    },
  };
  const notesOf = (call, name) => (Array.isArray(CALLS[call]) ? CALLS[call] : CALLS[call][name]);
  Parrot.CALLS = Object.keys(CALLS);

  // 音高曲線：各點等距，之間用餘弦內插（在對數上，聽起來才平順）
  const curve = (f, u) => {
    const x = clamp(u) * (f.length - 1), i = min(f.length - 2, floor(x)), w = (1 - cos((x - i) * PI)) / 2;
    return exp(log(f[i]) * (1 - w) + log(f[i + 1]) * w);
  };

  Parrot.synth = (call, voice, rate, random = Math.random) => {
    const notes = notesOf(call, voice.name);
    const out = new Float32Array(ceil((max(...notes.map((n) => n.at + n.dur)) + 0.02) * rate));
    for (const note of notes) {
      const { pitch, bright, rough, breath, dur, at, f, amp = 1, growl = 74 } = { ...voice, ...note };
      const count = floor(dur * rate), from = floor(at * rate), wobble = random() * TAU;
      let phase = 0, hiss = 0;
      for (let i = 0; i < count; i++) {
        const u = i / count, t = i / rate, hz = pitch * curve(f, u);
        phase += (TAU * hz) / rate;
        let tone = 0, total = 0;
        for (let h = 1, a = 1; h <= 8 && hz * h < rate * 0.42; h++, a *= bright) { tone += sin(phase * h) * a; total += a; }
        const rasp = 1 - rough * (0.5 + 0.5 * sin(TAU * growl * t + wobble + 0.8 * sin(TAU * growl * 0.37 * t)));
        hiss += ((random() * 2 - 1) - hiss) * 0.5; // 柔化過的氣音
        const attack = clamp(t / 0.01), fade = clamp((1 - u) / 0.55);
        const env = (1 - cos(attack * PI)) / 2 * ((1 - cos(fade * PI)) / 2);
        out[from + i] += ((tone / total) * rasp + hiss * breath) * env * amp;
      }
    }
    // 各種叫聲的響度拉到一樣，大小聲只由 gain 決定
    const power = out.reduce((a, v) => a + v * v, 0) / out.length, top = out.reduce((a, v) => max(a, Math.abs(v)), 1e-6);
    const level = min(0.16 / Math.sqrt(power), 0.9 / top);
    return out.map((v) => v * level);
  };

  // 什麼事件叫什麼：gap 是同一種事件至少隔幾秒，gain 是相對音量，own 表示不是使用者引起的
  const EVENTS = {
    peck: { calls: ['pip', 'pip', 'chirp'], gap: 0.3, gain: 0.7 },
    grab: { calls: ['chirp', 'ask'], gap: 1.5, gain: 0.8 },
    fly: { calls: ['call'], gap: 7, gain: 0.9 },
    dance: { calls: ['trill'], gap: 5, gain: 0.7 },
    wake: { calls: ['chirp', 'ask'], gap: 6, gain: 0.7 },
    doze: { calls: ['coo'], gap: 1, gain: 0.4, own: true },
    groom: { calls: ['coo'], gap: 1, gain: 0.45, own: true },
    kiss: { calls: ['peep'], gap: 1.2, gain: 0.5, own: true },
    squabble: { calls: ['squawk'], gap: 0.8, gain: 0.7, own: true },
    tilt: { calls: ['ask'], gap: 0.15, gain: 0.6, own: true },
    chase: { calls: ['chirp', 'pip'], gap: 1, gain: 0.6, own: true },
    chat: { calls: ['chirp', 'call', 'trill', 'ask', 'pip'], gap: 0.4, gain: 0.55, own: true },
  };

  Parrot.Voice = class {
    // chatty：沒事時也會自己叫；volume：0..100
    constructor({ on = true, chatty = true, volume = 50, random = Math.random, Context = globalThis.AudioContext } = {}) {
      Object.assign(this, { on, chatty, volume, random, Context });
      this.clock = 100; this.last = 0; this.said = {}; this.bank = {}; this.live = 0;
      this.nextChat = 6; this.answer = null;
    }
    set(on, chatty, volume) { Object.assign(this, { on, chatty, volume }); }

    // 每格呼叫：計時，並在閒著的時候聊個幾句
    tick(dt, members) {
      this.clock += dt;
      if (this.answer && (this.answer.wait -= dt) < 0) {
        const { c } = this.answer;
        this.answer = null;
        if (c.sleepT < 0 && !c.holding) this.hear('chat', c);
      }
      const awake = members.filter((c) => c.sleepT < 0 && !c.holding);
      if (!this.on || !this.chatty || !awake.length || (this.nextChat -= dt) > 0) return;
      this.nextChat = 18 + this.random() * 32;
      const c = awake[floor(this.random() * awake.length)], others = awake.filter((o) => o !== c);
      this.hear('chat', c);
      if (others.length && this.random() < 0.6) this.answer = { c: others[floor(this.random() * others.length)], wait: 0.6 + this.random() * 0.5 }; // 有同伴回應
    }

    // 某隻鳥遇到某件事；決定要不要叫、叫什麼
    hear(event, c) {
      const { calls, gap, gain, own } = EVENTS[event];
      if (!this.on || (own && !this.chatty) || this.volume <= 0 || this.clock - (this.said[event] ?? 0) < gap) return;
      if (event === 'peck' && this.clock - this.last < 2.5 && this.random() > 0.35) return; // 一直點的時候只偶爾叫
      this.said[event] = this.last = this.clock;
      const seconds = this.play(calls[floor(this.random() * calls.length)], c.species.voice, gain, c.x / (c.width || 1));
      if (seconds) c.speak(seconds);
    }

    // 不管規則，直接叫一聲給人聽
    sample(c) { const s = this.play(this.random() < 0.5 ? 'call' : 'chirp', c.species.voice, 0.7, 0.5); if (s && c.speak) c.speak(s); }

    // 播放一聲，回傳長度（秒）
    play(call, voice, gain = 1, across = 0.5) {
      if (!this.Context || this.live >= 4) return 0;
      const ctx = (this.ctx ||= new this.Context()), key = voice.name + call;
      const takes = (this.bank[key] ||= []); // 每種先後合成三個版本輪著用
      let buffer = takes.length < 3 ? null : takes[floor(this.random() * 3)];
      if (!buffer) {
        const samples = Parrot.synth(call, voice, ctx.sampleRate, this.random);
        buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
        buffer.copyToChannel(samples, 0);
        takes.push(buffer);
      }
      const source = ctx.createBufferSource(), level = ctx.createGain(), pan = ctx.createStereoPanner();
      source.buffer = buffer;
      source.playbackRate.value = 0.95 + this.random() * 0.1;
      level.gain.value = gain * (this.volume / 100) ** 1.6;
      pan.pan.value = clamp(across * 2 - 1, -1, 1) * 0.6 || 0;
      source.connect(level).connect(pan).connect(ctx.destination);
      this.live++;
      clearTimeout(this.rest);
      source.onended = () => {
        // 沒聲音時把音訊裝置還給系統，才不會耗電或妨礙電腦睡眠
        if (--this.live === 0) this.rest = setTimeout(() => ctx.suspend(), 1500);
      };
      source.start();
      if (ctx.state !== 'running') {
        ctx.resume();
        // 瀏覽器要等使用者按過滑鼠才准出聲：還不行就丟掉這一聲，免得之後一口氣全部叫出來
        setTimeout(() => { if (ctx.state !== 'running') { source.onended = null; source.disconnect(); this.live--; } }, 400);
      }
      return buffer.duration / source.playbackRate.value;
    }
  };
}
