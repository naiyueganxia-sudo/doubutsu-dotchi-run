import { RULE_VERSION, type GameConfig, type JudgeMode, type Lane, type LevelUpKind } from './config.ts';
import { isStreamedCourse } from './gateFeed.ts';
import { LaneMover } from './lane.ts';
import { RewardGauge, type RewardKind } from './reward.ts';
import type { Tempo } from './tempo.ts';
import type { CourseSource, GateContent, RepKind } from './types.ts';

/**
 * ゲーム本体（DOM 非依存・決定的）。docs/00_hub_plan.md 5章の細部に従う。
 *
 * - 時刻はすべて整数ミリ秒。入力時刻は切り捨て、現在時刻より前なら現在時刻に寄せる
 * - advanceTo(t) は通過時刻 T ≤ t のゲートを順に判定する
 * - input(lane, t) は先に advanceTo(t) してから移動に反映する
 *   → 時刻 T のゲート判定は T 未満の入力だけを反映し、T ちょうどの入力は次のゲート扱い
 * - ゲート通過時の処理順：①判定 ②得点 ③バリア／報酬ゲージ ④終了判定 ⑤レベル上昇の通知 ⑥ミス後の停止
 * - ミス後の停止（cfg.recovery.pauseMs > 0、バリアが残るミスのみ）：ゲート通過時刻 T から pauseMs のあいだ
 *   前進位置を止め、以降のゲート時刻をすべて pauseMs 後ろにずらす。止まっている間もレーン入力は受け付ける
 *   （レーン移動は前進と独立なので、再開時には最後に入力したレーンにいる）。速度・レベル・得点は変えない
 * - 1ゲートにつき判定・報酬は1回だけ（nextGate は単調に増える）
 *
 * フレーム刻みに依存しない：入力の受付と判定だけが状態を変え、どちらも整数時刻で順序が決まる。
 */

export type GameStatus = 'playing' | 'over';

/** 受け付けた入力（操作記録・再生用） */
export interface InputRecord {
  /** ゲーム時刻（整数ms） */
  t: number;
  lane: Lane;
}

export interface GateEvent {
  type: 'gate';
  index: number;
  t: number;
  correct: boolean;
  /** 判定に使われたレーン */
  lane: Lane;
  answerLane: Lane;
  /** この正解の得点（不正解は0。ボーナスは含まない） */
  points: number;
  barrier: number;
  /** 演出用の連続正解数（得点に影響しない） */
  combo: number;
  /** 移動遅延ミスの推定（B方式で目標レーンは正解だったが判定時に届いていなかった） */
  moveLate: boolean;
}

export interface RewardEvent {
  type: 'reward';
  index: number;
  t: number;
  kind: RewardKind;
  /** ボーナス点（回復なら0） */
  bonus: number;
  /** 何回目の獲得か（1始まり） */
  nth: number;
  barrier: number;
  /** 次の必要正解数 */
  nextRequired: number;
}

export interface LevelUpEvent {
  type: 'levelUp';
  /** 通過したゲート（このゲートの次からレベルが上がる） */
  index: number;
  t: number;
  level: number;
  /** 上がった種類（上限で何も上がらなかったときは null） */
  raised: LevelUpKind | null;
  intervalMs: number;
  q: number;
  c: number;
}

export interface OverEvent {
  type: 'over';
  /** バリアが0になったゲート */
  index: number;
  t: number;
  score: number;
  /** 判定したゲート数（終了ゲートを含む） */
  gates: number;
  /** 終了時に消滅した未獲得ゲージ（得点には加えない） */
  unclaimed: { count: number; sum: number };
}

/** ミス後の停止の始まり（画面のカウント表示用） */
export interface StopStartEvent {
  type: 'stopStart';
  /** ミスしたゲート */
  index: number;
  /** 停止の開始時刻（＝そのゲートの通過時刻） */
  t: number;
  /** 再開時刻（この時刻から前進を再開する） */
  until: number;
  ms: number;
}

