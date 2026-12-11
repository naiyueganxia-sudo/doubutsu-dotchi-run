import { defaultVersusConfig, type CpuLevel, type GameConfig, type Lane, type VersusConfig } from './config.ts';
import { CpuBrain, assignCpuLevels, shuffle, type BrainFactory, type CpuPlan, type SeatBrain } from './cpu.ts';
import { Game, type GameEvent, type GameSummary, type GateEvent, type InputRecord } from './game.ts';
import { feedUntil } from './gateFeed.ts';
import { xFromInputs } from './lane.ts';
import type { CourseFactory } from './replay.ts';
import { stream } from './rng.ts';
import { Tempo } from './tempo.ts';

/**
 * 対戦の進行（端末の中の CPU 対戦。将来のオンライン対戦では CPU を bot として差し込む）。
 *
 * - 全員が同じシード・同じコース・同じテンポ（問題・選択肢・正解位置・速度はゲート番号で決まるので全員同じ）
 * - ミス後の停止は各自のタイミング（ユーザー決定）。ゲートを通る時刻だけが人ごとにずれる
 * - 対戦の時計は1本（整数ms）。各プレイヤーの Game はこの時計で進める
 * - 進め方はイベント駆動：まだ脱落していない全員の「次のゲート時刻」「CPU の次の入力時刻」の最小の時刻まで
 *   全員を一緒に進める、をくり返す。advanceTo の刻み方（フレーム）に結果が左右されない
 *
 * 順位（指示書 C-55「最後の1人で勝利。同時脱落は確定ゲート番号、脱落時スコアの順。同点は同順位、同時優勝も可。同順位の後は繰下げ」。
 * ミス後の停止が人ごとなので脱落の時刻はずれるが、順位は時刻ではなく通過したゲート数で決める（ユーザー決定 Q-39、VERSUS_RULE_VERSION 2）：
 * 1. 通過したゲート数（脱落した人は脱落したゲートを含む = Game.nextGate）が多いほど上。先に脱落しても、先まで進んでいれば上
 * 2. 同じなら、脱落時（勝者は勝った時）のスコアが高いほど上
 * 3. どちらも同じなら vcfg.rankTie（暫定 same = 同順位。time = あとまで残った方が上）。同順位の後は人数ぶん繰り下げる（1,1,3 …）
 * 4. 最後の1人：vcfg.survivor（既定 lead = 脱落した全員より上になるまで1人で走り、上になった時点で勝利（ユーザー決定）。
 *    wins = 残った時点で勝利・1位、対戦終了（比較用））。
 *    全員が脱落したら全員を 1.〜3. で並べ、1位が勝者（同時優勝あり）
 * 脱落した時点では、まだ走っている人の最終のゲート数が分からないので、順位は対戦終了時に確定する。
 * 脱落の知らせ（out）の rank は「見込みの順位」：まだ走っている人が全員上になる場合の順位（最も悪い場合）。終了時の順位はこれと同じか上。
 * 確定した順位は end の standings・終了後の standings() / view() にある。
 * 脱落した人のスコアは脱落時点で凍結（Game が終了するので変わらない）。勝者は勝った時刻で凍結（未獲得ゲージは消滅）。
 *
 * 回答方向の秘匿：他人のレーン（今と未来の回答方向）は view() やイベントに含めない。
 * レーンや判定レーンを含む生のイベント・Game を取り出せるのは人間プレイヤー本人だけ。
 * 例外：観戦（見る人が脱落済みで、人間が全員脱落している）ときだけ laneX() で他人の横位置を返す。
 */

export type VersusStatus = 'playing' | 'over';

/** 参加者の指定 */
export interface VersusEntry {
  kind: 'human' | 'cpu';
  /** 表示名（なければ画面側で決める） */
  name?: string;
  /** 希望の動物（なし・null = おまかせ） */
  animal?: string | null;
  /** CPU の強さ（省略すると混ぜて割り当てる。テスト・sim 用に固定もできる） */
  level?: CpuLevel;
  /**
   * CPU の席の振る舞いを差し替える（ゴーストなど。src/core/ghost.ts の ghostEntry が作る）。
   * 省略すると level の CpuBrain
   */
  brain?: BrainFactory;
}

