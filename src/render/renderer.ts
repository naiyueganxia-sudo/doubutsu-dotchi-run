import type { Lane } from '../core/config.ts';
import type { GateContent } from '../core/types.ts';
import { drawAnimal } from './animal.ts';
import type { AnimalId } from './animals.ts';
import { Effects } from './effects.ts';
import { qualitySpec, type QualitySpec } from './quality.ts';
import { PaletteBlender, css, paletteFor, type DecoKind, type Palette, type RGB } from './palette.ts';
import { computeLayout, depthScale, fadeIn, gateBox, groundY, type Layout, type ViewParams } from './projection.ts';

export const FONT = '"Hiragino Maru Gothic ProN", "BIZ UDPGothic", "Yu Gothic UI", "Meiryo", "Noto Sans JP", system-ui, sans-serif';

/** 描画側だけで持つ、判定済みゲートの見た目（判定には使わない） */
export interface GateMark {
  lane: Lane;
  correct: boolean;
}

export interface Scene {
  /** 描画に使うゲーム時刻（小数可） */
  t: number;
  /** 前進位置（ゲート単位） */
  D: number;
  /** 動物の横位置 0..1 */
  x: number;
  lean: number;
  gateAt(i: number): GateContent;
  marks: ReadonlyMap<number, GateMark>;
  barrier: number;
  barrierMax: number;
  /** 一時停止などで問題を隠す */
  hideGates: boolean;
  still: boolean;
  hurt: number;
  joy: number;
  /** 看板に添える正解率の文字（表示 OFF・不要なら null）。判定には使わない */
  accuracyAt?: (i: number) => string | null;
  /** 動物の種類（見た目だけ。既定 shiba） */
  animal?: AnimalId;
  /** ミス後の停止中なら残り時間（ms）と長さ。カウント（3・2・1）を動物の上に出す。一時停止（ポーズ）とは別 */
  stop?: { leftMs: number; totalMs: number } | null;
}

/** 扉の色（左＝赤みのピンク、右＝青。参考画像の「赤と青の扉」から。今の配色に合わせて少しやわらかく） */
export const DOOR_COLORS: readonly [string, string] = ['#ff6f8e', '#4f9bff'];
const DOOR_DARK: readonly [string, string] = ['#d6476b', '#2f73d6'];
/** 扉の面に書く白い文字の縁取り */
const DOOR_INK: readonly [string, string] = ['#a8264a', '#1d4fa3'];

