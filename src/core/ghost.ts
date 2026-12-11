import { defaultVersusConfig, type CpuLevel, type GameConfig, type GhostParams, type Lane } from './config.ts';
import { CpuBrain, type BrainContext, type BrainFactory, type CpuPlan, type SeatBrain } from './cpu.ts';
import type { Game, InputRecord } from './game.ts';
import { DEFAULT_REPLAY_LIMIT_MS, createGame, decodeLog, type CourseFactory } from './replay.ts';
import { Rng, mix, streamSeed } from './rng.ts';
import type { GateMeta } from './types.ts';
import type { VersusEntry } from './versus.ts';

/**
 * ゴースト（試作）：ランキングの記録から、対戦の CPU の席に座る「その人らしい」bot を作る。
 *
 * - 案B（そのまま再生）：記録のシード・版・設定が対戦と同じで、記録を再生して得点・ゲート数が一致すれば、
 *   記録の入力をそのまま再生する（kind 'ghost-replay'）
 * - 案A（傾向をまねる）：そうでなければ、記録を再生して「その人の傾向」（GhostProfile）を抜き出し、
 *   その傾向で対戦のコースを走る（kind 'ghost-mimic'）
 * - どちらもできない（記録が壊れている・版が違って再生が一致しない）ときは、通過ゲート数から強さを選んだ普通の CPU（kind 'cpu'）
 *
 * 決定性：案A の乱数は (対戦シード, 'ghost:席番号', ゲート番号) の専用の列。同じ記録・同じ対戦シードなら同じ動き。
 * 傾向は記録だけから決まる（JSON にできる）ので、サーバーで登録時に作って保存しておく使い方もできる。
 *
 * 骨組みのコース（問題を作らない CourseSkeleton。Q-41「軽い検証」）で準備しても、普通のコースと同じ結果になるように、
 * 記録の照合（得点）・傾向・案A の正解率は、予定の難易度（plannedQDiff / plannedCDiff）と正解レーン・時刻だけを使う。
 * ジャンルは問題を作らないと分からないので、傾向に入れない（GhostProfile 版2から。byGenre はいつも空）。
 */

/** 2：難易度を予定の難易度で数え、ジャンルを使わない（Q-41） */
export const GHOST_VERSION = 2;

/** 記録を作ったときの版（ランキングの Versions の ruleVersion / dataVersion / courseConfigVersion） */
export interface GhostVersions {
  rule: number;
  data: number;
  course: number;
}

/** ランキングの記録1件（ランキング担当がこの形で返す） */
export interface GhostRecord {
  /** ランキングの登録ID */
  id: number;
  rank: number;
  /** 動物ID（コアは種類を知らないので文字列） */
  animal: string;
  /** 記録の得点・通過ゲート数（再生した結果との照合に使う） */
  score: number;
  gates: number;
  /** そのプレイのシード（32ビット符号なし整数） */
  seed: number;
  /** 操作記録（replay.ts の encodeLog 形式） */
  log: string;
  ver: GhostVersions;
}

/** 正解数と件数 */
export type Count = [correct: number, total: number];

/** 記録から抜き出した傾向（JSON にできる） */
export interface GhostProfile {
  version: 2;
  /** 使ったゲート数（記録の通過ゲート数） */
  gates: number;
  /** 経験した最短の通過間隔と、そのときの速度上昇回数 */
  minInterval: number;
  maxSpeedUps: number;
  /**
   * 速さ（通過間隔ms）ごとの「決めるまでの時間」：前のゲートを通ってから最後の入力まで（ms、昇順）。
   * 入力しなかったゲートは含まない
   */
  latency: { interval: number; ms: number[] }[];
  /** ミス後の停止のあとのゲートでの「再開時刻から最後の入力まで」（停止中に動けば負） */
  latencyAfterStop: number[];
  /** 入力しなかった（同じレーンのまま通った）ゲートの割合の元 [入力なし, 全ゲート] */
  stay: Count;
  /** 迷った（1ゲートの間に2回以上入力した）ゲート [迷った, 全ゲート] */
  waver: Count;
  /** 迷ったときの最初の入力までの時間、入れ直しまでの間隔（ms） */
  waverFirstMs: number[];
  waverGapMs: number[];
  /** 正解率：全体、予定の難易度（plannedQDiff+plannedCDiff）ごと、速さごと。byGenre は使わない（版2からいつも空。Q-41） */
  acc: { all: Count; byDiff: Record<string, Count>; byInterval: Record<string, Count>; byGenre: Record<string, Count> };
  /** ミスのうち移動遅延の推定 [移動遅延, ミス] */
  moveLate: Count;
}