export interface VersusSetup {
  seed: number;
  /** 全員共通のゲーム設定 */
  cfg: GameConfig;
  makeCourse: CourseFactory;
  players: readonly VersusEntry[];
  vcfg?: VersusConfig;
  /** 動物の候補（ID の並び）。渡せば希望ごとに重複なしで割り当てる */
  animalPool?: readonly string[];
  dataVersion?: string;
}

export interface PlayerInfo {
  /** 席番号（0始まり、players の順） */
  id: number;
  kind: 'human' | 'cpu';
  name: string | null;
  level: CpuLevel | null;
  animal: string | null;
  /** CPU の席の振る舞いの種類（'cpu' / 'ghost-replay' / 'ghost-mimic'。人間は null） */
  bot: string | null;
}

/** run = 走っている / stop = ミス後の停止中 / out = 脱落 / won = 勝利 */
export type PlayerState = 'run' | 'stop' | 'out' | 'won';

/** 画面に出してよい情報（他人のレーン・正解方向は含まない） */
export interface PlayerView extends PlayerInfo {
  state: PlayerState;
  /** 前進位置（ゲート単位）。脱落・勝利後はその時点で止まる */
  D: number;
  /** 判定済みゲート数 */
  gates: number;
  barrier: number;
  score: number;
  combo: number;
  /** 停止中なら再開時刻 */
  stopUntil: number | null;
  /** 順位（走っている間は null。脱落した人は対戦中は見込みの順位、終了後は確定した順位） */
  rank: number | null;
  /** 脱落・勝利した時刻 */
  endedAt: number | null;
}

export interface Standing {
  id: number;
  rank: number;
  state: 'won' | 'out';
  /** 脱落した時刻（勝者は勝った時刻） */
  t: number;
  /** 判定したゲート数（脱落した人は脱落したゲートを含む） */
  gates: number;
  score: number;
}

/** 他人のゲート判定（レーン・正解レーン・移動遅延の推定を除く） */
export type PublicGateEvent = Omit<GateEvent, 'lane' | 'answerLane' | 'moveLate'>;
export type PublicGameEvent = Exclude<GameEvent, GateEvent> | PublicGateEvent;

export type VersusEvent =
  /** 人間プレイヤー本人のゲームのイベント（ソロと同じ形） */
  | { type: 'own'; player: number; ev: GameEvent }
  /** 他のプレイヤーのゲームのイベント（回答方向を除く） */
  | { type: 'other'; player: number; ev: PublicGameEvent }
  /**
   * 脱落。alive = 脱落後に残っている人数。
   * rank は見込みの順位（まだ走っている人が全員上になる場合。終了時に同じか上がる）。確定した順位は end の standings
   */
  | { type: 'out'; player: number; t: number; gates: number; score: number; rank: number; alive: number }
  /** 対戦終了（standings は確定した順位） */
  | { type: 'end'; t: number; winners: number[]; standings: Standing[] };

interface Slot {
  info: PlayerInfo;
  game: Game;
  brain: SeatBrain | null;
  /** 計画済みの入力（時刻順。次のゲートの通過時刻より前） */
  plans: CpuPlan[];
  rank: number | null;
  endedAt: number | null;
  won: boolean;
}

export class Versus {
  readonly seed: number;
  readonly cfg: GameConfig;
  readonly vcfg: VersusConfig;
  readonly tempo: Tempo;
  readonly players: readonly PlayerInfo[];
  status: VersusStatus = 'playing';
  /** 対戦の時計（整数ms） */
  now = 0;
  endedAt: number | null = null;

  private readonly slots: Slot[];
  private events: VersusEvent[] = [];
  private readonly standingsList: Standing[] = [];