/** ミス後の停止の終わり（前進を再開した） */
export interface StopEndEvent {
  type: 'stopEnd';
  index: number;
  /** 再開時刻 */
  t: number;
}

export type GameEvent = GateEvent | RewardEvent | LevelUpEvent | OverEvent | StopStartEvent | StopEndEvent;

/** ミス後の停止1回ぶん。[start, end) のあいだ前進位置は index のまま */
export interface RecoveryStop {
  /** ミスしたゲート */
  index: number;
  start: number;
  end: number;
}

/** 1ゲートごとの統計（00_hub_plan 5.5） */
export interface GateStat {
  index: number;
  questionId: string;
  distractorId: string;
  rule: string;
  label: string;
  genre: string;
  qRep: RepKind;
  aRep: RepKind;
  /** 実際に出た難易度 */
  qDiff: number;
  cDiff: number;
  /** 予定の難易度（得点はこちらで数える。Q-41） */
  plannedQDiff: number;
  plannedCDiff: number;
  /** 左右配置 [左, 右] */
  choices: readonly [string, string];
  answerLane: Lane;
  /** 判定レーン */
  judgedLane: Lane;
  /** 判定時点の目標レーン（最後に入力したレーン） */
  targetLane: Lane;
  correct: boolean;
  points: number;
  level: number;
  /** このゲートの通過間隔（速度） */
  intervalMs: number;
  judgeMode: JudgeMode;
  thresholdB: number;
  /** ゲート通過時刻 */
  gateT: number;
  /** 判定に反映された最後の入力の時刻（なければ null） */
  lastInputT: number | null;
  dataVersion: string;
  moveLate: boolean;
  /** このゲートのミスで始まった停止の長さ（ms。停止しなければ0） */
  stopMs: number;
}

export interface GameOptions {
  /** 問題データの版（統計と結果に記録するだけ） */
  dataVersion?: string;
}

export interface GameSummary {
  ruleVersion: number;
  dataVersion: string;
  judgeMode: JudgeMode;
  thresholdB: number;
  status: GameStatus;
  /** 最後に進めた時刻（終了していれば終了ゲートの時刻） */
  timeMs: number;
  gates: number;
  correct: number;
  miss: number;
  score: number;
  normalScore: number;
  bonusScore: number;
  barrier: number;
  rewards: { total: number; recover: number; bonus: number };
  level: number;
  maxCombo: number;
  moveLateMisses: number;
  inputs: number;
  unclaimed: { count: number; sum: number };
  /** ミス後の停止の回数と合計時間（timeMs に含まれる） */
  stops: number;
  stoppedMs: number;
}

export class Game {
  readonly cfg: GameConfig;
  readonly course: CourseSource;
  readonly tempo: Tempo;
  readonly mover: LaneMover;
  readonly gauge: RewardGauge;
  readonly dataVersion: string;
  /** ミス後の停止の長さ（ms、0 = 停止しない）。設定に recovery がなければ 0（ルール版1と同じ動き） */
  readonly stopMs: number;

  status: GameStatus = 'playing';
  /** 現在のゲーム時刻（整数ms） */
  now = 0;
  /** 次に判定するゲート番号＝判定済みゲート数 */
  nextGate = 0;
  barrier: number;
  normalScore = 0;
  bonusScore = 0;
  correct = 0;
  miss = 0;
  /** 演出用（得点に影響しない） */
  combo = 0;
  maxCombo = 0;
  moveLateMisses = 0;
  /** 終了ゲートの番号（終了していなければ null） */
  overGate: number | null = null;

  /** 受け付けた入力の記録 */
  readonly inputs: InputRecord[] = [];
  /** 1ゲートごとの統計 */
  readonly stats: GateStat[] = [];
  /** ミス後の停止（起きた順＝ゲート番号順） */
  readonly stops: RecoveryStop[] = [];