/** 記録を再生するための条件（記録は通常プレイの1つの設定で遊んだもの） */
export interface GhostContext {
  /** 記録を作った設定 */
  cfg: GameConfig;
  makeCourse: CourseFactory;
  /** 今の版（記録の版と比べる） */
  ver: GhostVersions;
  params?: GhostParams;
  /** 再生で進める時間の上限 */
  limitMs?: number;
}

export type GhostMode = 'replay' | 'mimic' | 'cpu';

export interface PreparedGhost {
  /** 形が正しい記録（壊れていれば null） */
  record: GhostRecord | null;
  /** 記録を再生して、得点・通過ゲート数が記録と一致したか */
  verified: boolean;
  /** 記録の版が今の版と同じか */
  sameVersion: boolean;
  /** 案A の傾向（verified のときだけ） */
  profile: GhostProfile | null;
  /**
   * 傾向をどこから取ったか（Q-44 の 22、R-49）。stored = 記録についていた、登録時にサーバーが作った傾向（今の版・今の GHOST_VERSION のときだけ）／
   * extracted = 再生したゲームから作った／null = 傾向なし
   */
  profileFrom: 'stored' | 'extracted' | null;
  /** 案B 用の入力（verified のときだけ） */
  inputs: readonly InputRecord[] | null;
  /** 普通の CPU にするときの強さ（通過ゲート数から） */
  fallbackLevel: CpuLevel;
  /** 案B に使える設定（記録を作った設定の JSON） */
  cfgKey: string;
  /** 対戦シードが記録と違うときに使う方式 */
  mode: Exclude<GhostMode, 'replay'>;
  /** 判断の理由（開発者画面・ログ用） */
  note: string;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** 外から来た値が GhostRecord の形か（余分なフィールドは無視） */
export function isGhostRecord(v: unknown): v is GhostRecord {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  const ver = o.ver as Record<string, unknown> | undefined;
  return (
    isInt(o.id) &&
    isInt(o.rank) &&
    typeof o.animal === 'string' &&
    isInt(o.score) &&
    isInt(o.gates) &&
    o.gates >= 0 &&
    isInt(o.seed) &&
    o.seed >= 0 &&
    o.seed <= 0xffffffff &&
    typeof o.log === 'string' &&
    !!ver &&
    typeof ver === 'object' &&
    isInt(ver.rule) &&
    isInt(ver.data) &&
    isInt(ver.course)
  );
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isCount = (v: unknown): v is Count => Array.isArray(v) && v.length === 2 && isInt(v[0]) && isInt(v[1]) && v[0] >= 0 && v[0] <= v[1];
const numList = (v: unknown): number[] | null => (Array.isArray(v) && v.every(isNum) ? [...v].sort((a, b) => a - b) : null);
function countMap(v: unknown): Record<string, Count> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, Count> = {};
  for (const [k, c] of Object.entries(v as Record<string, unknown>)) {
    if (!isCount(c)) return null;
    out[k] = [c[0], c[1]];
  }
  return out;
}

/**
 * 外から来た傾向（ランキングのサーバーが登録時に作って保存したもの。Q-44 の 22）を確かめ、作り直した写しを返す。
 * 版が今の GHOST_VERSION でない・形が合わないときは null（例外は出さない）。並びは extractProfile と同じ昇順にそろえる。
 */
export function normalizeGhostProfile(v: unknown): GhostProfile | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (o.version !== GHOST_VERSION || !isInt(o.gates) || o.gates < 1 || !isNum(o.minInterval) || !isInt(o.maxSpeedUps)) return null;
  if (!Array.isArray(o.latency)) return null;
  const latency: GhostProfile['latency'] = [];
  for (const b of o.latency as unknown[]) {
    const bb = b as Record<string, unknown> | null;
    const ms = bb && typeof bb === 'object' ? numList(bb.ms) : null;
    if (!bb || !isNum(bb.interval) || !ms) return null;
    latency.push({ interval: bb.interval, ms });
  }
  latency.sort((a, b) => b.interval - a.interval);
  const latencyAfterStop = numList(o.latencyAfterStop);
  const waverFirstMs = numList(o.waverFirstMs);
  const waverGapMs = numList(o.waverGapMs);
  const acc = o.acc as Record<string, unknown> | null;
  if (!latencyAfterStop || !waverFirstMs || !waverGapMs || !isCount(o.stay) || !isCount(o.waver) || !isCount(o.moveLate)) return null;
  if (!acc || typeof acc !== 'object' || !isCount(acc.all)) return null;
  const byDiff = countMap(acc.byDiff);
  const byInterval = countMap(acc.byInterval);
  const byGenre = countMap(acc.byGenre ?? {});
  if (!byDiff || !byInterval || !byGenre) return null;
  return {
    version: GHOST_VERSION,
    gates: o.gates,
    minInterval: o.minInterval,
    maxSpeedUps: o.maxSpeedUps,
    latency,
    latencyAfterStop,
    stay: [o.stay[0], o.stay[1]],
    waver: [o.waver[0], o.waver[1]],
    waverFirstMs,
    waverGapMs,
    acc: { all: [acc.all[0], acc.all[1]], byDiff, byInterval, byGenre },
    moveLate: [o.moveLate[0], o.moveLate[1]],
  };
}

