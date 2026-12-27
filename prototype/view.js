// 把鸚鵡放到畫面上：每隻一張跟著移動的畫布，加上火花、Z、愛心、羽毛等特效。
// 桌面版的覆蓋視窗也會用同一個類別，所以這裡不碰滑鼠事件和設定介面。
'use strict';

{
  const BIRD_HEIGHT = (Parrot.HEIGHT = 55); // 站立時的高度（單位）
  Parrot.pixelRatio = () => Math.min(3, (devicePixelRatio || 1) * 1.6); // 超取樣，取代 MSAA

  Parrot.View = class {
    // cast：要出場的品種名稱，一隻或三隻
    constructor(layer, { cast = ['sun'], size = 80, x = 0, y = 0, sleepAfter = 20, voice = null } = {}) {
      Object.assign(this, { layer, size, sleepAfter, voice });
      this.dot = document.createElement('div');
      this.dot.className = 'parrot-dot';
      layer.append(this.dot);
      this.sprites = [];
      this.setCast(cast, x, y);
    }

    setCast(cast, x = this.flock.members[0].x, y = this.flock.members[0].y) {
      const { px, py } = this.flock || { px: x, py: y };
      this.flock = new Parrot.Flock(cast, {
        x, y, scale: this.size / BIRD_HEIGHT, sleepAfter: this.sleepAfter,
        onPeck: (a, b) => this.effect('parrot-hit', a, b, [-75, -40, 0, 40, 75].map((d) => `<i style="--a:${d}deg"></i>`).join(''), 300),
        onSnore: (c) => this.snore(c),
        onSay: (event, c) => this.voice && this.voice.hear(event, c),
        onHeart: (a, b, s) => this.effect('parrot-heart', a, b, `<b style="font-size:${17 * s}px">♥</b>`, 1500),
        onFeather: (a, b, s, color) => this.effect('parrot-feather', a, b, `<b style="width:${11 * s}px;height:${5 * s}px;background:${color};--x:${(Math.random() - 0.5) * 70 * s}px;--y:${34 * s}px"></b>`, 1300),
      });
      this.flock.pointer(px, py);
      while (this.sprites.length > cast.length) { // 釋放多餘的 WebGL 環境
        const { canvas, renderer } = this.sprites.pop();
        renderer.gl.getExtension('WEBGL_lose_context')?.loseContext();
        canvas.remove();
      }
      while (this.sprites.length < cast.length) {
        const canvas = document.createElement('canvas');
        this.layer.append(canvas);
        this.sprites.push({ canvas, renderer: new Parrot.Renderer(canvas) });
      }
      this.setSize(this.size);
    }
    setSize(px) {
      this.size = px;
      this.flock.scale = px / BIRD_HEIGHT;
      this.sprites.forEach((s) => s.renderer.resize(Parrot.BOX * this.flock.scale, Parrot.pixelRatio()));
    }
    setSleepAfter(seconds) { this.sleepAfter = this.flock.sleepAfter = seconds; }

    frame(dt) {
      const { flock } = this;
      flock.width = this.layer.clientWidth;
      flock.update(dt);
      if (this.voice) this.voice.tick(dt, flock.members);
      flock.members.forEach((c, i) => {
        const { canvas, renderer } = this.sprites[i], half = (Parrot.BOX * c.scale) / 2;
        renderer.draw(Parrot.solve(c.pose(), c.species), c.species);
        canvas.style.transform = `translate(${c.x - half}px,${c.y - half - Parrot.CENTER_V * c.scale}px)`; // 對位點是兩腳之間的地面
        canvas.style.zIndex = c.holding ? 5000 : Math.max(1, Math.round(c.y)); // 站在前面的蓋住後面的
      });
      this.dot.style.transform = `translate(${flock.px}px,${flock.py}px)`;
    }

    effect(className, x, y, html, life) {
      const el = document.createElement('div');
      el.className = className;
      el.style.transform = `translate(${x}px,${y}px)`;
      el.innerHTML = html;
      this.layer.append(el);
      setTimeout(() => el.remove(), life);
    }
    snore(c) {
      const [u, v] = Parrot.project(Parrot.add(c.pose().head, [0, 13, 0]), c.heading);
      this.effect('parrot-z', c.x + u * c.scale, c.y + v * c.scale, `<b style="font-size:${13 * c.scale}px">z</b>`, 2400);
    }
  };
}