  private events: GameEvent[] = [];
  /** 停止を含まないゲート時刻 */
  private readonly times: number[] = [];
  /** stopCum[k] = 最初の k 回の停止の合計時間 */
  private readonly stopCum: number[] = [0];
  /** 再開イベントをまだ出していない停止 */
  private openStop: RecoveryStop | null = null;
  private lastInputT: number | null = null;
  /** 届いた分だけで進むコースのときの has（普通のコースは null＝いつも届いている） */
  private readonly hasFn: ((i: number) => boolean) | null;
  /** 届いていないゲートを待っているあいだに受け付けた入力（まだレーンの動きに入れていない。時刻順） */
  private readonly pending: InputRecord[] = [];
  /** 届くのを待っているゲートの番号（待っていなければ null） */
  waitingGate: number | null = null;

  constructor(cfg: GameConfig, course: CourseSource, tempo: Tempo, opts: GameOptions = {}) {
    this.cfg = cfg;
    this.course = course;
    this.tempo = tempo;
    this.dataVersion = opts.dataVersion ?? '';
    this.mover = new LaneMover(cfg.initialLane, cfg.moveMs, cfg.judge.thresholdB);
    this.gauge = new RewardGauge(cfg.reward);
    this.barrier = cfg.barrier.initial;
    const ps = cfg.recovery?.pauseMs;
    this.stopMs = typeof ps === 'number' && Number.isFinite(ps) && ps > 0 ? Math.floor(ps) : 0;
    this.hasFn = isStreamedCourse(course) ? (i) => course.has(i) : null;
  }

  /** ゲート i の中身があるか（普通のコースはいつも true。GateFeed は届いていれば true） */
  hasGate(i: number): boolean {
    return this.hasFn === null || this.hasFn(i);
  }

  /** 描画用の時刻：届くのを待っているあいだは、そのゲートの時刻で止める（走る位置が待っているゲートの手前で止まって見える） */
  heldTime(t: number): number {
    return this.waitingGate === null ? t : Math.min(t, this.gateTime(this.waitingGate));
  }

  get score(): number {
    return this.normalScore + this.bonusScore;
  }

  /** 今向かっている（終了後は終了した）ゲートのレベル */
  get level(): number {
    return this.tempo.levelOfGate(this.status === 'over' ? Math.max(0, this.nextGate - 1) : this.nextGate);
  }

  /** 終了したか（メソッド呼び出し後も型の絞り込みが残らないよう関数にしている） */
  isOver(): boolean {
    return this.status === 'over';
  }

  /** ゲート i の中身（描画用の取り出し口）。届いた分だけのコース（GateFeed）で、まだ届いていなければ GateNotReadyError */
  gate(i: number): GateContent {
    return this.course.get(i);
  }

  /**
   * ゲート i の通過時刻（整数ms）。
   * T[0] = round(leadInGates × 通過間隔(レベル0))、T[i] = T[i-1] + 通過間隔(ゲート i のレベル) + (ゲート i-1 で止まった時間)
   * まだ判定していないゲートは「この先ミスで止まらなければ」の予定時刻（ミスで止まると後ろにずれる）。
   */
  gateTime(i: number): number {
    return this.baseTime(i) + this.stoppedBefore(i);
  }

  /** 停止を含まないゲート時刻 */
  private baseTime(i: number): number {
    const ts = this.times;
    if (ts.length === 0) ts.push(Math.round(this.cfg.leadInGates * this.tempo.stateForGate(0).intervalMs));
    while (ts.length <= i) {
      const k = ts.length;
      ts.push(ts[k - 1] + this.tempo.stateForGate(k).intervalMs);
    }
    return ts[i];
  }

