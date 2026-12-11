/**
 * 描画の性能を測る（Phase 4。性能の目標：60fps、古い端末で 30fps 以上。ユーザー決定 2026-12-10）。
 * - FrameStats：フレーム時間を1ms刻みの度数で数え、平均・遅い5%（95パーセンタイル）・33ms を超えた割合を出す（DOM に依存しない）
 * - AutoQuality：windowMs ごとの平均フレーム時間が downMs を超え、かつ1フレームの処理（tick＋描画）の平均が workMs 以上なら、画質を1段下げる。
 *   処理が軽いのにフレームの間隔だけ長いとき（省電力モードで 30fps に抑えられている・ブラウザが描画を間引いている）は、画質を下げても速くならないので下げない。
 *   上げ直さない（行ったり来たりを避ける）
 * 画質は見た目だけ（画素の倍率・雲・飾りの数）。判定は時刻で決まるので変わらない
 */

import type { QualityLevel } from '../render/quality.ts';

export { fixedQuality, qualitySpec, type QualityLevel, type QualitySpec } from '../render/quality.ts';

/** これより長いフレームは数えない（タブの切り替え・一時停止・処理落ちの1回きりの止まり） */
export const FRAME_IGNORE_MS = 250;
const BUCKETS = 101; // 0..99ms ＋ 100ms 以上

export interface FrameSummary {
  frames: number;
  fps: number;
  avgMs: number;
  /** 中央（50パーセンタイル）のフレーム時間（1ms 刻みの区間の真ん中。試遊の記録の frameMsMedian） */
  p50Ms: number;
  /** 遅い5%（95パーセンタイル）のフレーム時間 */
  p95Ms: number;
  /** 33ms（30fps）を超えたフレームの割合 */
  slowRate: number;
}

export class FrameStats {
  private hist = new Uint32Array(BUCKETS);
  private n = 0;
  private sum = 0;
  private slow = 0;

  push(dtMs: number): void {
    if (!(dtMs > 0) || dtMs > FRAME_IGNORE_MS) return;
    this.hist[Math.min(BUCKETS - 1, Math.floor(dtMs))]! += 1;
    this.n += 1;
    this.sum += dtMs;
    if (dtMs > 33.4) this.slow += 1;
  }

  reset(): void {
    this.hist.fill(0);
    this.n = 0;
    this.sum = 0;
    this.slow = 0;
  }

  summary(): FrameSummary {
    if (this.n === 0) return { frames: 0, fps: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, slowRate: 0 };
    const avg = this.sum / this.n;
    const half = Math.ceil(this.n * 0.5);
    let p50 = BUCKETS - 0.5;
    for (let i = 0, a = 0; i < BUCKETS; i++) {
      a += this.hist[i]!;
      if (a >= half) {
        p50 = i + 0.5;
        break;
      }
    }
    const want = Math.ceil(this.n * 0.95);
    let acc = 0;
    let p95 = BUCKETS - 1;
    for (let i = 0; i < BUCKETS; i++) {
      acc += this.hist[i]!;
      if (acc >= want) {
        p95 = i + 1;
        break;
      }
    }
    return { frames: this.n, fps: 1000 / avg, avgMs: avg, p50Ms: p50, p95Ms: p95, slowRate: this.slow / this.n };
  }
}

/** 画質の選び方の値（settings.perf から） */
export interface AutoQualityParams {
  windowMs: number;
  downMs: number;
  workMs: number;
}

export class AutoQuality {
  level: QualityLevel = 2;
  private winMs = 0;
  private winSum = 0;
  private winN = 0;
  private winWork = 0;

  /** 測っているフレーム（プレイ中・画面が見えているとき）を1つ足す。workMs はそのフレームの処理の時間。段を下げたら true */
  push(dtMs: number, workMs: number, p: AutoQualityParams): boolean {
    if (!(dtMs > 0) || dtMs > FRAME_IGNORE_MS) return false;
    this.winMs += dtMs;
    this.winSum += dtMs;
    this.winWork += Math.max(0, workMs);
    this.winN += 1;
    if (this.winMs < p.windowMs) return false;
    const avg = this.winSum / this.winN;
    const work = this.winWork / this.winN;
    this.restartWindow();
    if (avg > p.downMs && work >= p.workMs && this.level > 0) {
      this.level = (this.level - 1) as QualityLevel;
      return true;
    }
    return false;
  }

  /** 途中の窓を捨てる（プレイの切れ目・画面が隠れたあと） */
  restartWindow(): void {
    this.winMs = 0;
    this.winSum = 0;
    this.winN = 0;
    this.winWork = 0;
  }
}