function levelFromGates(gates: number, p: GhostParams): CpuLevel {
  return gates < p.fallbackGates[0] ? 'weak' : gates < p.fallbackGates[1] ? 'normal' : 'strong';
}

/**
 * 記録を調べて、ゴーストの作り方を決める。どんな値を渡しても例外を出さない。
 * 重い処理（記録の再生）はここで1回だけ行う。
 *
 * Q-44 の 22（R-49）：記録に profile（登録時にサーバーが作った傾向）がついていて、記録の版が今の版と同じ・傾向の版が今の GHOST_VERSION・
 * 形が正しい・通過ゲート数が記録と同じなら、案A にはそれを使う（傾向の抜き出しを省く）。それ以外は今までどおり再生したゲームから作る。
 * 版をまたいで保存した傾向は使わない（Q-40 版ごとに分ける・T-91）。
 * 記録の照合（再生）は傾向があっても省かない：案B は入力をそのまま使うので、手元の設定・コースで記録が再現できることを確かめる必要がある
 * （開発者画面で設定を変えたとき・コースの作りが違うときに、合わない記録を案B・案A に使わないため）。重さは記録1件 0.1〜6ms（ランキング担当の計測）。
 */
export function prepareGhost(raw: unknown, ctx: GhostContext): PreparedGhost {
  const params = ctx.params ?? defaultVersusConfig().ghost;
  const cfgKey = JSON.stringify(ctx.cfg);
  const base = { verified: false, profile: null, profileFrom: null, inputs: null, cfgKey, mode: 'cpu' as const };
  if (!isGhostRecord(raw)) return { ...base, record: null, sameVersion: false, fallbackLevel: 'normal', note: '記録の形が正しくないので、ふつうの CPU' };
  const rec: GhostRecord = { id: raw.id, rank: raw.rank, animal: raw.animal, score: raw.score, gates: raw.gates, seed: raw.seed >>> 0, log: raw.log, ver: { rule: raw.ver.rule, data: raw.ver.data, course: raw.ver.course } };
  const sameVersion = rec.ver.rule === ctx.ver.rule && rec.ver.data === ctx.ver.data && rec.ver.course === ctx.ver.course;
  const fallbackLevel = levelFromGates(rec.gates, params);
  const fb = { ...base, record: rec, sameVersion, fallbackLevel };
  const inputs = decodeLog(rec.log);
  if (!inputs) return { ...fb, note: '操作記録が読めないので、通過ゲート数から強さを選んだ CPU' };
  if (rec.gates < 1) return { ...fb, note: '通過ゲートが0なので、通過ゲート数から強さを選んだ CPU' };
  let g: Game;
  let scoreAfter: number[];
  try {
    ({ g, scoreAfter } = replayUpTo(rec, inputs, ctx));
  } catch (e) {
    return { ...fb, note: `記録を再生できない（${e instanceof Error ? e.message : String(e)}）ので、通過ゲート数から強さを選んだ CPU` };
  }
  if (scoreAfter.length < rec.gates || scoreAfter[rec.gates - 1] !== rec.score) {
    const why = sameVersion ? '再生した得点・ゲート数が記録と合わない' : '版が違い、再生した得点・ゲート数が記録と合わない';
    return { ...fb, note: `${why}ので、通過ゲート数から強さを選んだ CPU` };
  }
  const stored = sameVersion ? normalizeGhostProfile((raw as { profile?: unknown }).profile) : null;
  const useStored = stored !== null && stored.gates === rec.gates;
  const profile = useStored ? stored : extractProfile(g, rec.gates);
  const from = useStored ? '、傾向は保存したもの' : '';
  return {
    ...fb,
    verified: true,
    profile,
    profileFrom: useStored ? 'stored' : 'extracted',
    inputs,
    mode: 'mimic',
    note: sameVersion ? `記録を再生できた（同じシードなら案B、違えば案A${from}）` : '版は違うが再生が一致した（案A）',
  };
}

