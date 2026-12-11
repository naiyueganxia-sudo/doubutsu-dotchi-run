import type { GameConfig, Lane } from './config.ts';
import type { Game } from './game.ts';

/**
 * 試遊の記録と集計（Phase 5、ユーザー決定 2026-12-10）。
 *
 * - 記録（PlaytestRecord）は端末に保存し、開発者画面から手で書き出す。サーバーへは送らない。個人情報は入れない
 *   （名前・時刻・場所・自由記入なし。日付と端末内の通し番号だけ）
 * - 集計は記録を再生した Game から計算する（analyzeGame）。sim のプレイヤーモデルでも同じ集計を使う
 * - ミスの種類・移動遅延は入力と時刻からの推定で、知識不足とは断定しない（指示書8章）
 */

// ---- 記録の形（画面担当が書き出す） ----

export const PLAYTEST_FORMAT = 'kanji-run-playtest';
export const PLAYTEST_VERSION = 1;

/** 試遊1回の記録 */
export interface PlaytestRecord {
  /** その端末で何回目の記録か（1始まり） */
  n: number;
  /** 遊んだ日（YYYY-MM-DD、端末の時計）。時刻は入れない */
  date: string;
  /** 版（RULE_VERSION、DATA_VERSION、COURSE_CONFIG_VERSION） */
  ver: { rule: number; data: number; course: number };
  /** normal = 一般向けの設定（公式設定）／dev = 開発者設定 */
  category: 'normal' | 'dev';
  /** dev のとき、試遊パターンなど画面側の区別（自由な短い ID。なければ null） */
  variant: string | null;
  seed: number;
  /** 遊んだゲーム設定（そのまま） */
  cfg: GameConfig;
  /** 遊んだコース設定（src/course の CourseConfig をそのまま。コアは中身を見ない） */
  courseCfg: unknown;
  /** 操作記録（replay.ts の encodeLog 形式） */
  log: string;
  /** 結果（再生した結果と照合する） */
  result: {
    score: number;
    gates: number;
    timeMs: number;
    /** over = バリア0で終了／quit = 途中でやめた */
    end: 'over' | 'quit';
  };
  /** 続けて遊んだか */
  session: {
    /** アプリを開いてから何回目のプレイか（1始まり） */
    index: number;
    /** 前のプレイの終わりから、このプレイの開始まで（ms。最初のプレイは null） */
    sinceLastEndMs: number | null;
    /** 結果画面の「もう一度」から始めたか */
    retry: boolean;
  };
  /** 端末（個人を特定しない範囲） */
  device: {
    input: 'touch' | 'keyboard' | 'mouse' | 'mixed';
    /** 1フレームの時間の中央（ms。測っていなければ null） */
    frameMsMedian: number | null;
    /** 画面の幅・高さ（CSS px） */
    viewport: [number, number];
  };
  /** 感想（聞いたときだけ。1〜5、答えなければ null。自由記入は持たない） */
  survey: {
    /** 爽快感 */
    fun: number | null;
    /** 文字の読みやすさ */
    readable: number | null;
    /** 入れたのに「ずれた」と感じた（1 = 感じない 〜 5 = よく感じた） */
    offFeel: number | null;
    /** もう一回やりたいか */
    again: number | null;
  } | null;
}

/** 書き出すファイルの形（JSON 1つ） */
export interface PlaytestExport {
  format: typeof PLAYTEST_FORMAT;
  version: typeof PLAYTEST_VERSION;
  /** 書き出した日（YYYY-MM-DD） */
  exportedAt: string;
  records: PlaytestRecord[];
}

const isInt = (v: unknown, min = 0): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isScore = (v: unknown) => v === null || (isInt(v, 1) && v <= 5);