  constructor(setup: VersusSetup) {
    const vcfg = setup.vcfg ?? defaultVersusConfig();
    const n = setup.players.length;
    if (n < vcfg.minPlayers || n > vcfg.maxPlayers) throw new RangeError(`Versus: 人数は ${vcfg.minPlayers}〜${vcfg.maxPlayers} 人（${n} 人）`);
    this.seed = setup.seed >>> 0;
    this.cfg = setup.cfg;
    this.vcfg = vcfg;
    // テンポ・コースは全員で1つを共有する（どちらもゲート番号だけで決まる）
    this.tempo = new Tempo(setup.cfg);
    const course = setup.makeCourse(this.seed, this.tempo, setup.cfg);

    const cpuSeats = setup.players.map((p, id) => ({ p, id })).filter((x) => x.p.kind === 'cpu');
    const mixed = assignCpuLevels(cpuSeats.length, vcfg.cpuMix, this.seed);
    const levelOf = new Map<number, CpuLevel>();
    cpuSeats.forEach((x, k) => levelOf.set(x.id, x.p.level ?? mixed[k]));
    const animals = setup.animalPool ? assignAnimals(setup.players.map((p) => p.animal ?? null), setup.animalPool, this.seed) : setup.players.map(() => null);

    this.slots = setup.players.map((p, id) => {
      const level = p.kind === 'cpu' ? levelOf.get(id)! : null;
      const game = new Game(setup.cfg, course, this.tempo, { dataVersion: setup.dataVersion });
      let brain: SeatBrain | null = null;
      if (level) brain = p.brain ? p.brain({ seed: this.seed, slot: id, level, cfg: setup.cfg, vcfg }) : new CpuBrain(level, vcfg.cpu[level], this.seed, id, vcfg.cpuStyle);
      const info: PlayerInfo = { id, kind: p.kind, name: p.name ?? null, level, animal: animals[id], bot: brain ? brain.kind : null };
      return { info, game, brain, plans: [], rank: null, endedAt: null, won: false };
    });
    this.players = this.slots.map((s) => s.info);
    for (const s of this.slots) this.replan(s);
  }

  isOver(): boolean {
    return this.status === 'over';
  }

  private alive(): Slot[] {
    return this.slots.filter((s) => s.rank === null);
  }

  /** 対戦を時刻 tMs まで進める。戻る時刻は無視。終了後は何もしない */
  advanceTo(tMs: number): void {
    if (!Number.isFinite(tMs)) throw new RangeError('Versus.advanceTo: 時刻は有限の数で指定する');
    const t = Math.floor(tMs);
    if (this.isOver() || t < this.now) return;
    while (!this.isOver()) {
      const alive = this.alive();
      let tmin = Infinity;
      for (const s of alive) {
        const e = Math.min(s.plans.length > 0 ? s.plans[0].t : Infinity, s.game.gateTime(s.game.nextGate));
        if (e < tmin) tmin = e;
      }
      if (tmin > t) break;
      this.step(alive, tmin);
    }
    if (!this.isOver()) {
      for (const s of this.alive()) {
        s.game.advanceTo(t);
        this.collect(s);
      }
      this.now = t;
    }
  }

  /** まだ脱落していない全員を時刻 tm まで進め、その時刻の CPU 入力・ゲート判定・脱落をまとめて処理する */
  private step(alive: Slot[], tm: number): void {
    const out: Slot[] = [];
    for (const s of alive) {
      const g = s.game;
      const before = g.nextGate;
      // 先に tm まで進める（tm ちょうどのゲートは入力より先に判定。tm ちょうどの入力は次のゲート向け）
      g.advanceTo(tm);
      if (!g.isOver() && g.nextGate !== before) this.replan(s);
      while (!g.isOver() && s.plans.length > 0 && s.plans[0].t === tm) g.input(s.plans.shift()!.lane, tm);
      this.collect(s);
      if (g.isOver()) out.push(s);
    }
    this.now = tm;
    if (out.length > 0) this.eliminate(out, tm);
    else if (this.vcfg.survivor !== 'wins' && this.survivorWins()) this.finish(tm);
  }

  /** CPU の席：次のゲートに向けた入力を計画する（現在時刻以上・ゲート通過時刻より前・時刻順だけ残す） */
  private replan(s: Slot): void {
    if (!s.brain) return;
    const g = s.game;
    const T = g.gateTime(g.nextGate);
    let last = g.now - 1;
    s.plans = [];
    for (const p of s.brain.planGate(g)) {
      const t = Math.max(Math.floor(p.t), g.now);
      if (!Number.isFinite(t) || t >= T || t < last) continue;
      s.plans.push({ t, lane: p.lane });
      last = t;
    }
  }