/** 記録を再生し、記録の通過ゲート数まで判定する。scoreAfter[i] = ゲート i の判定後の得点 */
function replayUpTo(rec: GhostRecord, inputs: readonly InputRecord[], ctx: GhostContext): { g: Game; scoreAfter: number[] } {
  const limit = ctx.limitMs ?? DEFAULT_REPLAY_LIMIT_MS;
  const g = createGame({ seed: rec.seed, cfg: ctx.cfg, makeCourse: ctx.makeCourse });
  for (const p of inputs) {
    if (g.isOver() || p.t > limit) break;
    g.input(p.lane, p.t);
  }
  while (!g.isOver() && g.nextGate < rec.gates && g.gateTime(g.nextGate) <= limit) g.advanceTo(g.gateTime(g.nextGate));
  const scoreAfter: number[] = [];
  let score = 0;
  for (const ev of g.drainEvents()) {
    if (ev.type === 'gate') {
      score += ev.points;
      scoreAfter[ev.index] = score;
    } else if (ev.type === 'reward') {
      score += ev.bonus;
      scoreAfter[ev.index] = score;
    }
  }
  return { g, scoreAfter };
}

const inc = (m: Record<string, Count>, k: string, ok: boolean) => {
  const c = (m[k] ??= [0, 0]);
  if (ok) c[0] += 1;
  c[1] += 1;
};

/** 再生したゲームのゲート 0〜upto−1 から傾向を抜き出す */
export function extractProfile(g: Game, upto: number): GhostProfile {
  const n = Math.min(upto, g.stats.length);
  const stopEnd = new Map(g.stops.map((s) => [s.index, s.end]));
  const lat = new Map<number, number[]>();
  const p: GhostProfile = {
    version: 2,
    gates: n,
    minInterval: Infinity,
    maxSpeedUps: 0,
    latency: [],
    latencyAfterStop: [],
    stay: [0, 0],
    waver: [0, 0],
    waverFirstMs: [],
    waverGapMs: [],
    acc: { all: [0, 0], byDiff: {}, byInterval: {}, byGenre: {} },
    moveLate: [0, 0],
  };
  let k = 0;
  const inputs = g.inputs;
  for (let i = 0; i < n; i++) {
    const s = g.stats[i];
    const T = s.gateT;
    const prev = i === 0 ? 0 : g.stats[i - 1].gateT;
    // このゲートに効いた入力：前のゲートの通過時刻（ちょうどを含む）からこのゲートの通過時刻の前まで
    while (k < inputs.length && inputs[k].t < prev) k++;
    const win: InputRecord[] = [];
    for (let j = k; j < inputs.length && inputs[j].t < T; j++) win.push(inputs[j]);
    const after = stopEnd.get(i - 1);
    const base = after ?? prev;
    if (win.length === 0) p.stay[0] += 1;
    else {
      const last = win[win.length - 1].t - base;
      if (after !== undefined) p.latencyAfterStop.push(last);
      else {
        let a = lat.get(s.intervalMs);
        if (!a) lat.set(s.intervalMs, (a = []));
        a.push(last);
      }
      if (win.length >= 2) {
        p.waver[0] += 1;
        p.waverFirstMs.push(win[0].t - base);
        p.waverGapMs.push(win[1].t - win[0].t);
      }
    }
    p.stay[1] += 1;
    p.waver[1] += 1;
    p.acc.all[1] += 1;
    if (s.correct) p.acc.all[0] += 1;
    // 予定の難易度（骨組みのコースでも同じ値）。ジャンルは骨組みのコースでは分からないので数えない
    inc(p.acc.byDiff, String(s.plannedQDiff + s.plannedCDiff), s.correct);
    inc(p.acc.byInterval, String(s.intervalMs), s.correct);
    if (!s.correct) {
      p.moveLate[1] += 1;
      if (s.moveLate) p.moveLate[0] += 1;
    }
    if (s.intervalMs < p.minInterval) p.minInterval = s.intervalMs;
    p.maxSpeedUps = Math.max(p.maxSpeedUps, g.tempo.state(s.level).speedUps);
  }
  if (!Number.isFinite(p.minInterval)) p.minInterval = g.tempo.state(0).intervalMs;
  p.latency = [...lat.entries()].map(([interval, ms]) => ({ interval, ms: ms.sort((a, b) => a - b) })).sort((a, b) => b.interval - a.interval);
  p.latencyAfterStop.sort((a, b) => a - b);
  p.waverFirstMs.sort((a, b) => a - b);
  p.waverGapMs.sort((a, b) => a - b);
  return p;
}

