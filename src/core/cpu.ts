import { CPU_LEVELS, defaultVersusConfig, type CpuLevel, type CpuProfile, type GameConfig, type Lane, type VersusConfig } from './config.ts';
import type { Game } from './game.ts';
import { Rng, mix, stream, streamSeed } from './rng.ts';

/**
 * CPU プレイヤー（sim/model.ts のプレイヤーモデルと同じ考え方）。
 *
 * 1問ごとの流れ：
 * - ゲート i は前進位置が i − 視界ゲート数 に来たとき見え始める
 * - 問題は1問ずつ順に読む：読み始め = max(見え始め, 前の問題を読み終えた時刻)
 * - 読む時間は対数正規、正答率は問題・選択肢の難易度で下がる。外れたら反対レーンを選ぶ
 * - 入力時刻 = max(読み終え, 前のゲート通過 + 反応時間)。前のゲートを通るまでは動かない
 * - cpuStyle 'human'（既定。Q-44 の 24、VERSUS_RULE_VERSION 5）：入力時刻 = max(読み終え, 基準 + max(反応時間, 決める時間))。
 *   基準 = 前のゲート通過（停止のあとは再開）。決める時間は対数正規 × (通過間隔 ÷ 2000)^decideSpeedExp（速いほど縮む）。
 *   waver の割合で迷う：一度動いてから入れ直し、最後に決めたレーンへ（人の合成モデル sim/humanlike.ts と同じ形）
 * - 入力がゲート通過に間に合わなければ、その問題は諦める（入力しない。迷いの途中の入力は残る）
 *
 * 決定性：ゲート i の振る舞いは (対戦シード, CPU の席番号, ゲート番号) から作る乱数だけで決まる。
 * コースの乱数とは別の列（stream 'cpu:席番号'）なので、CPU がいてもコースは変わらない。
 * 計画はゲート i−1 の判定直後（ゲート i の時刻が確定した後）に立てるので、ミス後の停止で時刻がずれても正しい。
 */

export interface CpuPlan {
  /** 入力時刻（整数ms、ゲート i の通過時刻より前） */
  t: number;
  lane: Lane;
}

/**
 * 対戦の CPU の席の振る舞い（CpuBrain・ゴーストに共通）。
 * planGate はゲート番号の順に1回ずつ、ゲート g.nextGate の判定前（前のゲートの判定直後）に呼ばれる。
 * 返す入力は時刻順で、g.now 以上・ゲート通過時刻未満のものだけが使われる（それ以外は Versus が捨てる）。
 */
export interface SeatBrain {
  /** 'cpu' / 'ghost-replay' / 'ghost-mimic' など（PlayerInfo.bot に出る） */
  readonly kind: string;
  planGate(g: Game): CpuPlan[];
}

/** 対戦が CPU の席を作るときに渡す情報 */
export interface BrainContext {
  /** 対戦のシード */
  seed: number;
  /** 席番号 */
  slot: number;
  /** 強さ（混ぜて割り当てた結果。差し替えた振る舞いが使わなくてもよい） */
  level: CpuLevel;
  cfg: GameConfig;
  vcfg: VersusConfig;
}

export type BrainFactory = (ctx: BrainContext) => SeatBrain;

interface GateDraw {
  readMs: number;
  knows: boolean;
  motorMs: number;
  /** 以下は cpuStyle 'human' だけが使う（乱数は前の3つのあとに引くので、plain の振る舞いは版4と同じ） */
  zDecide: number;
  waver: boolean;
  /** 迷いの入れ直しの間隔（150〜350ms） */
  gapMs: number;
}

/** 迷いの入れ直しの間隔（最小・幅。仮値） */
const WAVER_GAP_MS = 150;
const WAVER_GAP_SPAN_MS = 200;

