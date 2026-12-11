/**
 * 自分の正解率の集計（端末内、localStorage）。DOM 非依存。
 * Q-13（確定。ユーザー決定 2026-12-11、R-49「全部推奨」）：自分の記録だけ（この端末の通常プレイ。開発者設定・対戦は数えない）、
 * 問題と選択肢の組み合わせ（pairKey：ルール＋2つの概念。左右・どちらが正解かによらない）ごとに出す。表示の既定は OFF（出題時・通過後・結果画面）。
 * 5回未満は「集計中」。全体（ほかの人）の集計は作らない（サーバーへも送らない）。
 * 表示は収集と独立（表示 OFF でも集計はする）。
 */

/** pairKey → [出題数, 正解数] */
export interface AccuracyStats {
  version: 1;
  pairs: Record<string, [number, number]>;
}

/** 「集計中」とする標本数（Q-13 確定 2026-12-11：5回未満は集計中）。開発者設定で遊ぶときだけ AppTuning.accuracyMinSamples で変えられる */
export const ACCURACY_MIN_SAMPLES = 5;

const STATS_KEY = 'kanji-run/stats/v1';

export function emptyStats(): AccuracyStats {
  return { version: 1, pairs: {} };
}

export function normalizeStats(v: unknown): AccuracyStats {
  const out = emptyStats();
  const pairs = v && typeof v === 'object' ? (v as Record<string, unknown>).pairs : null;
  if (!pairs || typeof pairs !== 'object') return out;
  for (const [k, e] of Object.entries(pairs as Record<string, unknown>)) {
    if (!Array.isArray(e) || e.length !== 2) continue;
    const n = Math.floor(Number(e[0]));
    const c = Math.floor(Number(e[1]));
    if (!Number.isFinite(n) || !Number.isFinite(c) || n <= 0 || c < 0 || c > n) continue;
    out.pairs[k] = [n, c];
  }
  return out;
}

/** 1ゲート分を足す */
export function addAnswer(st: AccuracyStats, pairKey: string, correct: boolean): void {
  const e = st.pairs[pairKey] ?? [0, 0];
  st.pairs[pairKey] = [e[0] + 1, e[1] + (correct ? 1 : 0)];
}

export type AccuracyView = { kind: 'pending'; n: number } | { kind: 'pct'; n: number; pct: number };

/** 組み合わせの正解率。標本が minSamples 未満なら「集計中」 */
export function accuracyFor(st: AccuracyStats, pairKey: string, minSamples = ACCURACY_MIN_SAMPLES): AccuracyView {
  const e = st.pairs[pairKey];
  const n = e ? e[0] : 0;
  if (!e || n < Math.max(1, minSamples)) return { kind: 'pending', n };
  return { kind: 'pct', n, pct: Math.round((e[1] / n) * 100) };
}

/** 画面に出す短い文（「正解率 72%」「集計中」） */
export function accuracyText(v: AccuracyView): string {
  return v.kind === 'pct' ? `正解率 ${v.pct}%` : '集計中';
}

export function loadStats(): AccuracyStats {
  try {
    const raw = globalThis.localStorage?.getItem(STATS_KEY);
    return normalizeStats(raw ? JSON.parse(raw) : null);
  } catch {
    return emptyStats();
  }
}

export function saveStats(st: AccuracyStats): void {
  try {
    globalThis.localStorage?.setItem(STATS_KEY, JSON.stringify(st));
  } catch {
    /* 保存できない環境では何もしない */
  }
}

export function clearStats(): void {
  try {
    globalThis.localStorage?.removeItem(STATS_KEY);
  } catch {
    /* 何もしない */
  }
}
