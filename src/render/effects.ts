/**
 * 演出（実時間で動く。判定・進行速度には一切影響しない）。
 * 粒子（紙吹雪・扉の破片・バリアの破片・星）、浮かぶ文字、帯（SPEED UP など）、画面の揺れ・光。
 */

type Shape = 'rect' | 'circle' | 'shard' | 'star' | 'heart';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  g: number;
  life: number;
  max: number;
  size: number;
  color: string;
  shape: Shape;
  rot: number;
  vr: number;
  drag: number;
}

interface FloatText {
  text: string;
  x: number;
  y: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  stroke: string;
}

interface Banner {
  text: string;
  sub: string;
  color: string;
  life: number;
  max: number;
}

const CONFETTI = ['#ff5d8f', '#ffc93c', '#4ecdc4', '#7b6cff', '#ff8c42', '#5ad45a'];

export class Effects {
  reduced = false;
  private parts: Particle[] = [];
  private texts: FloatText[] = [];
  private banners: Banner[] = [];
  private shakeT = 0;
  private shakeAmp = 0;
  private flashT = 0;
  private flashColor = '#fff';
  /** 画面の左右の縁の光（問題を読む中央は光らせない） */
  private glowT = 0;
  private glowMax = 1;
  private glowColor = 'rgba(255,228,92,';

  clear(): void {
    this.parts = [];
    this.texts = [];
    this.banners = [];
    this.shakeT = 0;
    this.flashT = 0;
    this.glowT = 0;
  }

  private n(k: number): number {
    return this.reduced ? Math.max(1, Math.round(k * 0.3)) : k;
  }

  private add(p: Partial<Particle> & { x: number; y: number }): void {
    this.parts.push({ vx: 0, vy: 0, g: 900, life: 0, max: 900, size: 6, color: '#fff', shape: 'rect', rot: Math.random() * 6.28, vr: 0, drag: 0.6, ...p });
  }

  /** 正解：紙吹雪 */
  confetti(x: number, y: number, power = 1): void {
    const k = this.n(Math.round(36 * power));
    for (let i = 0; i < k; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
      const v = 260 + Math.random() * 420 * power;
      this.add({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v,
        g: 760,
        max: 900 + Math.random() * 600,
        size: 6 + Math.random() * 8,
        color: CONFETTI[i % CONFETTI.length],
        shape: Math.random() < 0.3 ? 'circle' : 'rect',
        vr: (Math.random() - 0.5) * 18,
        drag: 1.2,
      });
    }
  }

  /** 扉が弾け飛ぶ（扉の色の破片） */
  doorBurst(x: number, y: number, w: number, h: number, color: string, outward: number): void {
    const k = this.n(14);
    for (let i = 0; i < k; i++) {
      const px = x + (Math.random() - 0.5) * w;
      const py = y - Math.random() * h;
      this.add({
        x: px,
        y: py,
        vx: (px - x) * 4 + outward * (120 + Math.random() * 260),
        vy: -200 - Math.random() * 380,
        g: 1300,
        max: 700 + Math.random() * 300,
        size: Math.max(6, w * (0.08 + Math.random() * 0.12)),
        color,
        shape: 'rect',
        vr: (Math.random() - 0.5) * 22,
        drag: 0.4,
      });
    }
  }

  /** 不正解：バリアが割れる（水色の破片） */
  barrierBreak(x: number, y: number, r: number): void {
    const k = this.n(22);
    for (let i = 0; i < k; i++) {
      const a = (i / k) * Math.PI * 2 + Math.random() * 0.3;
      const v = 220 + Math.random() * 260;
      this.add({
        x: x + Math.cos(a) * r,
        y: y + Math.sin(a) * r,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - 120,
        g: 700,
        max: 650 + Math.random() * 300,
        size: 8 + Math.random() * 10,
        color: i % 3 === 0 ? '#ffffff' : '#8fe3ff',
        shape: 'shard',
        vr: (Math.random() - 0.5) * 16,
        drag: 1.4,
      });
    }
    if (!this.reduced) this.shake(12, 280);
    this.flash('rgba(255,80,80,0.28)', 220);
  }