function normal(r: Rng): number {
  // Box-Muller（1回で2つ消費。log(0) を避ける）
  const u1 = 1 - r.next();
  const u2 = r.next();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

export class CpuBrain implements SeatBrain {
  readonly kind = 'cpu';
  readonly level: CpuLevel;
  readonly profile: CpuProfile;
  readonly style: VersusConfig['cpuStyle'];
  private readonly seed: number;
  /** 前の問題を読み終えた時刻 */
  private readFree = 0;
  /** 計画済みの次のゲート番号 */
  private planned = 0;

  /**
   * seed は対戦のシード、slot は席番号（同じ対戦で CPU ごとに別の乱数列にする）。style は vcfg.cpuStyle（省略 = 'human'）。
   * profile に無い項目（前の版で保存した設定など）は、その強さの既定値で埋める
   */
  constructor(level: CpuLevel, profile: CpuProfile, seed: number, slot: number, style: VersusConfig['cpuStyle'] = 'human') {
    this.level = level;
    this.profile = { ...defaultVersusConfig().cpu[level], ...profile };
    this.style = style;
    this.seed = streamSeed(seed, `cpu:${slot}`);
  }

  private draw(i: number, qDiff: number, cDiff: number): GateDraw {
    const p = this.profile;
    const r = new Rng(mix(this.seed, i));
    const zRead = normal(r);
    const uKnow = r.next();
    const zMotor = normal(r);
    const zDecide = normal(r);
    const uWaver = r.next();
    const uGap = r.next();
    const med = p.readMedianMs + p.readPerDiffMs * (qDiff - 1 + (cDiff - 1));
    const acc = Math.max(0, Math.min(1, p.baseAcc - p.accDropQ * (qDiff - 1) - p.accDropC * (cDiff - 1)));
    return {
      readMs: med * Math.exp(p.readSigma * zRead),
      knows: uKnow < acc,
      motorMs: Math.max(30, p.motorMeanMs + p.motorSdMs * zMotor),
      zDecide,
      waver: uWaver < p.waver,
      gapMs: WAVER_GAP_MS + WAVER_GAP_SPAN_MS * uGap,
    };
  }

  /**
   * ゲート g.nextGate に向けた入力の計画（間に合わないなら null）。
   * ゲート番号の順に1回ずつ呼ぶ（ゲート i−1 の判定後、ゲート i の判定前）。
   */
  planGate(g: Game): CpuPlan[] {
    if (this.style === 'human') return this.planHuman(g);
    const p = this.plan(g);
    return p ? [p] : [];
  }

  /** cpuStyle 'human'：決める時間の分布と迷いを入れた計画（時刻順。ゲート通過より前のものだけ） */
  private planHuman(g: Game): CpuPlan[] {
    const i = g.nextGate;
    if (i !== this.planned) throw new Error(`CpuBrain.plan: ゲート ${i} は計画順ではない（次は ${this.planned}）`);
    this.planned = i + 1;
    const p = this.profile;
    const ahead = g.cfg.view.gatesAhead;
    const T = g.gateTime(i);
    const prevT = i === 0 ? 0 : g.gateTime(i - 1);
    const visible = i - ahead <= 0 ? 0 : g.gateTime(i - ahead);
    const last = g.stops.length > 0 ? g.stops[g.stops.length - 1] : null;
    const base = last && last.index === i - 1 ? last.end : prevT;
    const gate = g.gate(i);
    const d = this.draw(i, gate.meta.plannedQDiff, gate.meta.plannedCDiff);
    const decided = Math.max(visible, this.readFree) + d.readMs;
    this.readFree = Math.min(decided, T);
    const final: Lane = d.knows ? gate.answerLane : ((1 - gate.answerLane) as Lane);
    const interval = g.tempo.stateForGate(i).intervalMs;
    const lat = p.decideMedianMs * Math.exp(p.decideSigma * d.zDecide) * Math.pow(interval / 2000, p.decideSpeedExp);
    const tFinal = Math.floor(Math.max(decided, base + Math.max(d.motorMs, lat)));
    const cur = g.mover.target;
    const out: CpuPlan[] = [];
    if (d.waver) {
      // 迷い：読み終える前に一度動き、入れ直してから最後に決めたレーンへ
      const t1 = Math.floor(base + Math.max(d.motorMs, lat * 0.45));
      const gap = Math.floor(d.gapMs);
      if (cur === final) out.push({ t: t1, lane: (1 - final) as Lane });
      else out.push({ t: t1, lane: final }, { t: t1 + gap, lane: (1 - final) as Lane });
      out.push({ t: Math.max(tFinal, t1 + 2 * gap), lane: final });
    } else if (cur !== final) out.push({ t: tFinal, lane: final });
    return out.filter((x) => x.t >= g.now && x.t < T);
  }

  plan(g: Game): CpuPlan | null {
    const i = g.nextGate;
    if (i !== this.planned) throw new Error(`CpuBrain.plan: ゲート ${i} は計画順ではない（次は ${this.planned}）`);
    this.planned = i + 1;
    const ahead = g.cfg.view.gatesAhead;
    const T = g.gateTime(i);
    const prevT = i === 0 ? 0 : g.gateTime(i - 1);
    const visible = i - ahead <= 0 ? 0 : g.gateTime(i - ahead);
    const gate = g.gate(i);
    // 予定の難易度を使う（Q-41：骨組みのコースで照合しても同じ対戦になる）
    const d = this.draw(i, gate.meta.plannedQDiff, gate.meta.plannedCDiff);
    const decided = Math.max(visible, this.readFree) + d.readMs;
    const lane: Lane = d.knows ? gate.answerLane : ((1 - gate.answerLane) as Lane);
    const tIn = Math.floor(Math.max(decided, prevT + d.motorMs));
    this.readFree = Math.min(decided, T);
    return tIn < T ? { t: tIn, lane } : null;
  }
}

/**
 * CPU の強さを混ぜて n 人ぶん割り当てる。
 * 人数を重みに比例して配分（端数は大きい順、同じ端数は抽選）し、並び順をシャッフルする。
 * 乱数は stream 'cpu-levels'（コース・CPU の振る舞いとは別の列）。
 */
export function assignCpuLevels(n: number, mixWeights: Record<CpuLevel, number>, seed: number): CpuLevel[] {
  if (n <= 0) return [];
  const r = stream(seed, 'cpu-levels');
  const levels = CPU_LEVELS.filter((l) => (mixWeights[l] ?? 0) > 0);
  if (levels.length === 0) throw new Error('assignCpuLevels: CPU の強さの重みがすべて0');
  const total = levels.reduce((a, l) => a + mixWeights[l], 0);
  const exact = levels.map((l) => (n * mixWeights[l]) / total);
  const counts = exact.map(Math.floor);
  let rest = n - counts.reduce((a, b) => a + b, 0);
  // 端数の大きい順（同じなら抽選）に1人ずつ足す
  const order = levels.map((_, k) => ({ k, frac: exact[k] - counts[k], tie: r.next() })).sort((a, b) => b.frac - a.frac || a.tie - b.tie);
  for (let j = 0; rest > 0; j++, rest--) counts[order[j % order.length].k] += 1;
  const out: CpuLevel[] = [];
  levels.forEach((l, k) => {
    for (let c = 0; c < counts[k]; c++) out.push(l);
  });
  shuffle(out, r);
  return out;
}

/** Fisher–Yates */
export function shuffle<T>(a: T[], r: Rng): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = r.int(i + 1);
    const tmp = a[i];
    a[i] = a[j];
    a[j] = tmp;
  }
  return a;
}