  /** 順位の比べ方：a が b より上か（通過ゲート数 → スコア → rankTie が time なら終わった時刻） */
  private better(a: Slot, b: Slot): boolean {
    const ga = a.game.nextGate;
    const gb = b.game.nextGate;
    if (ga !== gb) return ga > gb;
    if (a.game.score !== b.game.score) return a.game.score > b.game.score;
    if (this.vcfg.rankTie === 'time') return (a.endedAt ?? Infinity) > (b.endedAt ?? Infinity);
    return false;
  }

  /** 同じ時刻 tm に脱落した人たち：見込みの順位をつけて知らせる（確定は対戦終了時） */
  private eliminate(group: Slot[], tm: number): void {
    for (const s of group) {
      s.endedAt = tm;
      s.plans = [];
    }
    const aliveAfter = this.alive().length - group.length;
    // 見込みの順位 = 1 + まだ走っている人数 + すでに脱落した人（今回を含む）で上の人数
    const outs = this.slots.filter((o) => o.endedAt !== null);
    const ranked = group.map((s) => ({ s, rank: 1 + aliveAfter + outs.filter((o) => this.better(o, s)).length }));
    ranked.sort((a, b) => a.rank - b.rank || a.s.info.id - b.s.info.id);
    for (const { s, rank } of ranked) {
      s.rank = rank;
      this.standingsList.push({ id: s.info.id, rank, state: 'out', t: tm, gates: s.game.nextGate, score: s.game.score });
      this.events.push({ type: 'out', player: s.info.id, t: tm, gates: s.game.nextGate, score: s.game.score, rank, alive: aliveAfter });
    }
    if (aliveAfter === 0 || (aliveAfter === 1 && this.survivorWins())) this.finish(tm);
  }

  /** 最後の1人が勝利してよいか（survivor が wins なら常に。lead（既定・未指定も）なら脱落した全員より上のとき） */
  private survivorWins(): boolean {
    const alive = this.alive();
    if (alive.length !== 1) return false;
    if (this.vcfg.survivor === 'wins') return true;
    const w = alive[0];
    return this.slots.every((o) => o === w || this.better(w, o));
  }

  /** 対戦終了：残った人を勝者にし、全員の順位を確定する */
  private finish(tm: number): void {
    const alive = this.alive();
    for (const s of alive) {
      s.won = true;
      s.endedAt = tm;
      s.plans = [];
    }
    // 勝者（残った人）は1位。脱落した人は 勝者の人数 + 脱落した人の中で上の人数 + 1（全員脱落なら1位が勝者）
    const outs = this.slots.filter((s) => !s.won);
    for (const s of alive) s.rank = 1;
    for (const s of outs) s.rank = 1 + alive.length + outs.filter((o) => this.better(o, s)).length;
    this.standingsList.length = 0;
    for (const s of this.slots) {
      this.standingsList.push({ id: s.info.id, rank: s.rank!, state: s.won ? 'won' : 'out', t: s.endedAt!, gates: s.game.nextGate, score: s.game.score });
    }
    const winners = this.slots.filter((s) => s.rank === 1).map((s) => s.info.id);
    this.status = 'over';
    this.endedAt = tm;
    this.now = tm;
    this.events.push({ type: 'end', t: tm, winners, standings: this.standings() });
  }

  private collect(s: Slot): void {
    const evs = s.game.drainEvents();
    for (const ev of evs) {
      if (s.info.kind === 'human') this.events.push({ type: 'own', player: s.info.id, ev });
      else this.events.push({ type: 'other', player: s.info.id, ev: toPublic(ev) });
    }
  }