/** 形の確認（中身の正しさは再生して照合する） */
export function isPlaytestRecord(v: unknown): v is PlaytestRecord {
  if (!isObj(v)) return false;
  const ver = v.ver;
  const res = v.result;
  const ses = v.session;
  const dev = v.device;
  const sv = v.survey;
  return (
    isInt(v.n, 1) &&
    typeof v.date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(v.date) &&
    isObj(ver) &&
    isInt(ver.rule) &&
    isInt(ver.data) &&
    isInt(ver.course) &&
    (v.category === 'normal' || v.category === 'dev') &&
    (v.variant === null || typeof v.variant === 'string') &&
    isInt(v.seed) &&
    (v.seed as number) <= 0xffffffff &&
    isObj(v.cfg) &&
    v.courseCfg !== undefined &&
    typeof v.log === 'string' &&
    isObj(res) &&
    isInt(res.score) &&
    isInt(res.gates) &&
    isInt(res.timeMs) &&
    (res.end === 'over' || res.end === 'quit') &&
    isObj(ses) &&
    isInt(ses.index, 1) &&
    (ses.sinceLastEndMs === null || isInt(ses.sinceLastEndMs)) &&
    typeof ses.retry === 'boolean' &&
    isObj(dev) &&
    ['touch', 'keyboard', 'mouse', 'mixed'].includes(dev.input as string) &&
    (dev.frameMsMedian === null || (typeof dev.frameMsMedian === 'number' && dev.frameMsMedian >= 0)) &&
    Array.isArray(dev.viewport) &&
    dev.viewport.length === 2 &&
    dev.viewport.every((x) => typeof x === 'number' && x >= 0) &&
    (sv === null || (isObj(sv) && isScore(sv.fun) && isScore(sv.readable) && isScore(sv.offFeel) && isScore(sv.again)))
  );
}

/** 書き出したファイル（JSON の文字列）を読む。形の正しい記録だけ返し、ほかは数える（落ちない） */
export function parsePlaytestExport(text: string): { records: PlaytestRecord[]; skipped: number; error: string | null } {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { records: [], skipped: 0, error: 'JSON として読めない' };
  }
  if (!isObj(v) || v.format !== PLAYTEST_FORMAT) return { records: [], skipped: 0, error: '試遊の記録のファイルではない' };
  if (v.version !== PLAYTEST_VERSION) return { records: [], skipped: 0, error: `版が違う（${String(v.version)}）` };
  if (!Array.isArray(v.records)) return { records: [], skipped: 0, error: 'records がない' };
  const records = v.records.filter(isPlaytestRecord);
  return { records, skipped: v.records.length - records.length, error: null };
}

// ---- 集計 ----

/**
 * ミスの種類（推定）。
 * - late：移動が間に合わなかった。B 判定で目標は正解なのに判定レーンが届かなかった（Game の moveLate）、
 *   または通過の直後（lateWindowMs 以内）に、このゲートの正解レーンへ入力し、次のゲートの通過までにもう一度入力した
 *   （次のゲートの正解とは反対のレーンへ入れてから切り替えたので、このゲートを狙った押し遅れと見る。
 *   切り替えなければ、次のゲートの知識のミスと区別できないので late にしない。押し遅れの入力は次のゲートの入力に数えない）
 * - stay：このゲートの間に入力がなく、前のレーンのまま通った
 * - waver：このゲートの間に2回以上入力し、一度は正解レーンへ向かったのに、最後は反対へ戻した
 * - knowledge：それ以外（反対のレーンを選んでそのまま）
 */
export type MissType = 'knowledge' | 'late' | 'stay' | 'waver';
export const MISS_TYPES: readonly MissType[] = ['knowledge', 'late', 'stay', 'waver'];

export interface AnalyzeOptions {
  /** 通過の直後の入力を「間に合わなかった」と見る時間（ms、仮値） */
  lateWindowMs?: number;
}
export const DEFAULT_LATE_WINDOW_MS = 250;