/** 決定的な疑似乱数（飾りの配置用。ゲームの乱数は使わない） */
function hash01(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return ((h >>> 0) % 10000) / 10000;
}

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly fx = new Effects();
  readonly palette = new PaletteBlender('ikimono');
  L: Layout;
  private dpr = 1;
  private insets = { top: 70, bottom: 20 };
  private view: ViewParams = { gatesAhead: 3, focal: 1.6, minFontPx: 14 };
  /** 画質（画素の倍率の上限・雲・飾りの数・景色。src/app/perf.ts）。見た目だけ */
  private q: QualitySpec = qualitySpec(2);
  /** 演出軽減：背景の動き（雲・草の揺れ・空の生き物）を止める */
  reducedMotion = false;

  get quality(): QualitySpec {
    return this.q;
  }

  setQuality(q: QualitySpec): void {
    if (q.dprCap === this.q.dprCap && q.clouds === this.q.clouds && q.decoDensity === this.q.decoDensity && q.decoFar === this.q.decoFar && q.scenery === this.q.scenery) return;
    this.q = q;
    this.resize();
  }

  /** いまの画素の倍率（性能の表示用） */
  get pixelRatio(): number {
    return this.dpr;
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D が使えません');
    this.ctx = ctx;
    this.L = computeLayout(360, 640, this.view, this.insets);
    this.resize();
  }

  setView(v: ViewParams, insets?: { top: number; bottom: number }): void {
    this.view = { ...v };
    if (insets) this.insets = insets;
    this.resize();
  }

  resize(): void {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.dpr = Math.min(this.q.dprCap, window.devicePixelRatio || 1);
    const pw = Math.round(w * this.dpr);
    const ph = Math.round(h * this.dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.L = computeLayout(w, h, this.view, this.insets);
  }

  /** d=0 でのレーン中心の x（演出の位置合わせ用） */
  laneX(lane: Lane, d = 0): number {
    const half = this.L.roadHalf0 * depthScale(d, this.L.view.focal);
    return this.L.cx + (lane === 0 ? -0.5 : 0.5) * half;
  }

  animalX(x01: number): number {
    return this.L.cx + (x01 - 0.5) * this.L.roadHalf0;
  }

  /** 扉の高さ（gateBox：遠近どおりの高さと「選択肢の文字×1.65」の大きいほう × 扉の縦の長さの倍率） */
  doorH(d: number): number {
    return gateBox(this.L, d).doorH;
  }

  draw(sc: Scene, realMs: number, dtMs: number): void {
    const { ctx, L } = this;
    const pal = this.palette.update(dtMs);
    this.fx.update(dtMs);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const off = this.fx.offset();
    ctx.translate(off.x, off.y);

    this.drawWorld(sc, pal, realMs);

    const ahead = L.view.gatesAhead;
    const first = Math.max(0, Math.ceil(sc.D - 0.8));
    const last = Math.floor(sc.D + ahead);
    const ahead_: number[] = [];
    const passed: number[] = [];
    for (let i = last; i >= first; i--) (i - sc.D >= 0 ? ahead_ : passed).push(i);
    if (!sc.hideGates) this.drawGates(sc, ahead_);

    const ax = this.animalX(sc.x);
    drawAnimal(ctx, ax, L.playerY, L.animalR, realMs, {
      lean: sc.lean,
      barrier: sc.barrier,
      barrierMax: sc.barrierMax,
      hurt: sc.hurt,
      joy: sc.joy,
      still: sc.still,
      tread: !!sc.stop,
    }, sc.animal);

    if (!sc.hideGates) this.drawGates(sc, passed);
    if (sc.stop && !sc.hideGates) this.drawStopCount(sc.stop.leftMs, sc.stop.totalMs);

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.fx.draw(ctx, L.W, L.H, FONT);
  }

  /**
   * ミス後の停止のカウント（3・2・1）。足元の左右レーンのあいだ（動物の横）に出す丸い札。
   * 画面中央の大きな表示（開始・一時停止の再開）とは場所を分け、次の扉の問題・「ミス！」の文字・動物を隠さない。
   * 周りの輪で残り時間を見せる。数字が変わる瞬間に少し弾む
   */
  stopCountPos(): { x: number; y: number } {
    return { x: this.L.cx, y: this.L.playerY - this.L.animalR * 1.25 };
  }

  private drawStopCount(leftMs: number, totalMs: number): void {
    const { ctx, L } = this;
    const n = Math.max(1, Math.ceil(leftMs / 1000));
    const inSec = (leftMs % 1000) / 1000 || 1; // 1 → 0 へ減る
    const pop = inSec > 0.85 ? 1 + (inSec - 0.85) * 1.6 : 1;
    const R = Math.max(24, L.animalR * 0.95) * pop;
    const { x, y } = this.stopCountPos();
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.94)';
    ctx.beginPath();
    ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = Math.max(3, R * 0.16);
    ctx.strokeStyle = 'rgba(123,108,255,0.22)';
    ctx.stroke();
    const frac = totalMs > 0 ? Math.max(0, Math.min(1, leftMs / totalMs)) : 0;
    ctx.strokeStyle = '#7b6cff';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
    ctx.stroke();
    ctx.fillStyle = '#5a4bd8';
    ctx.font = `900 ${Math.round(R * 1.25)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(n), x, y + R * 0.06);
    ctx.restore();
  }

  // ---- 背景・道 ----

  private quad(d1: number, d2: number, half1: number, half2: number, color: string): void {
    const { ctx, L } = this;
    const y1 = groundY(L, d1);
    const y2 = groundY(L, d2);
    const s1 = depthScale(d1, L.view.focal);
    const s2 = depthScale(d2, L.view.focal);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(L.cx - half1 * s1, y1);
    ctx.lineTo(L.cx + half1 * s1, y1);
    ctx.lineTo(L.cx + half2 * s2, y2);
    ctx.lineTo(L.cx - half2 * s2, y2);
    ctx.closePath();
    ctx.fill();
  }

  private drawWorld(sc: Scene, pal: Palette, realMs: number): void {
    const { ctx, L } = this;
    const W = L.W;
    // 空
    const sky = ctx.createLinearGradient(0, 0, 0, L.horizonY);
    sky.addColorStop(0, css(pal.skyTop));
    sky.addColorStop(1, css(pal.skyBottom));
    ctx.fillStyle = sky;
    ctx.fillRect(-40, -40, W + 80, L.horizonY + 41);
    // 雲（実時間でゆっくり流れる。演出軽減では止める。画質「低」では描かない）
    const motionMs = this.reducedMotion ? 0 : realMs;
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    for (let k = 0; k < (this.q.clouds ? 4 : 0); k++) {
      const cxk = ((hash01(k, 7) * W + motionMs * (0.006 + k * 0.002)) % (W + 160)) - 80;
      const cyk = L.horizonY * (0.25 + 0.5 * hash01(k, 3));
      const r = 10 + 14 * hash01(k, 5);
      ctx.beginPath();
      ctx.arc(cxk, cyk, r, 0, Math.PI * 2);
      ctx.arc(cxk + r, cyk + 2, r * 0.8, 0, Math.PI * 2);
      ctx.arc(cxk - r, cyk + 3, r * 0.7, 0, Math.PI * 2);
      ctx.fill();
    }
    // 空の景色（ジャンルごと。重みでふわっと入れ替える。画質「低」では描かない）
    if (this.q.scenery) drawSky(ctx, L.horizonY, W, pal, motionMs);
    // 地面
    ctx.fillStyle = css(pal.ground);
    ctx.fillRect(-40, L.horizonY, W + 80, L.H - L.horizonY + 40);
    // 地平線の景色（丘・山・街並み）。ジャンルが変わるときは重みでふわっと入れ替える
    const base = ctx.globalAlpha;
    if (pal.far.mountains > 0.01) {
      ctx.globalAlpha = base * Math.min(1, pal.far.mountains);
      drawMountains(ctx, L.horizonY, W, pal);
    }
    if (pal.far.town > 0.01) {
      ctx.globalAlpha = base * Math.min(1, pal.far.town);
      drawTown(ctx, L.horizonY, W, pal);
    }
    if (pal.far.sea > 0.01) {
      ctx.globalAlpha = base * Math.min(1, pal.far.sea);
      drawSea(ctx, L.horizonY, W, pal, motionMs, this.q.scenery);
    }
    if (pal.far.mesa > 0.01) {
      ctx.globalAlpha = base * Math.min(1, pal.far.mesa);
      drawMesas(ctx, L.horizonY, W, pal);
    }
    if (pal.far.hills > 0.01) {
      ctx.globalAlpha = base * Math.min(1, pal.far.hills);
      ctx.fillStyle = css(shade(pal.ground, -18));
      ctx.beginPath();
      ctx.moveTo(-40, L.horizonY + 1);
      for (let x = -40; x <= W + 40; x += 20) ctx.lineTo(x, L.horizonY - 8 - 10 * Math.sin(x / 47) - 6 * Math.sin(x / 13));
      ctx.lineTo(W + 40, L.horizonY + 1);
      ctx.fill();
    }
    ctx.globalAlpha = base;

    // 地面の帯（速さを感じさせる）
    const far = 40;
    const step = 0.5;
    const half = L.roadHalf0;
    const wide = Math.max(W, L.H) * 4;
    for (let p = Math.floor((sc.D - 1) / step) * step; p < sc.D + 14; p += step) {
      const k = Math.round(p / step);
      if (k % 2 !== 0) continue;
      const d1 = Math.max(-0.95, p - sc.D);
      const d2 = p + step - sc.D;
      if (d2 <= -0.95) continue;
      this.quad(d1, d2, wide, wide, css(shade(pal.ground, 8)));
    }

    // 道
    this.quad(-0.95, far, half * 1.06, half * 1.06, css(pal.edge));
    this.quad(-0.95, far, half, half, css(pal.road));
    const bandStep = 0.25;
    for (let p = Math.floor((sc.D - 1) / bandStep) * bandStep; p < sc.D + 16; p += bandStep) {
      const k = Math.round(p / bandStep);
      if (k % 2 !== 0) continue;
      const d1 = Math.max(-0.95, p - sc.D);
      const d2 = p + bandStep - sc.D;
      if (d2 <= -0.95) continue;
      this.quad(d1, d2, half, half, css(pal.roadAlt));
    }
    // 中央の破線
    for (let p = Math.floor((sc.D - 1) / 0.5) * 0.5; p < sc.D + 16; p += 0.5) {
      const d1 = Math.max(-0.95, p - sc.D);
      const d2 = p + 0.22 - sc.D;
      if (d2 <= -0.95) continue;
      this.quad(d1, d2, half * 0.025, half * 0.025, 'rgba(255,255,255,0.85)');
    }
    // 地平線のかすみ
    const haze = ctx.createLinearGradient(0, L.horizonY - 4, 0, L.horizonY + (L.playerY - L.horizonY) * 0.25);
    haze.addColorStop(0, css(pal.skyBottom, 0.9));
    haze.addColorStop(1, css(pal.skyBottom, 0));
    ctx.fillStyle = haze;
    ctx.fillRect(-40, L.horizonY - 4, W + 80, (L.playerY - L.horizonY) * 0.25 + 4);

    // 両脇の飾り（遠い順）
    const decoFar = this.q.decoFar;
    const items: { d: number; side: number; k: number }[] = [];
    for (let p = Math.floor(sc.D / 0.5) * 0.5 + 0.25; p < sc.D + decoFar; p += 0.5) {
      const d = p - sc.D;
      if (d < -0.6) continue;
      const k = Math.round((p - 0.25) / 0.5);
      items.push({ d, side: -1, k }, { d, side: 1, k });
    }
    items.sort((a, b) => b.d - a.d);
    // 小物は、その位置のゲートのジャンルの形と色で描く（背景の色を変えないコースでも、小物でジャンルが分かる。ユーザー決定 2026-12-10）
    const decoPal = (d: number): Palette => {
      const i = Math.min(Math.ceil(sc.D + d), Math.floor(sc.D + L.view.gatesAhead));
      try {
        return paletteFor(sc.gateAt(Math.max(0, i)).meta.genre);
      } catch {
        return pal;
      }
    };
    const density = this.q.decoDensity;
    for (const it of items) {
      const hk = hash01(it.k, it.side + 5);
      if (hk < 0.22 || hk > 0.22 + 0.78 * density) continue;
      const s = depthScale(it.d, L.view.focal);
      const y = groundY(L, it.d);
      const x = L.cx + it.side * half * s * (1.32 + 0.55 * hash01(it.k, it.side));
      const size = half * s * (0.28 + 0.16 * hash01(it.k, it.side + 9));
      const alpha = Math.min(1, (decoFar - it.d) / 2);
      ctx.globalAlpha = alpha;
      const dp = decoPal(it.d);
      drawDeco(ctx, dp.decoKind, x, y, size, dp, hash01(it.k, it.side + 2), motionMs);
    }
    ctx.globalAlpha = 1;
  }

  // ---- ゲート ----

  /** ゲートの不透明度（遠端のフェードイン・通過後のフェードアウト）。描かないなら 0 */
  private gateAlpha(d: number): number {
    const alphaIn = fadeIn(d, this.L.view.gatesAhead);
    const alphaOut = d < 0 ? Math.max(0, 1 + d * 3.5) : 1;
    const a = alphaIn * alphaOut;
    return a <= 0.01 ? 0 : a;
  }

  /**
   * ゲートを奥から順に、1つずつまるごと描く（壁・扉・看板・文字）。
   * 手前のゲートの壁・扉・看板は、奥のゲートを文字ごと隠す。窓（くり抜き）の部分だけ奥が見えるので、
   * 奥の文字は窓の形で切り抜かれて見え、どのゲートの何に書いてあるかが分かる（2026-11-30 ユーザーの感想「文字だけ浮いてる」）
   */
  private drawGates(sc: Scene, indices: readonly number[]): void {
    for (const i of indices) {
      this.drawGate(sc, i, i - sc.D, 'body');
      this.drawGate(sc, i, i - sc.D, 'text');
    }
  }

  /** 窓の四角（扉ごと）。高さが小さすぎれば null */
  /** 窓の四角（扉ごと）。内側（扉と扉のあいだの側）の枠は細く（奥のゲートは中央寄りに見えるので、文字が切れにくいように）。高さが小さすぎれば null */
  private windowRect(box: ReturnType<typeof gateBox>, lane: Lane): { x: number; y: number; w: number; h: number; r: number } | null {
    const outer = box.win.inset;
    const inner = box.win.inset * 0.45;
    const w = box.doorW - outer - inner;
    if (box.win.h <= 4 || w <= 4) return null;
    const x0 = box.doorX[lane];
    return { x: lane === 0 ? x0 + outer : x0 + inner, y: box.win.top, w, h: box.win.h, r: Math.max(2, Math.min(10, w * 0.08)) };
  }

  /**
   * ゲートの枠：細い柱2本（道の両端）と、上の梁（問題の看板。drawBeam）。枠の中の壁は不透明さ wallAlpha（初期 0＝なし）。
   * 壁を描くときは、扉の窓の部分・扉のあいだの窓の高さ・通り抜けた扉の部分をくり抜く（奥が見える）。
   * 2026-11-30 ユーザー「間を白い壁というより、全体薄いゲートみたいな？」→ 初期は細い枠だけ
   */
  private drawWall(box: ReturnType<typeof gateBox>, passedLane: Lane | null): void {
    const { ctx } = this;
    const wall = box.wall;
    if (!wall) return;
    const h = box.y - wall.top;
    const base = ctx.globalAlpha;
    const wa = this.L.view.wallAlpha !== undefined && Number.isFinite(this.L.view.wallAlpha) ? Math.min(1, Math.max(0, this.L.view.wallAlpha)) : 1;
    if (wa > 0.01) {
      const r = Math.min(12, wall.w * 0.02, h * 0.1);
      const holes = (dy: number) => {
        for (const lane of [0, 1] as const) {
          const x0 = box.doorX[lane];
          if (passedLane === lane) {
            roundRectPath(ctx, x0, box.doorFullTop + dy, box.doorW, box.y - box.doorFullTop + 2, Math.min(14, box.doorW * 0.12));
            continue;
          }
          const wr = this.windowRect(box, lane);
          if (wr) roundRectPath(ctx, wr.x, wr.y + dy, wr.w, wr.h, wr.r);
        }
        // 扉と扉のあいだの壁も、窓と同じ高さはガラス（奥のゲートの中央寄りの文字が切れにくいように）
        if (box.win.h > 4) {
          const gx = box.doorX[0] + box.doorW;
          const gw = box.doorX[1] - gx;
          if (gw > 1) ctx.rect(gx, box.win.top + dy, gw, box.win.h);
        }
      };
      ctx.globalAlpha = base * wa;
      // 影
      ctx.fillStyle = 'rgba(70,60,90,0.28)';
      ctx.beginPath();
      roundRectPath(ctx, wall.x + 3, wall.top + 3, wall.w, h, r);
      holes(3);
      ctx.fill('evenodd');
      // 壁
      ctx.fillStyle = '#fbf8f3';
      ctx.beginPath();
      roundRectPath(ctx, wall.x, wall.top, wall.w, h, r);
      holes(0);
      ctx.fill('evenodd');
      // 足もとの帯（巾木）
      const band = Math.max(1.5, h * 0.025);
      ctx.fillStyle = '#ddd3ea';
      ctx.fillRect(wall.x, box.y - band * 1.6, wall.w, band * 1.6);
      ctx.globalAlpha = base;
    }
    // 柱（道の両端。看板の梁を支える）
    const pw = wall.post;
    if (pw > 0.5) {
      for (const x of [wall.x, wall.x + wall.w - pw]) {
        ctx.fillStyle = 'rgba(70,50,90,0.25)';
        ctx.fillRect(x + Math.max(1, pw * 0.25), wall.top + 2, pw, h - 2);
        ctx.fillStyle = '#b07a4f';
        ctx.fillRect(x, wall.top, pw, h);
        ctx.fillStyle = 'rgba(255,255,255,0.25)';
        ctx.fillRect(x + pw * 0.15, wall.top, Math.max(0.5, pw * 0.2), h);
      }
    }
  }

  /**
   * 問題の看板：枠の上の梁に付けた横長の板（柱から柱まで。枠がなければ扉2枚の上に渡した横木）。
   * 2026-11-30 ユーザー指定「看板の位置は上のほうに」
   */
  private drawBeam(b: { x: number; w: number; top: number; h: number }, s: number): void {
    const { ctx } = this;
    const edge = Math.max(1.5, b.h * 0.12);
    // 看板の下の影
    ctx.fillStyle = 'rgba(70,50,90,0.22)';
    ctx.fillRect(b.x, b.top + b.h, b.w, Math.max(1.5, b.h * 0.12));
    // 看板（クリーム色の板）と上下の木の縁
    ctx.fillStyle = '#fff6e2';
    ctx.fillRect(b.x, b.top, b.w, b.h);
    ctx.fillStyle = '#b07a4f';
    ctx.fillRect(b.x, b.top, b.w, edge);
    ctx.fillRect(b.x, b.top + b.h - edge, b.w, edge);
    // 留め具（両端）
    ctx.fillStyle = '#8a5a3c';
    const r = Math.max(1.2, Math.min(b.h * 0.1, 5 * s + 1));
    for (const x of [b.x + b.h * 0.35, b.x + b.w - b.h * 0.35]) {
      ctx.beginPath();
      ctx.arc(x, b.top + b.h / 2, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** 縦長の扉1枚：色の扉、上の部分は窓（くり抜き＋うすいガラスと光）、ドアノブ */
  private drawTallDoor(box: ReturnType<typeof gateBox>, lane: Lane, x0: number): void {
    const { ctx } = this;
    const top = box.doorFullTop;
    const h = box.y - top;
    const rad = Math.min(14, box.doorW * 0.1, h * 0.2);
    const wr = this.windowRect(box, lane);
    const base = ctx.globalAlpha;
    const da = this.L.view.doorAlpha !== undefined && Number.isFinite(this.L.view.doorAlpha) ? Math.min(1, Math.max(0.3, this.L.view.doorAlpha)) : 1;
    ctx.globalAlpha = base * da;
    const shape = (dy: number) => {
      ctx.beginPath();
      roundRectPath(ctx, x0, top + dy, box.doorW, h - 2, rad);
      if (wr) roundRectPath(ctx, wr.x, wr.y + dy, wr.w, wr.h, wr.r);
    };
    ctx.fillStyle = DOOR_DARK[lane];
    shape(2);
    ctx.fill('evenodd');
    ctx.fillStyle = DOOR_COLORS[lane];
    shape(0);
    ctx.fill('evenodd');
    // 選択肢の面：うすい縁どり（扉らしく）。選択肢が下なら窓の下から地面まで、上なら選択肢の面のまわり
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = Math.max(1, box.frame * 0.25);
    const panelTop = box.choiceTop ? box.doorTop - box.frame * 0.1 : wr ? wr.y + wr.h + box.frame * 0.6 : top + box.frame;
    const panelH = box.choiceTop ? box.doorH + box.frame * 0.2 : box.y - box.frame * 0.8 - panelTop;
    if (panelH > 6) {
      roundRect(ctx, x0 + box.frame, panelTop, box.doorW - box.frame * 2, panelH, Math.max(2, rad * 0.5));
      ctx.stroke();
    }
    if (wr) {
      // ガラス：ごくうすい色と、斜めの光
      ctx.save();
      ctx.beginPath();
      roundRectPath(ctx, wr.x, wr.y, wr.w, wr.h, wr.r);
      ctx.clip();
      ctx.fillStyle = 'rgba(255,255,255,0.14)';
      ctx.fillRect(wr.x, wr.y, wr.w, wr.h);
      ctx.fillStyle = 'rgba(255,255,255,0.32)';
      ctx.beginPath();
      ctx.moveTo(wr.x + wr.w * 0.15, wr.y + wr.h);
      ctx.lineTo(wr.x + wr.w * 0.4, wr.y + wr.h);
      ctx.lineTo(wr.x + wr.w * 0.95, wr.y);
      ctx.lineTo(wr.x + wr.w * 0.7, wr.y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    // ドアノブ（内側寄り。選択肢が下なら選択肢の面の少し上、上なら選択肢の面の少し下）
    const knobX = lane === 0 ? x0 + box.doorW - box.frame * 1.5 : x0 + box.frame * 1.5;
    const knobY = box.choiceTop ? box.doorTop + box.doorH + box.frame * 0.9 : box.doorTop + box.frame * 0.2;
    ctx.fillStyle = '#ffd23c';
    ctx.beginPath();
    ctx.arc(knobX, knobY, Math.max(1.5, box.frame * 0.5), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = base;
  }

  private drawGate(sc: Scene, i: number, d: number, pass: 'body' | 'text'): void {
    const { ctx, L } = this;
    let g: GateContent;
    try {
      g = sc.gateAt(i);
    } catch {
      return; // 生成できなかったゲートはアプリ側で扱う
    }
    const alpha = this.gateAlpha(d);
    if (alpha <= 0) return;
    const mark = sc.marks.get(i);
    const box = gateBox(L, d);
    const { s, y, doorH, doorTop, doorW, doorX, fullH } = box;
    const tall = box.tallDoor;
    const rad = Math.min(14, doorW * 0.12, fullH * 0.2);
    ctx.globalAlpha = alpha;

    if (pass === 'body') {
      if (!tall) {
        // 低い扉（以前の形）：看板を支える柱
        const half = box.half;
        const post = box.post;
        ctx.fillStyle = '#8a5a3c';
        for (const px of [L.cx - half, L.cx + half]) {
          roundRect(ctx, px - post / 2, box.plateTop + box.plateH * 0.5, post, y - (box.plateTop + box.plateH * 0.5), post * 0.4);
          ctx.fill();
        }
      }
      if (box.wall) this.drawWall(box, mark?.lane ?? null);
      for (const lane of [0, 1] as const) {
        if (mark && mark.lane === lane) continue; // 通った扉は弾け飛んだ
        const x0 = doorX[lane];
        ctx.globalAlpha = alpha * (mark !== undefined ? 0.75 : 1);
        if (tall) this.drawTallDoor(box, lane, x0);
        else {
          ctx.fillStyle = DOOR_DARK[lane];
          roundRect(ctx, x0, doorTop + 2, doorW, doorH, Math.min(14, doorH * 0.2));
          ctx.fill();
          ctx.fillStyle = DOOR_COLORS[lane];
          roundRect(ctx, x0, doorTop, doorW, doorH - 2, Math.min(14, doorH * 0.2));
          ctx.fill();
        }
      }
      ctx.globalAlpha = alpha;
      if (box.beam) this.drawBeam(box.beam, s);
      ctx.globalAlpha = 1;
      return;
    }

    // ---- 文字（このゲートの壁・扉の上に。奥のゲートの文字は、あとで描く手前のゲートに隠れる） ----
    const cF = box.choiceFont;
    const qF = box.qFont;
    const lF = box.labelFont;
    const { plateH, plateTop, pad } = box;
    for (const lane of [0, 1] as const) {
      if (mark && mark.lane === lane) continue;
      const x0 = doorX[lane];
      ctx.globalAlpha = alpha * (mark !== undefined ? 0.75 : 1);
      // 低い扉は白い板に濃い文字。縦長の扉は扉の面に白い大きな文字（縁取りつき）を直接書く
      const inset = Math.max(3, Math.min(doorW * 0.06, doorH * 0.12));
      if (!tall) {
        // 文字の板
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        roundRect(ctx, x0 + inset, doorTop + inset, doorW - inset * 2, doorH - inset * 2 - 2, Math.min(10, doorH * 0.15));
        ctx.fill();
      }
      const text = g.choices[lane];
      ctx.fillStyle = '#2b2140';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const avail = doorW - inset * 2.6;
      // 長い選択肢：まず横に 80% まで詰め、それでも入らなければ文字を小さくする（最低文字サイズまで）
      let f = cF;
      ctx.font = `800 ${f}px ${FONT}`;
      let tw = ctx.measureText(text).width;
      if (tw * 0.8 > avail && f > L.view.minFontPx) {
        f = Math.max(L.view.minFontPx, (f * avail) / (tw * 0.8));
        ctx.font = `800 ${f}px ${FONT}`;
        tw = ctx.measureText(text).width;
      }
      // 収まらなければ横に詰める（ただし 65% まで。それ以上は扉からはみ出してもよい）
      const maxW = tw > avail ? Math.max(avail, tw * 0.65) : undefined;
      const tx = x0 + doorW / 2;
      const ty = doorTop + doorH / 2;
      if (tall) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(2.5, f * 0.2);
        ctx.strokeStyle = DOOR_INK[lane];
        if (maxW !== undefined) ctx.strokeText(text, tx, ty, maxW);
        else ctx.strokeText(text, tx, ty);
        ctx.fillStyle = '#ffffff';
      }
      if (maxW !== undefined) ctx.fillText(text, tx, ty, maxW);
      else ctx.fillText(text, tx, ty);
      // 正解をまちがえて通ったとき、正解の扉を光らせる
      if (mark && !mark.correct && lane === g.answerLane) {
        ctx.strokeStyle = '#3ddc84';
        ctx.lineWidth = Math.max(3, 6 * s);
        if (tall) roundRect(ctx, x0, box.doorFullTop, doorW, y - box.doorFullTop - 2, rad);
        else roundRect(ctx, x0, doorTop, doorW, doorH - 2, Math.min(14, doorH * 0.2));
        ctx.stroke();
      }
    }
    ctx.globalAlpha = alpha;

    // 看板（ラベル＋問題を1行に。縦に詰めて、後ろのゲートを隠しにくくする）
    ctx.font = `900 ${qF}px ${FONT}`;
    const qW = ctx.measureText(g.question).width;
    ctx.font = `800 ${lF}px ${FONT}`;
    const lW = ctx.measureText(g.label).width;
    const pillW = lW + lF * 0.8;
    // 正解率（出題時の表示 ON のとき）：問題の右に小さく。看板の高さは変えない
    const accText = d >= 0 && !mark ? (sc.accuracyAt?.(i) ?? null) : null;
    const aF = lF;
    ctx.font = `800 ${aF}px ${FONT}`;
    const accW = accText ? ctx.measureText(accText).width + aF * 0.7 : 0;
    const accGap = accText ? pad * 1.2 : 0;
    if (!box.beam) {
      // 低い扉：以前の札（柱で支える）
      const plateW = Math.max(box.half * 0.9, pillW + qW + accGap + accW + pad * 4);
      const px0 = L.cx - plateW / 2;
      const prad = Math.min(14, plateH * 0.3);
      ctx.fillStyle = 'rgba(60,40,80,0.35)';
      roundRect(ctx, px0 + 2, plateTop + 3, plateW, plateH, prad);
      ctx.fill();
      ctx.fillStyle = '#fffaf0';
      roundRect(ctx, px0, plateTop, plateW, plateH, prad);
      ctx.fill();
      ctx.strokeStyle = '#8a5a3c';
      ctx.lineWidth = Math.max(1.5, 3 * s);
      ctx.stroke();
    }
    // 縦長の扉：看板の板は壁といっしょに描いてある（壁の上部）。ここでは文字を書く
    const midY = plateTop + plateH / 2;
    const contentW = pillW + pad * 1.2 + qW + accGap + accW;
    const startX = L.cx - contentW / 2;
    ctx.fillStyle = '#ff6b9a';
    roundRect(ctx, startX, midY - lF * 0.72, pillW, lF * 1.44, lF * 0.5);
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${lF}px ${FONT}`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(g.label, startX + pillW / 2, midY + lF * 0.04);
    ctx.font = `900 ${qF}px ${FONT}`;
    ctx.fillStyle = '#2b2140';
    ctx.textAlign = 'left';
    ctx.fillText(g.question, startX + pillW + pad * 1.2, midY + qF * 0.04);
    if (accText) {
      const ax = startX + pillW + pad * 1.2 + qW + accGap;
      ctx.fillStyle = '#efe8fb';
      roundRect(ctx, ax, midY - aF * 0.68, accW, aF * 1.36, aF * 0.45);
      ctx.fill();
      ctx.font = `800 ${aF}px ${FONT}`;
      ctx.fillStyle = '#6a5a8c';
      ctx.textAlign = 'center';
      ctx.fillText(accText, ax + accW / 2, midY + aF * 0.04);
    }
    ctx.textAlign = 'center';
    ctx.globalAlpha = 1;
  }
}