  /**
   * 人間プレイヤーの入力。先に対戦を t まで進める（t より前の全員の判定・脱落が先に確定する）。
   * 受け付けたら true（CPU の席・脱落後・同じレーン・対戦終了後は false）
   */
  input(player: number, lane: Lane, tMs: number): boolean {
    const s = this.slots[player];
    if (!s || s.info.kind !== 'human' || !Number.isFinite(tMs)) return false;
    let t = Math.floor(tMs);
    if (t < this.now) t = this.now;
    this.advanceTo(t);
    if (this.isOver() || s.rank !== null) return false;
    const before = s.game.nextGate;
    const ok = s.game.input(lane, t);
    this.collect(s);
    if (s.game.nextGate !== before) throw new Error('Versus.input: 入力でゲートが進んだ（内部の不整合）');
    return ok;
  }

  drainEvents(): VersusEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  /** 画面用：全員の公開情報（t は描画の時刻。省略時は対戦の時計） */
  view(t: number = this.now): PlayerView[] {
    return this.slots.map((s) => {
      const g = s.game;
      const tt = s.endedAt !== null ? Math.min(t, s.endedAt) : t;
      const st = s.rank === null ? g.stopAt(tt) : null;
      const state: PlayerState = s.won ? 'won' : s.rank !== null ? 'out' : st ? 'stop' : 'run';
      return {
        ...s.info,
        state,
        D: g.positionAt(tt),
        gates: g.nextGate,
        barrier: g.barrier,
        score: g.score,
        combo: g.combo,
        stopUntil: st ? st.end : null,
        rank: s.rank,
        endedAt: s.endedAt,
      };
    });
  }

  /** 順位（順位の昇順）。対戦中は脱落した人の見込みの順位、終了後は全員の確定した順位 */
  standings(): Standing[] {
    return [...this.standingsList].sort((a, b) => a.rank - b.rank || a.id - b.id);
  }

  /** 勝者の席番号（終了前は空、全員同時脱落の同時優勝なら複数） */
  winners(): number[] {
    return this.isOver() ? this.slots.filter((s) => s.rank === 1).map((s) => s.info.id) : [];
  }

  /** 人間プレイヤー本人の Game（自分の画面の描画用）。CPU の席には渡さない */
  ownGame(player: number): Game {
    const s = this.slots[player];
    if (!s || s.info.kind !== 'human') throw new Error(`Versus.ownGame: 席 ${player} は人間プレイヤーではない`);
    return s.game;
  }

  /**
   * 横位置 0..1（レーン）。本人か、観戦（viewer が脱落済みで、人間が全員脱落している）のときだけ返す。それ以外は null。
   * 対戦が終わった後は誰でも見られる。
   */
  laneX(viewer: number, target: number, t: number = this.now): number | null {
    const v = this.slots[viewer];
    const s = this.slots[target];
    if (!v || !s) return null;
    const spectating = this.isOver() || (v.rank !== null && this.slots.every((x) => x.info.kind !== 'human' || x.rank !== null));
    if (viewer !== target && !spectating) return null;
    const tt = s.endedAt !== null ? Math.min(t, s.endedAt) : t;
    return xFromInputs(this.cfg, s.game.inputs, tt);
  }

  /**
   * 【サーバー（判定の正本）専用】席の受け付けた入力の列（人・CPU・ゴーストのどの席も。時刻順、記録時刻は整数ms）。
   * 対戦の時計（now）までに実際に入った入力だけを含む（CPU・ゴーストのまだ入れていない計画は含まない）。
   * 返すのは増えていく生の配列（読み取り専用）。差分を送るなら呼ぶ側で長さを覚えておけばよい。
   * 呼んでも対戦の進行・乱数・再生の一致には影響しない。
   * 回答方向を含むので、対戦中に他のプレイヤーへそのまま送らないこと（観戦は遅らせて見せる。O-07b）。
   */
  seatInputs(player: number): readonly InputRecord[] {
    const s = this.slots[player];
    if (!s) throw new RangeError(`Versus.seatInputs: 席 ${player} はない`);
    return s.game.inputs;
  }

