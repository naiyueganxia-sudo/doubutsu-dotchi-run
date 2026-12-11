/**
 * シードつき乱数（mulberry32）。第一弾「はにわと土偶」と同じ方式。
 * 乱数の仕様を変えると同じシードでも別コースになるので、変えたら RULE_VERSION を上げる。
 */
export class Rng {
  private s: number;

  constructor(seed: number) {
    this.s = seed >>> 0;
  }

  /** [0, 1) */
  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** 0 以上 n 未満の整数 */
  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  /** 重みつき抽選。重みがすべて0なら -1 */
  weighted(weights: readonly number[]): number {
    let total = 0;
    for (const w of weights) total += w > 0 ? w : 0;
    if (total <= 0) return -1;
    let r = this.next() * total;
    for (let i = 0; i < weights.length; i++) {
      const w = weights[i] > 0 ? weights[i] : 0;
      if (r < w) return i;
      r -= w;
    }
    // 浮動小数の誤差で末尾を超えた場合は、重みが正の最後の要素
    for (let i = weights.length - 1; i >= 0; i--) if (weights[i] > 0) return i;
    return -1;
  }
}

/** 文字列の32bitハッシュ（FNV-1a） */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** 2つの整数を混ぜて1つの種にする（murmur3 の仕上げ処理） */
export function mix(a: number, b: number): number {
  let h = (a ^ Math.imul(b >>> 0, 0x9e3779b9)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * 用途ごとに独立した乱数列を作る（指示書 5.2「背景やキャラ抽選は問題用乱数と分離」）。
 * 用途名が違えば、片方の消費回数がもう片方の列に影響しない。
 */
export function streamSeed(seed: number, stream: string): number {
  return mix(seed >>> 0, hashString(stream));
}

export function stream(seed: number, name: string): Rng {
  return new Rng(streamSeed(seed, name));
}

export function randomSeed(): number {
  return (Math.random() * 4294967296) >>> 0;
}