  /** 報酬：回復（ハート）／ボーナス（星） */
  reward(x: number, y: number, kind: 'recover' | 'bonus'): void {
    const k = this.n(16);
    for (let i = 0; i < k; i++) {
      const a = (i / k) * Math.PI * 2;
      const v = 160 + Math.random() * 160;
      this.add({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - 160,
        g: 300,
        max: 1000 + Math.random() * 400,
        size: 10 + Math.random() * 8,
        color: kind === 'recover' ? '#ff6b9a' : '#ffd23c',
        shape: kind === 'recover' ? 'heart' : 'star',
        vr: (Math.random() - 0.5) * 4,
        drag: 1.6,
      });
    }
    this.flash(kind === 'recover' ? 'rgba(255,140,190,0.25)' : 'rgba(255,220,80,0.3)', 300);
  }

  /** 終了：大きめの破片と揺れ */
  gameOver(x: number, y: number): void {
    this.barrierBreak(x, y, 30);
    if (!this.reduced) this.shake(20, 500);
    this.flash('rgba(40,20,60,0.35)', 700);
  }

  text(text: string, x: number, y: number, size: number, color: string, stroke = 'rgba(40,30,60,0.85)', ms = 900): void {
    this.texts.push({ text, x, y, vy: -70, life: 0, max: ms, size, color, stroke });
  }

  banner(text: string, sub = '', color = '#ffd23c', ms = 1300): void {
    this.banners = this.banners.filter((b) => b.life < b.max * 0.5);
    this.banners.push({ text, sub, color, life: 0, max: ms });
  }

  shake(amp: number, ms: number): void {
    if (this.reduced) return;
    this.shakeAmp = Math.max(this.shakeAmp, amp);
    this.shakeT = Math.max(this.shakeT, ms);
  }

  /**
   * 画面の左右の縁をふわっと光らせる（rgb は '255,228,92' の形）。中央（問題・選択肢を読む場所）には色をのせない。
   * 演出軽減 ON では出さない
   */
  edgeGlow(rgb: string, ms = 450): void {
    if (this.reduced) return;
    this.glowColor = `rgba(${rgb},`;
    this.glowT = ms;
    this.glowMax = ms;
  }

  flash(color: string, ms: number): void {
    if (this.reduced) return;
    this.flashColor = color;
    this.flashT = ms;
  }

  update(dtMs: number): void {
    const dt = Math.min(dtMs, 50) / 1000;
    for (const p of this.parts) {
      p.life += dtMs;
      p.vy += p.g * dt;
      const k = Math.exp(-p.drag * dt);
      p.vx *= k;
      p.vy *= k;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
    }
    this.parts = this.parts.filter((p) => p.life < p.max);
    for (const t of this.texts) {
      t.life += dtMs;
      t.y += t.vy * dt;
      t.vy *= Math.exp(-2.2 * dt);
    }
    this.texts = this.texts.filter((t) => t.life < t.max);
    for (const b of this.banners) b.life += dtMs;
    this.banners = this.banners.filter((b) => b.life < b.max);
    this.shakeT = Math.max(0, this.shakeT - dtMs);
    if (this.shakeT === 0) this.shakeAmp = 0;
    this.flashT = Math.max(0, this.flashT - dtMs);
    this.glowT = Math.max(0, this.glowT - dtMs);
  }

  /** 画面の揺れのずれ（描画の最初に translate する） */
  offset(): { x: number; y: number } {
    if (this.shakeT <= 0) return { x: 0, y: 0 };
    const a = this.shakeAmp * Math.min(1, this.shakeT / 200);
    return { x: (Math.random() - 0.5) * 2 * a, y: (Math.random() - 0.5) * 2 * a };
  }