function shade(c: RGB, k: number): RGB {
  return [c[0] + k, c[1] + k, c[2] + k];
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  roundRectPath(ctx, x, y, w, h, r);
}

/** 今のパスに角丸の四角を足す（beginPath しない。くり抜きに使う） */
export function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 地平線の雪をかぶった山（しぜん）。空の色に少し溶かして遠く見せる */
function drawMountains(ctx: CanvasRenderingContext2D, hy: number, W: number, pal: Palette): void {
  const body = mixRgb(shade(pal.ground, -30), pal.skyBottom, 0.45);
  const peaks: [number, number, number][] = [
    [0.08, 46, 70],
    [0.3, 64, 90],
    [0.55, 40, 64],
    [0.78, 58, 84],
    [1.0, 44, 70],
  ];
  for (const [fx, ht, hw] of peaks) {
    const x = fx * W;
    const h = Math.min(ht, hy * 0.6);
    ctx.fillStyle = css(body);
    ctx.beginPath();
    ctx.moveTo(x - hw, hy + 1);
    ctx.lineTo(x, hy - h);
    ctx.lineTo(x + hw, hy + 1);
    ctx.closePath();
    ctx.fill();
    // 雪
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    ctx.moveTo(x, hy - h);
    ctx.lineTo(x - hw * 0.28, hy - h * 0.72);
    ctx.lineTo(x - hw * 0.1, hy - h * 0.76);
    ctx.lineTo(x + hw * 0.06, hy - h * 0.68);
    ctx.lineTo(x + hw * 0.28, hy - h * 0.72);
    ctx.closePath();
    ctx.fill();
  }
}