  /** ゲート i より前のゲートで止まった時間の合計 */
  private stoppedBefore(i: number): number {
    const st = this.stops;
    // index < i の停止の数（停止はゲート番号順なので二分探索）
    let lo = 0;
    let hi = st.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (st[mid].index < i) lo = mid + 1;
      else hi = mid;
    }
    return this.stopCum[lo];
  }

  /** 時刻 t に停止中ならその停止（start ≤ t < end）。画面のカウント表示用 */
  stopAt(t: number = this.now): RecoveryStop | null {
    const s = this.stops[this.stops.length - 1];
    return s && s.start <= t && t < s.end ? s : null;
  }

  /**
   * 時刻 t の前進位置（ゲート単位）。ゲート i は位置 i にある。
   * T[i-1]〜T[i] の間は i-1 → i を線形補間。最初のゲートより前はレベル0の速さで負の位置。
   */
  positionAt(t: number): number {
    const t0 = this.gateTime(0);
    if (t <= t0) return (t - t0) / this.tempo.stateForGate(0).intervalMs;
    // 二分探索の上限を広げる
    let hi = Math.max(1, this.times.length - 1);
    while (this.gateTime(hi) < t) hi *= 2;
    let lo = 0; // gateTime(lo) < t ≤ gateTime(hi)
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.gateTime(mid) < t) lo = mid;
      else hi = mid;
    }
    // ゲート lo で止まっていたら、その間は位置 lo のまま
    const a = this.gateTime(lo) + this.stoppedAt(lo);
    if (t <= a) return lo;
    const b = this.gateTime(hi);
    return lo + (t - a) / (b - a);
  }

  /** ゲート i で止まった時間（止まっていなければ0） */
  private stoppedAt(i: number): number {
    return this.stoppedBefore(i + 1) - this.stoppedBefore(i);
  }

  /**
   * 時刻 tMs まで進め、通過時刻 T ≤ t のゲートを判定する。
   * 時刻が戻る呼び出しは無視。終了後は何もしない。
   * 届いた分だけで進むコース（GateFeed）で次のゲートがまだなら、その判定の手前で待つ（now ＝ min(t, そのゲートの時刻 − 1)、waitingGate にその番号）。
   * 届いたあとにまた呼べば、待っているあいだの入力をレーンの動きに入れながら、本来の時刻で続きを判定する。
   */
  advanceTo(tMs: number): void {
    if (this.status === 'over') return;
    if (!Number.isFinite(tMs)) throw new RangeError('advanceTo: 時刻は有限の数で指定する');
    const t = Math.floor(tMs);
    if (t < this.now) return;
    // 待っているあいだの入力を、時刻順に（その時刻までの判定のあとで）レーンの動きに入れる
    while (this.pending.length > 0) {
      const p = this.pending[0];
      if (p.t > t) break;
      if (!this.step(p.t) || this.isOver()) return;
      this.pending.shift();
      this.mover.input(p.lane, p.t);
      this.lastInputT = p.t;
    }
    if (this.isOver()) return;
    this.step(t);
  }

  /** 時刻 t まで進める。届いていないゲートで止まったら false（終了したら true） */
  private step(t: number): boolean {
    while (!this.isOver()) {
      const s = this.openStop;
      if (s && s.end <= t) {
        // 再開は次のゲートより必ず前（次のゲート時刻 = 再開時刻 + 通過間隔）
        this.openStop = null;
        this.events.push({ type: 'stopEnd', index: s.index, t: s.end });
        continue;
      }
      const T = this.gateTime(this.nextGate);
      if (T > t) break;
      if (!this.hasGate(this.nextGate)) {
        this.waitingGate = this.nextGate;
        this.now = Math.max(this.now, T - 1);
        return false;
      }
      this.waitingGate = null;
      this.judge(this.nextGate);
    }
    if (this.isOver()) {
      this.endCleanup();
      return true;
    }
    this.waitingGate = null;
    this.now = t;
    return true;
  }

  /** 終了したら、終了の時刻以後に受け付けていた入力（待っているあいだに入れたもの）を取り除く。全部届いていたときと同じ記録にする */
  private endCleanup(): void {
    this.waitingGate = null;
    if (this.pending.length === 0) return;
    this.pending.length = 0;
    const T = this.overGate !== null ? this.stats[this.overGate].gateT : this.now;
    while (this.inputs.length > 0 && this.inputs[this.inputs.length - 1].t >= T) this.inputs.pop();
  }

  /**
   * レーン指定の入力。受け付けたら true（同じレーンへの入力・終了後は false）。
   * 受け付けた入力だけ inputs に記録する（記録時刻は寄せた後の整数ms）。
   * 届いていないゲートを待っているあいだの入力（そのゲートの時刻以後）は、受け付けて記録し、ゲートが届いて判定が進んだときにレーンの動きに入れる。
   * 同じレーンかどうかは入力の列だけで決まる（判定に依存しない）ので、ここで決められる。待っていたゲートで終わったら、その入力は記録から消える
   */
  input(lane: Lane, tMs: number): boolean {
    if (this.status === 'over' || !Number.isFinite(tMs)) return false;
    let t = Math.floor(tMs);
    if (t < this.now) t = this.now;
    const last = this.pending.length > 0 ? this.pending[this.pending.length - 1] : null;
    if (last && t < last.t) t = last.t;
    this.advanceTo(t);
    if (this.isOver()) return false;
    if (this.pending.length > 0 || this.now < t) {
      const target = this.pending.length > 0 ? this.pending[this.pending.length - 1].lane : this.mover.target;
      if (lane === target) return false;
      this.pending.push({ t, lane });
      this.inputs.push({ t, lane });
      return true;
    }
    if (!this.mover.input(lane, t)) return false;
    this.inputs.push({ t, lane });
    this.lastInputT = t;
    return true;
  }

  /** たまったイベントを取り出す */
  drainEvents(): GameEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  private judge(i: number): void {
    if (i !== this.nextGate) throw new Error(`judge: ゲート ${i} は判定順ではない（次は ${this.nextGate}）`);
    this.nextGate = i + 1;
    const T = this.gateTime(i);
    this.now = T;
    const g = this.course.get(i);
    const st = this.tempo.stateForGate(i);
    const mode = this.cfg.judge.mode;

    // ① 判定（T ちょうどの入力はまだ反映されていない）
    const target = this.mover.target;
    const lane = this.mover.judgeAt(T, mode);
    const correct = lane === g.answerLane;
    const moveLate = !correct && mode === 'B' && target === g.answerLane;

    // ② 得点
    let points = 0;
    if (correct) {
      points = this.pointsFor(g, st);
      this.normalScore += points;
      this.correct += 1;
      this.combo += 1;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    } else {
      this.miss += 1;
      this.combo = 0;
      if (moveLate) this.moveLateMisses += 1;
    }

    // ③ バリア／報酬ゲージ
    let reward: RewardEvent | null = null;
    if (correct) {
      const r = this.gauge.addCorrect(points, this.barrier >= this.cfg.barrier.max);
      if (r) {
        if (r.kind === 'recover') this.barrier = Math.min(this.cfg.barrier.max, this.barrier + 1);
        else this.bonusScore += r.bonus;
        reward = { type: 'reward', index: i, t: T, kind: r.kind, bonus: r.bonus, nth: r.nth, barrier: this.barrier, nextRequired: this.gauge.required };
      }
    } else {
      this.barrier -= 1;
    }
    const stopMs = !correct && this.barrier > 0 ? this.stopMs : 0;

    this.stats.push({
      index: i,
      questionId: g.meta.questionId,
      distractorId: g.meta.distractorId,
      rule: g.meta.rule,
      label: g.label,
      genre: g.meta.genre,
      qRep: g.meta.qRep,
      aRep: g.meta.aRep,
      qDiff: g.meta.qDiff,
      cDiff: g.meta.cDiff,
      plannedQDiff: g.meta.plannedQDiff,
      plannedCDiff: g.meta.plannedCDiff,
      choices: g.choices,
      answerLane: g.answerLane,
      judgedLane: lane,
      targetLane: target,
      correct,
      points,
      level: st.level,
      intervalMs: st.intervalMs,
      judgeMode: mode,
      thresholdB: this.cfg.judge.thresholdB,
      gateT: T,
      lastInputT: this.lastInputT,
      dataVersion: this.dataVersion,
      moveLate,
      stopMs,
    });
    this.events.push({ type: 'gate', index: i, t: T, correct, lane, answerLane: g.answerLane, points, barrier: this.barrier, combo: this.combo, moveLate });
    if (reward) this.events.push(reward);

    // ④ 終了判定（バリアが0になったゲートで終了。以降の処理は行わない）
    if (this.barrier <= 0) {
      this.status = 'over';
      this.overGate = i;
      this.events.push({ type: 'over', index: i, t: T, score: this.score, gates: this.nextGate, unclaimed: { count: this.gauge.count, sum: this.gauge.sum } });
      return;
    }

    // ⑤ レベル上昇の通知（次のゲートからレベルが上がる）
    if (this.tempo.levelOfGate(i + 1) > st.level) {
      const ns = this.tempo.stateForGate(i + 1);
      this.events.push({ type: 'levelUp', index: i, t: T, level: ns.level, raised: ns.raised, intervalMs: ns.intervalMs, q: ns.q, c: ns.c });
    }

    // ⑥ ミス後の停止（以降のゲート時刻が stopMs 後ろにずれる）
    if (stopMs > 0) {
      const s: RecoveryStop = { index: i, start: T, end: T + stopMs };
      this.stops.push(s);
      this.stopCum.push(this.stopCum[this.stopCum.length - 1] + stopMs);
      this.openStop = s;
      this.events.push({ type: 'stopStart', index: i, t: T, until: s.end, ms: stopMs });
    }
  }

  /** 正解点 = floor(基礎点 × 速度倍率100 × 難易度倍率100 ÷ 10000)（00_hub_plan 5.3） */
  pointsFor(g: GateContent, st: ReturnType<Tempo['stateForGate']>): number {
    // 予定の難易度で数える（Q-41「軽い検証」：問題を作らない骨組みのコースでも同じ得点になる）
    return Math.floor((this.cfg.score.base * this.tempo.speedMult100(st) * this.diffMult100(g.meta.plannedQDiff, g.meta.plannedCDiff)) / 10000);
  }

  /** 難易度倍率（100倍）= 100 + round(100wQ)×(qDiff−1) + round(100wC)×(cDiff−1) */
  diffMult100(qDiff: number, cDiff: number): number {
    const s = this.cfg.score;
    return 100 + Math.round(100 * s.diffWeightQ) * (qDiff - 1) + Math.round(100 * s.diffWeightC) * (cDiff - 1);
  }

  summary(): GameSummary {
    return {
      ruleVersion: RULE_VERSION,
      dataVersion: this.dataVersion,
      judgeMode: this.cfg.judge.mode,
      thresholdB: this.cfg.judge.thresholdB,
      status: this.status,
      timeMs: this.now,
      gates: this.nextGate,
      correct: this.correct,
      miss: this.miss,
      score: this.score,
      normalScore: this.normalScore,
      bonusScore: this.bonusScore,
      barrier: this.barrier,
      rewards: { total: this.gauge.got, recover: this.gauge.recovered, bonus: this.gauge.bonusTimes },
      level: this.level,
      maxCombo: this.maxCombo,
      moveLateMisses: this.moveLateMisses,
      inputs: this.inputs.length,
      unclaimed: { count: this.gauge.count, sum: this.gauge.sum },
      stops: this.stops.length,
      stoppedMs: this.stopCum[this.stopCum.length - 1],
    };
  }
}