  draw(ctx: CanvasRenderingContext2D, W: number, H: number, font: string): void {
    for (const p of this.parts) {
      const a = 1 - p.life / p.max;
      ctx.globalAlpha = Math.min(1, a * 1.6);
      ctx.fillStyle = p.color;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      const s = p.size;
      switch (p.shape) {
        case 'rect':
          ctx.fillRect(-s / 2, -s / 3, s, (s * 2) / 3);
          break;
        case 'circle':
          ctx.beginPath();
          ctx.arc(0, 0, s / 2, 0, Math.PI * 2);
          ctx.fill();
          break;
        case 'shard':
          ctx.beginPath();
          ctx.moveTo(0, -s / 2);
          ctx.lineTo(s / 3, s / 2);
          ctx.lineTo(-s / 3, s / 3);
          ctx.closePath();
          ctx.fill();
          break;
        case 'star':
          starPath(ctx, s / 2);
          ctx.fill();
          break;
        case 'heart':
          heartPath(ctx, s / 2);
          ctx.fill();
          break;
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const t of this.texts) {
      const k = t.life / t.max;
      const pop = k < 0.12 ? 0.6 + (k / 0.12) * 0.5 : k < 0.2 ? 1.1 - ((k - 0.12) / 0.08) * 0.1 : 1;
      ctx.globalAlpha = k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1;
      ctx.font = `900 ${Math.round(t.size * pop)}px ${font}`;
      ctx.lineWidth = Math.max(3, t.size * 0.16);
      ctx.strokeStyle = t.stroke;
      ctx.lineJoin = 'round';
      ctx.strokeText(t.text, t.x, t.y);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.globalAlpha = 1;

    for (const b of this.banners) {
      const k = b.life / b.max;
      const inK = Math.min(1, k / 0.15);
      const outK = k > 0.75 ? (k - 0.75) / 0.25 : 0;
      const x = W / 2 + (1 - easeOut(inK)) * W * 0.6 - outK * W * 0.6;
      const y = H * 0.36;
      const size = Math.min(W * 0.12, 54);
      ctx.globalAlpha = 1 - outK;
      ctx.fillStyle = 'rgba(30,20,60,0.55)';
      ctx.fillRect(0, y - size * 0.85, W, size * (b.sub ? 2.2 : 1.7));
      ctx.font = `italic 900 ${Math.round(size)}px ${font}`;
      ctx.lineWidth = size * 0.14;
      ctx.strokeStyle = 'rgba(30,20,60,0.9)';
      ctx.strokeText(b.text, x, y);
      ctx.fillStyle = b.color;
      ctx.fillText(b.text, x, y);
      if (b.sub) {
        ctx.font = `800 ${Math.round(size * 0.42)}px ${font}`;
        ctx.fillStyle = '#fff';
        ctx.fillText(b.sub, x, y + size * 0.8);
      }
    }
    ctx.globalAlpha = 1;

    if (this.glowT > 0) {
      const a = 0.55 * (this.glowT / this.glowMax);
      const w = Math.max(18, W * 0.07);
      for (const [x0, x1] of [
        [0, w],
        [W, W - w],
      ] as const) {
        const gr = ctx.createLinearGradient(x0, 0, x1, 0);
        gr.addColorStop(0, `${this.glowColor}${a.toFixed(3)})`);
        gr.addColorStop(1, `${this.glowColor}0)`);
        ctx.fillStyle = gr;
        ctx.fillRect(Math.min(x0, x1), 0, w, H);
      }
    }

    if (this.flashT > 0) {
      ctx.globalAlpha = Math.min(1, this.flashT / 200);
      ctx.fillStyle = this.flashColor;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }
  }
}

function easeOut(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export function starPath(ctx: CanvasRenderingContext2D, r: number): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 === 0 ? r : r * 0.45;
    if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
    else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  ctx.closePath();
}

export function heartPath(ctx: CanvasRenderingContext2D, r: number): void {
  ctx.beginPath();
  ctx.moveTo(0, r * 0.9);
  ctx.bezierCurveTo(-r * 1.4, -r * 0.1, -r * 0.7, -r * 1.1, 0, -r * 0.4);
  ctx.bezierCurveTo(r * 0.7, -r * 1.1, r * 1.4, -r * 0.1, 0, r * 0.9);
  ctx.closePath();
}