function normal(r: Rng): number {
  const u1 = 1 - r.next();
  const u2 = r.next();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

const pick = (r: Rng, xs: readonly number[]) => xs[r.int(xs.length)];

/** 案B：記録の入力をそのまま再生する */
export class ReplayBrain implements SeatBrain {
  readonly kind = 'ghost-replay';
  private readonly inputs: readonly InputRecord[];
  private k = 0;

  constructor(inputs: readonly InputRecord[]) {
    this.inputs = inputs;
  }

  planGate(g: Game): CpuPlan[] {
    const T = g.gateTime(g.nextGate);
    const out: CpuPlan[] = [];
    while (this.k < this.inputs.length && this.inputs[this.k].t < T) {
      const p = this.inputs[this.k++];
      out.push({ t: p.t, lane: p.lane });
    }
    return out;
  }
}

/** 案A：記録の傾向で走る */
export class GhostBrain implements SeatBrain {
  readonly kind = 'ghost-mimic';
  readonly profile: GhostProfile;
  private readonly params: GhostParams;
  private readonly seed: number;
  private planned = 0;
  private readonly overall: number;
  private readonly waverRate: number;

  constructor(profile: GhostProfile, params: GhostParams, seed: number, slot: number) {
    this.profile = profile;
    this.params = params;
    this.seed = streamSeed(seed, `ghost:${slot}`);
    const [c, n] = profile.acc.all;
    this.overall = n > 0 ? (c + 1) / (n + 2) : 0.8;
    const [w, wn] = profile.waver;
    this.waverRate = (w + params.waverPrior * params.smoothK) / (wn + params.smoothK);
  }

  private shrink(c: Count | undefined, prior: number): number {
    const K = this.params.smoothK;
    return c ? (c[0] + K * prior) / (c[1] + K) : prior;
  }

  /** そのゲートで正解する確率 */
  accuracy(meta: GateMeta, intervalMs: number, speedUps: number): number {
    const a = this.profile.acc;
    const all = this.overall;
    const base = this.shrink(a.byDiff[String(meta.plannedQDiff + meta.plannedCDiff)], all);
    let speedDev = 0;
    const keys = Object.keys(a.byInterval).map(Number);
    if (keys.length > 0) {
      const near = keys.reduce((b, x) => (Math.abs(x - intervalMs) < Math.abs(b - intervalMs) ? x : b), keys[0]);
      speedDev = this.shrink(a.byInterval[String(near)], all) - all;
    }
    // その人が経験していない速さ：速度1段ごとに下げる
    if (intervalMs < this.profile.minInterval) speedDev -= this.params.unseenAccDrop * Math.max(1, speedUps - this.profile.maxSpeedUps);
    return Math.max(0.05, Math.min(0.995, base + speedDev));
  }

  /** 決めるまでの時間（ms）。近い速さの記録から選び、経験より速ければ縮める */
  private latency(r: Rng, intervalMs: number, afterStop: boolean): number {
    const P = this.params;
    const jitter = Math.exp(P.jitterSigma * normal(r));
    if (afterStop && this.profile.latencyAfterStop.length >= P.minSamples) return pick(r, this.profile.latencyAfterStop) * jitter;
    const buckets = this.profile.latency.filter((b) => b.ms.length >= P.minSamples);
    const pool = buckets.length > 0 ? buckets : this.profile.latency.filter((b) => b.ms.length > 0);
    if (pool.length === 0) return 0.5 * intervalMs * jitter;
    const b = pool.reduce((x, y) => (Math.abs(Math.log(y.interval / intervalMs)) < Math.abs(Math.log(x.interval / intervalMs)) ? y : x), pool[0]);
    const scale = b.interval === intervalMs ? 1 : Math.pow(intervalMs / b.interval, P.latencyScaleExp);
    return pick(r, b.ms) * scale * jitter;
  }

  planGate(g: Game): CpuPlan[] {
    const i = g.nextGate;
    if (i !== this.planned) throw new Error(`GhostBrain.planGate: ゲート ${i} は計画順ではない（次は ${this.planned}）`);
    this.planned = i + 1;
    const r = new Rng(mix(this.seed, i));
    const T = g.gateTime(i);
    const prev = i === 0 ? 0 : g.gateTime(i - 1);
    const lastStop = g.stops[g.stops.length - 1];
    const afterStop = !!lastStop && lastStop.index === i - 1;
    const base = afterStop ? lastStop.end : prev;
    const st = g.tempo.stateForGate(i);
    const gate = g.gate(i);
    // 乱数の消費順は固定：正誤 → 決める時間(2) → 迷うか → 迷いの時刻(2) → 間隔(2)
    const ok = r.next() < this.accuracy(gate.meta, st.intervalMs, st.speedUps);
    const final: Lane = ok ? gate.answerLane : ((1 - gate.answerLane) as Lane);
    const tFinal = Math.floor(base + this.latency(r, st.intervalMs, afterStop));
    const waver = r.next() < this.waverRate;
    const firstMs = this.profile.waverFirstMs.length > 0 ? pick(r, this.profile.waverFirstMs) : (tFinal - base) * 0.5;
    r.next();
    const gapMs = Math.max(60, this.profile.waverGapMs.length > 0 ? pick(r, this.profile.waverGapMs) : 250);
    r.next();
    const cur = g.mover.target;
    const out: CpuPlan[] = [];
    if (waver) {
      const t1 = Math.floor(Math.max(prev, base + Math.min(firstMs, tFinal - base - gapMs)));
      if (cur === final) {
        out.push({ t: t1, lane: (1 - final) as Lane });
        out.push({ t: Math.max(tFinal, t1 + gapMs), lane: final });
      } else {
        out.push({ t: t1, lane: final });
        out.push({ t: t1 + gapMs, lane: (1 - final) as Lane });
        out.push({ t: Math.max(tFinal, t1 + 2 * gapMs), lane: final });
      }
    } else if (cur !== final) out.push({ t: tFinal, lane: final });
    // ゲートに間に合わない入力は捨てる（間に合わなければ今のレーンのまま通る）
    return out.filter((p) => p.t < T).map((p) => ({ t: Math.floor(p.t), lane: p.lane }));
  }
}

/** 対戦の席を作る関数（案B → 案A → 普通の CPU の順に選ぶ） */
export function ghostBrainFactory(p: PreparedGhost): BrainFactory {
  return (bc: BrainContext): SeatBrain => {
    const rec = p.record;
    if (rec && p.verified && p.sameVersion && p.inputs && bc.seed >>> 0 === rec.seed && JSON.stringify(bc.cfg) === p.cfgKey) return new ReplayBrain(p.inputs);
    if (p.profile) return new GhostBrain(p.profile, bc.vcfg.ghost, bc.seed, bc.slot);
    return new CpuBrain(p.fallbackLevel, bc.vcfg.cpu[p.fallbackLevel], bc.seed, bc.slot, bc.vcfg.cpuStyle);
  };
}

/** 対戦の参加者にするゴースト（動物は記録の動物を希望として出す） */
export function ghostEntry(p: PreparedGhost, name?: string): VersusEntry {
  return { kind: 'cpu', name, animal: p.record?.animal ?? null, level: p.fallbackLevel, brain: ghostBrainFactory(p) };
}
