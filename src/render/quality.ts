/**
 * 描画の画質の段（Phase 4。重いときに自動で下げる：src/app/perf.ts の AutoQuality）。見た目だけで、判定には影響しない
 */

/** 画質の段：2＝高・1＝中・0＝低 */
export type QualityLevel = 0 | 1 | 2;

/** 画質の段ごとの中身（描画が読む） */
export interface QualitySpec {
  /** 画素の倍率（devicePixelRatio）の上限 */
  dprCap: number;
  /** 雲を描くか */
  clouds: boolean;
  /** 道ばたの飾りの数の割合（0..1）と、どこまで奥に描くか（ゲート単位） */
  decoDensity: number;
  decoFar: number;
  /** 景色の描き込み（ジャンルごとの空・遠景の小物） */
  scenery: boolean;
}

export function qualitySpec(level: QualityLevel): QualitySpec {
  if (level >= 2) return { dprCap: 2, clouds: true, decoDensity: 1, decoFar: 9, scenery: true };
  if (level === 1) return { dprCap: 1.5, clouds: true, decoDensity: 0.6, decoFar: 7, scenery: true };
  return { dprCap: 1, clouds: false, decoDensity: 0.4, decoFar: 5, scenery: false };
}

export function fixedQuality(q: 'high' | 'mid' | 'low'): QualityLevel {
  return q === 'high' ? 2 : q === 'mid' ? 1 : 0;
}