/** 地平線の街並み（みのまわり）。高さの違う四角い建物と、小さな窓 */
function drawTown(ctx: CanvasRenderingContext2D, hy: number, W: number, pal: Palette): void {
  const body = mixRgb(pal.skyBottom, [150, 160, 190], 0.45);
  let x = -20;
  let k = 0;
  while (x < W + 20) {
    const w = 18 + 22 * hash01(k, 41);
    const h = Math.min(hy * 0.55, 14 + 30 * hash01(k, 43));
    ctx.fillStyle = css(shade(body, -12 * hash01(k, 47)));
    ctx.fillRect(x, hy - h, w - 2, h + 1);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    for (let wy = hy - h + 4; wy < hy - 4; wy += 7) for (let wx = x + 3; wx < x + w - 6; wx += 6) if (hash01(Math.round(wx), Math.round(wy)) < 0.5) ctx.fillRect(wx, wy, 2.5, 3);
    x += w;
    k += 1;
  }
}

/**
 * 空の景色（Phase 4。見た目は仮）。鳥の群れ・泡・ちょうちょ・太陽。地平線より上だけに描き、扉・文字の読みやすさを邪魔しないよう
 * 薄く小さくする。tMs は実時間（演出軽減では 0 で止める）
 */
function drawSky(ctx: CanvasRenderingContext2D, hy: number, W: number, pal: Palette, tMs: number): void {
  const base = ctx.globalAlpha;
  const w = pal.sky;
  if (w.sun > 0.01) {
    ctx.globalAlpha = base * Math.min(1, w.sun);
    const sx = W * 0.82;
    const sy = hy * 0.32;
    const r = Math.max(14, Math.min(W, hy) * 0.11);
    const glow = ctx.createRadialGradient(sx, sy, r * 0.6, sx, sy, r * 2.6);
    glow.addColorStop(0, 'rgba(255,236,160,0.55)');
    glow.addColorStop(1, 'rgba(255,236,160,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(sx - r * 2.6, sy - r * 2.6, r * 5.2, r * 5.2);
    ctx.fillStyle = 'rgba(255,214,90,0.95)';
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  if (w.birds > 0.01) {
    ctx.globalAlpha = base * Math.min(1, w.birds) * 0.8;
    ctx.strokeStyle = css(shade(pal.skyTop, -80));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let k = 0; k < 5; k++) {
      const bx = ((hash01(k, 61) * W + tMs * (0.018 + 0.006 * hash01(k, 62))) % (W + 80)) - 40;
      const by = hy * (0.18 + 0.4 * hash01(k, 63)) + Math.sin(tMs / 900 + k) * 3;
      const s = 5 + 4 * hash01(k, 64);
      const flap = Math.sin(tMs / 160 + k * 2) * 0.35 + 0.5;
      ctx.lineWidth = Math.max(1.2, s * 0.25);
      ctx.beginPath();
      ctx.moveTo(bx - s, by - s * flap);
      ctx.quadraticCurveTo(bx - s * 0.4, by - s * 0.1, bx, by);
      ctx.quadraticCurveTo(bx + s * 0.4, by - s * 0.1, bx + s, by - s * flap);
      ctx.stroke();
    }
  }
  if (w.bubbles > 0.01) {
    ctx.globalAlpha = base * Math.min(1, w.bubbles) * 0.7;
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    for (let k = 0; k < 9; k++) {
      const span = hy + 30;
      const bx = hash01(k, 71) * W + Math.sin(tMs / 700 + k) * 6;
      const by = hy - ((hash01(k, 72) * span + tMs * (0.02 + 0.015 * hash01(k, 73))) % span) + 10;
      const r = 2.5 + 4.5 * hash01(k, 74);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  if (w.butterflies > 0.01) {
    ctx.globalAlpha = base * Math.min(1, w.butterflies) * 0.85;
    const colors = ['#ff8fc0', '#ffd23c', '#9fd8ff'];
    for (let k = 0; k < 4; k++) {
      const bx = ((hash01(k, 81) * W + tMs * 0.012 * (hash01(k, 82) < 0.5 ? 1 : -1)) % (W + 60) + W + 60) % (W + 60) - 30;
      const by = hy * (0.45 + 0.4 * hash01(k, 83)) + Math.sin(tMs / 400 + k * 3) * 6;
      const s = 4 + 2.5 * hash01(k, 84);
      const open = 0.45 + 0.55 * Math.abs(Math.sin(tMs / 120 + k));
      ctx.fillStyle = colors[k % colors.length]!;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.ellipse(bx + side * s * 0.55 * open, by - s * 0.2, s * 0.6 * open, s * 0.75, side * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.globalAlpha = base;
}

/** 地平線の海（さかな・うみ）。青い帯と、ゆっくり光るきらめき */
function drawSea(ctx: CanvasRenderingContext2D, hy: number, W: number, pal: Palette, tMs: number, sparkle: boolean): void {
  const h = Math.max(8, hy * 0.12);
  const g = ctx.createLinearGradient(0, hy - h, 0, hy + 1);
  g.addColorStop(0, css(mixRgb(pal.road, [40, 110, 200], 0.55)));
  g.addColorStop(1, css(mixRgb(pal.road, [90, 170, 230], 0.4)));
  ctx.fillStyle = g;
  ctx.fillRect(-40, hy - h, W + 80, h + 1);
  if (!sparkle) return;
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  for (let k = 0; k < 10; k++) {
    const a = 0.5 + 0.5 * Math.sin(tMs / 500 + k * 1.7);
    if (a < 0.3) continue;
    const x = hash01(k, 91) * W;
    const y = hy - h * (0.15 + 0.7 * hash01(k, 92));
    ctx.globalAlpha *= a;
    ctx.fillRect(x - 4, y, 8, 1.5);
    ctx.globalAlpha /= a;
  }
}

/** 地平線の岩山（は虫類）。上が平らな赤茶色の台地 */
function drawMesas(ctx: CanvasRenderingContext2D, hy: number, W: number, pal: Palette): void {
  const body = mixRgb([196, 130, 90], pal.skyBottom, 0.35);
  const mesas: [number, number, number][] = [
    [0.12, 34, 60],
    [0.42, 24, 44],
    [0.7, 40, 70],
    [0.95, 28, 50],
  ];
  for (const [fx, ht, hw] of mesas) {
    const x = fx * W;
    const h = Math.min(ht, hy * 0.5);
    ctx.fillStyle = css(body);
    ctx.beginPath();
    ctx.moveTo(x - hw, hy + 1);
    ctx.lineTo(x - hw * 0.62, hy - h);
    ctx.lineTo(x + hw * 0.62, hy - h);
    ctx.lineTo(x + hw, hy + 1);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = css(shade(body, -22));
    ctx.fillRect(x - hw * 0.62, hy - h, hw * 1.24, Math.max(2, h * 0.12));
  }
}

function mixRgb(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function drawDeco(ctx: CanvasRenderingContext2D, kind: DecoKind, x: number, y: number, size: number, pal: Palette, h: number, realMs: number): void {
  switch (kind) {
    case 'house': {
      // 小さな家（壁・赤い屋根・窓）。みのまわり
      const w = size * 0.95;
      const wh = size * 0.62;
      ctx.fillStyle = '#fbf6ec';
      ctx.fillRect(x - w / 2, y - wh, w, wh);
      ctx.fillStyle = css(shade(pal.deco, h * 30 - 15));
      ctx.beginPath();
      ctx.moveTo(x - w * 0.62, y - wh);
      ctx.lineTo(x, y - wh - size * 0.48);
      ctx.lineTo(x + w * 0.62, y - wh);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = css(pal.decoAlt);
      ctx.fillRect(x - w * 0.3, y - wh * 0.72, w * 0.22, wh * 0.28);
      ctx.fillRect(x + w * 0.08, y - wh * 0.72, w * 0.22, wh * 0.28);
      ctx.fillStyle = '#b07a4f';
      ctx.fillRect(x - w * 0.08, y - wh * 0.38, w * 0.16, wh * 0.38);
      break;
    }
    case 'pine': {
      // 針葉樹（三段の三角）。しぜん
      ctx.fillStyle = '#8a5a3c';
      ctx.fillRect(x - size * 0.07, y - size * 0.35, size * 0.14, size * 0.35);
      const c = css(shade(pal.deco, h * 24 - 12));
      ctx.fillStyle = c;
      for (let i = 0; i < 3; i++) {
        const top = y - size * (0.55 + i * 0.38);
        const half = size * (0.48 - i * 0.1);
        ctx.beginPath();
        ctx.moveTo(x - half, top + size * 0.42);
        ctx.lineTo(x, top - size * 0.12);
        ctx.lineTo(x + half, top + size * 0.42);
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'tree':
    case 'fruit': {
      ctx.fillStyle = '#8a5a3c';
      ctx.fillRect(x - size * 0.09, y - size * 0.9, size * 0.18, size * 0.9);
      ctx.fillStyle = css(shade(pal.deco, h * 20 - 10));
      ctx.beginPath();
      ctx.arc(x, y - size * 1.15, size * 0.55, 0, Math.PI * 2);
      ctx.arc(x - size * 0.35, y - size * 0.9, size * 0.38, 0, Math.PI * 2);
      ctx.arc(x + size * 0.35, y - size * 0.92, size * 0.4, 0, Math.PI * 2);
      ctx.fill();
      if (kind === 'fruit') {
        ctx.fillStyle = css(pal.decoAlt);
        for (let k = 0; k < 4; k++) {
          ctx.beginPath();
          ctx.arc(x + (k - 1.5) * size * 0.25, y - size * (0.95 + 0.25 * ((k * 7) % 3)), size * 0.09, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      break;
    }
    case 'weed': {
      ctx.strokeStyle = css(pal.deco);
      ctx.lineWidth = Math.max(2, size * 0.12);
      ctx.lineCap = 'round';
      for (let k = -1; k <= 1; k++) {
        ctx.beginPath();
        ctx.moveTo(x + k * size * 0.25, y);
        const sway = Math.sin(realMs / 500 + h * 6 + k) * size * 0.15;
        ctx.quadraticCurveTo(x + k * size * 0.25 + sway, y - size * 0.6, x + k * size * 0.2 - sway, y - size * (1.0 + 0.3 * Math.abs(k)));
        ctx.stroke();
      }
      ctx.fillStyle = css(pal.decoAlt);
      ctx.beginPath();
      ctx.ellipse(x + size * 0.45, y - size * 0.12, size * 0.22, size * 0.14, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'flower': {
      ctx.strokeStyle = '#5aa04a';
      ctx.lineWidth = Math.max(1.5, size * 0.07);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y - size * 0.75);
      ctx.stroke();
      ctx.fillStyle = h < 0.5 ? css(pal.deco) : css(pal.decoAlt);
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(x + Math.cos(a) * size * 0.2, y - size * 0.8 + Math.sin(a) * size * 0.2, size * 0.16, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#ffe26a';
      ctx.beginPath();
      ctx.arc(x, y - size * 0.8, size * 0.12, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'rock': {
      ctx.fillStyle = css(pal.deco);
      ctx.beginPath();
      ctx.ellipse(x, y - size * 0.25, size * 0.55, size * 0.35, 0, Math.PI, 0);
      ctx.lineTo(x + size * 0.55, y);
      ctx.lineTo(x - size * 0.55, y);
      ctx.fill();
      ctx.fillStyle = css(pal.decoAlt);
      ctx.beginPath();
      ctx.ellipse(x - size * 0.15, y - size * 0.45, size * 0.12, size * 0.06, -0.3, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
  }
}
