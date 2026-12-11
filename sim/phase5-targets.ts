/**
 * Phase 5 の目安（すべて仮値。ユーザー決定 2026-12-10「基準値より悪くなったら警告。合否は最低ラインだけ」）。
 *
 * - MIN_LINES：最低ライン。満たさなければ「不合格」と出す（sim の仮定のもとでの話。楽しさの証明ではない）
 * - GUIDES：目安。外れても不合格にはせず、○／△ で示すだけ
 * - 基準値（sim/phase5-baseline.json）より悪くなったら警告する。どちらが「悪い」かと許す幅は METRICS に書く
 *
 * 値を変えたら docs（core-game-sim.md の Phase 5 節）も直す。
 *
 * 速度上限（最短の通過間隔）に届くかは目安にも基準値にも入れない（ユーザー決定 2026-12-10。表には参考として出すだけ）。
 */

/** 比べる指標（キー → 意味・良い向き・許す幅） */
export interface MetricDef {
  label: string;
  /** higher = 大きいほど良い／lower = 小さいほど良い／none = 良し悪しはない（変わったら知らせるだけ） */
  better: 'higher' | 'lower' | 'none';
  /** 許す幅：abs は差の絶対値、rel は基準値に対する割合 */
  tol: { abs?: number; rel?: number };
  /** 表示の形 */
  fmt: 'sec' | 'pct' | 'num';
}

/** 最低ライン（合否）。key は phase5 レポートの指標のキー */
export const MIN_LINES: readonly { key: string; label: string; op: '>=' | '<='; value: number }[] = [
  { key: 'casual.timeP10', label: 'ゆっくり：いきなり終わらない（プレイ時間の p10 が30秒以上）', op: '>=', value: 30_000 },
  { key: 'average.rewardsP50', label: 'ふつう：報酬が1回は来る（報酬回数の中央が1以上）', op: '>=', value: 1 },
];

/** 目安（○／△ を出すだけ） */
export const GUIDES: readonly { key: string; label: string; min?: number; max?: number }[] = [
  { key: 'average.timeP50', label: 'ふつうのプレイ時間（中央）1分30秒〜3分', min: 90_000, max: 180_000 },
  { key: 'casual.earlyEnd', label: 'ゆっくりの早期終了（速度上昇2回未満）30%以下', max: 0.3 },
  { key: 'average.earlyEnd', label: 'ふつうの早期終了 15%以下', max: 0.15 },
  { key: 'skilled.rewardsP50', label: '上級の報酬回数（中央）2回以上', min: 2 },
  { key: 'average.stopShare', label: 'ふつう：停止がプレイ時間の30%以下', max: 0.3 },
  { key: 'average-late.lateShare', label: '移動遅延のミスが全ミスの10%以下（押し遅れのモデル。本番は人の試遊で見る）', max: 0.1 },
  { key: 'courseSpread', label: 'コース間の得点の差（ふつう、中央の最大のずれ）±10%以内', max: 0.1 },
  { key: 'v8.timeP50', label: '8人対戦の時間（中央）1分30秒〜3分', min: 90_000, max: 180_000 },
  { key: 'v8.aloneP90', label: '8人対戦：最後の1人が走る時間の p90 が10秒以下', max: 10_000 },
  { key: 'v8.strongWin', label: '8人対戦：つよい CPU の勝率 70%以下', max: 0.7 },
];

/** 基準値と比べる指標。モデルごとの指標は「モデルID.指標」 */
export const MODEL_METRICS: Record<string, MetricDef> = {
  timeP10: { label: 'プレイ時間 p10', better: 'none', tol: { rel: 0.1 }, fmt: 'sec' },
  timeP50: { label: 'プレイ時間 中央', better: 'none', tol: { rel: 0.1 }, fmt: 'sec' },
  earlyEnd: { label: '早期終了', better: 'lower', tol: { abs: 0.03 }, fmt: 'pct' },
  rewardsP50: { label: '報酬回数 中央', better: 'higher', tol: { abs: 0.5 }, fmt: 'num' },
  anyReward: { label: '報酬1回以上', better: 'higher', tol: { abs: 0.03 }, fmt: 'pct' },
  stopShare: { label: '停止の割合', better: 'lower', tol: { abs: 0.03 }, fmt: 'pct' },
  lateShare: { label: '移動遅延ミスの割合', better: 'lower', tol: { abs: 0.02 }, fmt: 'pct' },
  scoreP50: { label: '得点 中央', better: 'none', tol: { rel: 0.1 }, fmt: 'num' },
};

export const OTHER_METRICS: Record<string, MetricDef> = {
  courseSpread: { label: 'コース間の得点の差', better: 'lower', tol: { abs: 0.03 }, fmt: 'pct' },
  'v8.timeP50': { label: '8人対戦の時間 中央', better: 'none', tol: { rel: 0.1 }, fmt: 'sec' },
  'v8.aloneP90': { label: '8人対戦：最後の1人の時間 p90', better: 'lower', tol: { abs: 2000 }, fmt: 'sec' },
  'v8.strongWin': { label: '8人対戦：つよい CPU の勝率', better: 'lower', tol: { abs: 0.05 }, fmt: 'pct' },
  'v4.timeP50': { label: '4人対戦の時間 中央', better: 'none', tol: { rel: 0.1 }, fmt: 'sec' },
};