/** ゲート1つの集計 */
export interface GateAnalysis {
  index: number;
  /** 通過間隔（速さ） */
  intervalMs: number;
  /** 速度上昇の回数 */
  speedUps: number;
  plannedDiff: number;
  actualDiff: number;
  /** ミス後の停止の直後のゲートか */
  afterStop: boolean;
  /** このゲートの間の入力の数 */
  inputs: number;
  /** 見え始め（gatesAhead 前のゲートの通過、停止の後なら再開）から最初の入力・最後の入力まで（ms。入力がなければ null） */
  firstFromVisibleMs: number | null;
  lastFromVisibleMs: number | null;
  /** 前のゲートの通過（停止の後なら再開）から最後の入力まで（ms。停止中に入れれば負。入力がなければ null） */
  decideMs: number | null;
  /** 最後の入力から通過まで（ms。入力がなければ null） */
  marginMs: number | null;
  correct: boolean;
  miss: MissType | null;
}

/** プレイ1回の集計 */
export interface PlayAnalysis {
  timeMs: number;
  /** 停止を除いた時間 */
  runMs: number;
  stops: number;
  stoppedMs: number;
  gates: number;
  correct: number;
  score: number;
  /** 到達した速度上昇の回数と、最短の通過間隔に届いたか */
  speedUps: number;
  minIntervalReached: boolean;
  /** 到達した最短の通過間隔（ms） */
  minIntervalMs: number;
  rewards: { total: number; recover: number; bonus: number };
  misses: Record<MissType, number>;
  /** 迷った（2回以上入力した）ゲート、入力なしで通ったゲート */
  waverGates: number;
  stayGates: number;
  /** 脱落したゲートのミスの種類（終わっていなければ null） */
  endMiss: MissType | null;
  perGate: GateAnalysis[];
}