  /**
   * 【サーバー（判定の正本）専用】席の本当の横位置 0..1（時刻 t）。人・CPU・ゴーストのどの席も、
   * 受け付けた入力（seatInputs）からレーンの動きをたどり直すので、過去の時刻も正しい（迷って戻る動きも出る）。
   * 脱落・勝利した席は、その時刻で止まる。t が now より後なら、それ以降の入力はないものとした位置になる。
   * 回答方向を含むので、対戦中に他のプレイヤーへ見せるときは遅らせること（laneX と違い、見る人の制限をしない）。
   */
  seatX(player: number, t: number = this.now): number {
    const s = this.slots[player];
    if (!s) throw new RangeError(`Versus.seatX: 席 ${player} はない`);
    if (!Number.isFinite(t)) throw new RangeError('Versus.seatX: 時刻は有限の数で指定する');
    const tt = s.endedAt !== null ? Math.min(t, s.endedAt) : t;
    return xFromInputs(this.cfg, s.game.inputs, tt);
  }

  /**
   * Q-46 ⑤：時刻 t までにその席の人へ届けておくべき最後のゲート番号（gateFeed.ts の feedUntil を、その席の Game で）。
   * lead は見え始めより何ゲート早く送るか（オンライン側の仮値）。脱落した席でもそのまま計算する（送るかは呼ぶ側で決める）
   */
  feedUntil(player: number, t: number, lead: number): number {
    const s = this.slots[player];
    if (!s) throw new RangeError(`Versus.feedUntil: 席 ${player} はない`);
    return feedUntil(s.game, t, lead);
  }

  /** 人間プレイヤーの操作記録（再生用） */
  humanInputs(): { player: number; inputs: readonly InputRecord[] }[] {
    return this.slots.filter((s) => s.info.kind === 'human').map((s) => ({ player: s.info.id, inputs: s.game.inputs }));
  }

  /** 結果画面・記録用：全員のゲーム結果 */
  summaries(): { player: number; summary: GameSummary }[] {
    return this.slots.map((s) => ({ player: s.info.id, summary: s.game.summary() }));
  }
}

function toPublic(ev: GameEvent): PublicGameEvent {
  if (ev.type !== 'gate') return ev;
  const { lane: _l, answerLane: _a, moveLate: _m, ...rest } = ev;
  return rest;
}

/**
 * 動物の割り当て（指示書：希望ごとに抽選して重複なし、残りのプレイヤーに未使用の動物をランダム）。
 * 乱数は stream 'animals'（見た目用。コース・CPU とは別の列）。
 * 1. 候補の並び順に、その動物を希望した人の中から1人を抽選して割り当てる
 * 2. 希望なし・候補にない希望・抽選に外れた人に、未使用の動物をシャッフルして席番号順に割り当てる
 */
export function assignAnimals(wishes: readonly (string | null)[], pool: readonly string[], seed: number): string[] {
  const uniq = [...new Set(pool)];
  if (wishes.length > uniq.length) throw new RangeError(`assignAnimals: 人数 ${wishes.length} が動物の種類 ${uniq.length} より多い`);
  const r = stream(seed, 'animals');
  const out: (string | null)[] = wishes.map(() => null);
  for (const a of uniq) {
    const who = wishes.map((w, i) => (w === a ? i : -1)).filter((i) => i >= 0);
    if (who.length > 0) out[who[r.int(who.length)]] = a;
  }
  const used = new Set(out.filter((x): x is string => x !== null));
  const rest = shuffle(
    uniq.filter((a) => !used.has(a)),
    r,
  );
  let k = 0;
  return out.map((x) => x ?? rest[k++]);
}

/**
 * 対戦の再生：同じ設定と人間の操作記録から対戦を最初から再現する。
 * CPU の入力はシードから決まるので記録しない。limitMs まで進めても終わらなければ途中で止める。
 */
export function replayVersus(setup: VersusSetup, logs: readonly { player: number; inputs: readonly InputRecord[] }[], limitMs: number): Versus {
  const v = new Versus(setup);
  const all = logs.flatMap((l) => l.inputs.map((p) => ({ player: l.player, t: p.t, lane: p.lane })));
  all.sort((a, b) => a.t - b.t || a.player - b.player);
  for (const p of all) {
    if (v.isOver() || p.t > limitMs) break;
    v.input(p.player, p.lane, p.t);
  }
  v.advanceTo(limitMs);
  return v;
}