/** 終わった（または途中の）ゲームを集計する。判定済みのゲートだけ使う */
export function analyzeGame(g: Game, opts: AnalyzeOptions = {}): PlayAnalysis {
  const lateWin = opts.lateWindowMs ?? DEFAULT_LATE_WINDOW_MS;
  const ahead = Math.max(0, Math.floor(g.cfg.view.gatesAhead));
  const stopEnd = new Map<number, number>();
  for (const s of g.stops) stopEnd.set(s.index, s.end);
  const ins = g.inputs;
  const perGate: GateAnalysis[] = [];
  const misses: Record<MissType, number> = { knowledge: 0, late: 0, stay: 0, waver: 0 };
  let k = 0;
  let waverGates = 0;
  let stayGates = 0;
  let speedUps = 0;
  let minInterval = Infinity;
  let lane: Lane = g.cfg.initialLane;
  /** 押し遅れとして前のゲートに数えた入力（次のゲートの窓からは除く） */
  let consumed = -1;
  for (let i = 0; i < g.stats.length; i++) {
    const s = g.stats[i];
    const T = s.gateT;
    const prev = i === 0 ? 0 : g.stats[i - 1].gateT;
    const after = stopEnd.get(i - 1);
    const base = after ?? prev;
    const visRaw = i - ahead < 0 ? 0 : g.stats[i - ahead].gateT;
    const visible = after !== undefined ? Math.max(visRaw, after) : visRaw;
    while (k < ins.length && (ins[k].t < prev || k <= consumed)) k++;
    const win: { t: number; lane: Lane }[] = [];
    for (let j = k; j < ins.length && ins[j].t < T; j++) win.push(ins[j]);
    const startLane = lane;
    if (win.length > 0) lane = win[win.length - 1].lane;
    let miss: MissType | null = null;
    if (!s.correct) {
      // 通過の直後の入力（次のゲートの窓）
      let lateAfter = false;
      const j = k + win.length;
      if (j < ins.length && ins[j].t >= T && ins[j].t < T + lateWin && ins[j].lane === s.answerLane) {
        const nextAns = i + 1 < g.stats.length ? g.stats[i + 1].answerLane : g.gate(i + 1).answerLane;
        const nextT = i + 1 < g.stats.length ? g.stats[i + 1].gateT : Infinity;
        lateAfter = s.answerLane !== nextAns && j + 1 < ins.length && ins[j + 1].t < nextT;
        if (lateAfter) {
          consumed = j;
          lane = ins[j].lane;
        }
      }
      const touchedAnswer = win.some((p) => p.lane === s.answerLane) || (win.length > 0 && startLane === s.answerLane);
      if (s.moveLate || lateAfter) miss = 'late';
      else if (win.length === 0) miss = 'stay';
      else if (win.length >= 2 && touchedAnswer) miss = 'waver';
      else miss = 'knowledge';
      misses[miss] += 1;
    }
    if (win.length >= 2) waverGates += 1;
    if (win.length === 0) stayGates += 1;
    const st = g.tempo.state(s.level);
    speedUps = Math.max(speedUps, st.speedUps);
    minInterval = Math.min(minInterval, s.intervalMs);
    perGate.push({
      index: i,
      intervalMs: s.intervalMs,
      speedUps: st.speedUps,
      plannedDiff: s.plannedQDiff + s.plannedCDiff,
      actualDiff: s.qDiff + s.cDiff,
      afterStop: after !== undefined,
      inputs: win.length,
      firstFromVisibleMs: win.length > 0 ? win[0].t - visible : null,
      lastFromVisibleMs: win.length > 0 ? win[win.length - 1].t - visible : null,
      decideMs: win.length > 0 ? win[win.length - 1].t - base : null,
      marginMs: win.length > 0 ? T - win[win.length - 1].t : null,
      correct: s.correct,
      miss,
    });
  }
  const sum = g.summary();
  const capMs = g.cfg.tempo.minIntervalMs;
  return {
    timeMs: sum.timeMs,
    runMs: sum.timeMs - sum.stoppedMs,
    stops: sum.stops,
    stoppedMs: sum.stoppedMs,
    gates: sum.gates,
    correct: sum.correct,
    score: sum.score,
    speedUps,
    minIntervalReached: minInterval <= capMs,
    minIntervalMs: Number.isFinite(minInterval) ? minInterval : g.tempo.state(0).intervalMs,
    rewards: { ...sum.rewards },
    misses,
    waverGates,
    stayGates,
    endMiss: g.isOver() && perGate.length > 0 ? perGate[perGate.length - 1].miss : null,
    perGate,
  };
}

/** 何回ぶんかの集計をまとめた指標（試遊・sim 共通） */
export interface PlaySummary {
  plays: number;
  /** 停止を含む時間・走行時間・通過ゲート・得点（p10/中央/p90） */
  timeMs: Quantiles;
  runMs: Quantiles;
  gates: Quantiles;
  score: Quantiles;
  /** 速度上昇が2回未満で終わった割合（早期終了の暫定定義） */
  earlyEnd: number;
  /** 最短の通過間隔に届いた割合 */
  capReached: number;
  /** 報酬の回数（中央）、報酬が1回以上あった割合 */
  rewardsMedian: number;
  anyReward: number;
  /** 停止の時間がプレイ時間に占める割合（全体の合計で） */
  stopShare: number;
  /** ミスの種類の割合（全ミスに対して） */
  missShare: Record<MissType, number>;
  /** 脱落したゲートのミスの種類の割合 */
  endMissShare: Record<MissType, number>;
  /** 迷ったゲート・入力なしのゲートの割合 */
  waverRate: number;
  stayRate: number;
  /** 速さ（通過間隔）ごとの、決めるまでの時間（中央）と正解率と件数 */
  bySpeed: { intervalMs: number; decideMedianMs: number | null; lastFromVisibleMedianMs: number | null; accuracy: number; gates: number }[];
  /** 予定の難易度（問題＋選択肢）ごとの正解率と件数 */
  byDiff: { diff: number; accuracy: number; gates: number }[];
}

export interface Quantiles {
  p10: number;
  p50: number;
  p90: number;
}

export function quantiles(xs: readonly number[]): Quantiles {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) => (s.length === 0 ? NaN : s[Math.min(s.length - 1, Math.floor(q * s.length))]);
  return { p10: at(0.1), p50: at(0.5), p90: at(0.9) };
}

function median(xs: number[]): number | null {
  return xs.length === 0 ? null : quantiles(xs).p50;
}

export function summarizePlays(plays: readonly PlayAnalysis[]): PlaySummary {
  const n = plays.length;
  const share = (rec: Record<MissType, number>): Record<MissType, number> => {
    const tot = MISS_TYPES.reduce((a, t) => a + rec[t], 0);
    return { knowledge: tot ? rec.knowledge / tot : 0, late: tot ? rec.late / tot : 0, stay: tot ? rec.stay / tot : 0, waver: tot ? rec.waver / tot : 0 };
  };
  const misses: Record<MissType, number> = { knowledge: 0, late: 0, stay: 0, waver: 0 };
  const ends: Record<MissType, number> = { knowledge: 0, late: 0, stay: 0, waver: 0 };
  let gates = 0;
  let waver = 0;
  let stay = 0;
  let stopped = 0;
  let total = 0;
  const speed = new Map<number, { dec: number[]; vis: number[]; ok: number; n: number }>();
  const diff = new Map<number, { ok: number; n: number }>();
  for (const p of plays) {
    for (const t of MISS_TYPES) misses[t] += p.misses[t];
    if (p.endMiss) ends[p.endMiss] += 1;
    gates += p.perGate.length;
    waver += p.waverGates;
    stay += p.stayGates;
    stopped += p.stoppedMs;
    total += p.timeMs;
    for (const x of p.perGate) {
      let b = speed.get(x.intervalMs);
      if (!b) speed.set(x.intervalMs, (b = { dec: [], vis: [], ok: 0, n: 0 }));
      b.n += 1;
      if (x.correct) b.ok += 1;
      if (x.decideMs !== null && !x.afterStop) b.dec.push(x.decideMs);
      if (x.lastFromVisibleMs !== null && !x.afterStop) b.vis.push(x.lastFromVisibleMs);
      let d = diff.get(x.plannedDiff);
      if (!d) diff.set(x.plannedDiff, (d = { ok: 0, n: 0 }));
      d.n += 1;
      if (x.correct) d.ok += 1;
    }
  }
  return {
    plays: n,
    timeMs: quantiles(plays.map((p) => p.timeMs)),
    runMs: quantiles(plays.map((p) => p.runMs)),
    gates: quantiles(plays.map((p) => p.gates)),
    score: quantiles(plays.map((p) => p.score)),
    earlyEnd: n ? plays.filter((p) => p.speedUps < 2).length / n : 0,
    capReached: n ? plays.filter((p) => p.minIntervalReached).length / n : 0,
    rewardsMedian: n ? quantiles(plays.map((p) => p.rewards.total)).p50 : 0,
    anyReward: n ? plays.filter((p) => p.rewards.total > 0).length / n : 0,
    stopShare: total > 0 ? stopped / total : 0,
    missShare: share(misses),
    endMissShare: share(ends),
    waverRate: gates ? waver / gates : 0,
    stayRate: gates ? stay / gates : 0,
    bySpeed: [...speed.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([intervalMs, b]) => ({ intervalMs, decideMedianMs: median(b.dec), lastFromVisibleMedianMs: median(b.vis), accuracy: b.n ? b.ok / b.n : 0, gates: b.n })),
    byDiff: [...diff.entries()].sort((a, b) => a[0] - b[0]).map(([d, b]) => ({ diff: d, accuracy: b.n ? b.ok / b.n : 0, gates: b.n })),
  };
}
