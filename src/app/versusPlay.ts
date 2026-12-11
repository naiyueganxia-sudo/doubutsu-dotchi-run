import { CPU_LEVEL_LABEL, defaultVersusConfig, type CpuLevel, type Lane, type VersusConfig } from '../core/config.ts';
import type { Game, GameEvent } from '../core/game.ts';
import { DEFAULT_REPLAY_LIMIT_MS } from '../core/replay.ts';
import { Versus, type PlayerInfo, type PlayerView, type Standing, type VersusEntry, type VersusEvent } from '../core/versus.ts';
import type { CourseGenerator } from '../course/index.ts';
import { ANIMAL_IDS, animalName, type AnimalId } from '../render/animals.ts';
import { GameClock } from './clock.ts';
import type { PauseRecord } from './play.ts';
import { GHOST_NAME_PREFIX, ghostName } from './ghostPlay.ts';
import { DATA_VERSION_STR, type RunSpec } from './run.ts';
import { clampPlayers, type VersusRuleSettings } from './settings.ts';

/**
 * CPU 対戦の1回の進行（DOM 非依存。ソロの PlaySession と同じ形で app.ts から使う）。
 * - 時刻は対戦の時計（全員共通）。人間の入力は Versus.input、フレームごとに Versus.advanceTo
 * - 自分のイベント（type 'own'）はソロと同じ GameEvent として返す。それ以外（他人・脱落・終了）は others にためる
 * - 自分が脱落しても対戦が終わるまで時計は進む（観戦）。running は「対戦が続いている」
 * - 他人の回答方向（レーン）は Versus が出さない。観戦中だけ laneX で横位置が分かる（コアの仕様）
 */

export { VERSUS_MIN, VERSUS_MAX, DEFAULT_VERSUS_PLAYERS, clampPlayers } from './settings.ts';

/** 自分の席（いつも 0 番） */
export const ME = 0;

/**
 * 対戦を組み立てる。コースは開始前の確認（prepareRun）で作ったものを全員で共有する（同じシード・同じ設定なので同じもの）。
 * 動物は自分の希望（おまかせなら null）＋ CPU は重複なしでコアが割り当てる。
 * ghosts（ゴーストの席。ghostPlay.ts の ghostSeats）を渡すと、相手の先頭から入れて、残りを普通の CPU で埋める
 */
export function buildVersus(spec: RunSpec, course: CourseGenerator, players: number, wish: AnimalId | null, ghosts: readonly VersusEntry[] = [], vcfg?: VersusConfig): Versus {
  const n = clampPlayers(players);
  const g = ghosts.slice(0, n - 1);
  return new Versus({
    seed: spec.seed,
    cfg: spec.cfg,
    makeCourse: () => course,
    players: [{ kind: 'human', animal: wish }, ...g, ...Array.from({ length: n - 1 - g.length }, () => ({ kind: 'cpu' as const }))],
    animalPool: ANIMAL_IDS,
    dataVersion: DATA_VERSION_STR,
    vcfg,
  });
}

/** 開発者画面の順位のルール（settings.versusRule）を当てた VersusConfig（null の項目はコアの既定） */
export function versusRuleConfig(r: VersusRuleSettings): VersusConfig {
  const c = defaultVersusConfig();
  if (r.rankTie) c.rankTie = r.rankTie;
  if (r.survivor) c.survivor = r.survivor;
  // CPU の動き（Q-44 の 24）：開発者画面の値（書いた項目だけ）
  if (r.cpuStyle) c.cpuStyle = r.cpuStyle;
  for (const lv of Object.keys(r.cpu ?? {}) as CpuLevel[]) {
    if (c.cpu[lv]) c.cpu[lv] = { ...c.cpu[lv], ...r.cpu![lv] };
  }
  return c;
}

/**
 * 順位の文字。脱落した時点の順位は見込み（まだ走っている人が全員上になった場合の、いちばん悪い順位。VERSUS_RULE_VERSION 2）なので、
 * 確定前は「N位以内」（ユーザー決定 2026-12-08「『N位以内』と出す」。文言は仮）。確定したら「N位」
 */
export function rankLabel(rank: number, final: boolean): string {
  return final ? `${rank}位` : `${rank}位以内`;
}

/**
 * 画面の順位が確定しているか：対戦が終わり、遅らせた観戦も終わりに追いついている
 * （遅らせた様子の順位は脱落の知らせの見込みの順位のままなので、追いつくまでは確定前として出す）
 */
export function ranksFinal(v: Pick<VersusViewLike, 'isOver' | 'lagging'>): boolean {
  return v.isOver() && v.lagging !== true;
}

/**
 * 最後の1人が1位になるまでの残りゲート数（survivor 'lead'：脱落した全員より上になるまで走る。ユーザー決定 2026-12-08）。
 * 走っている人がちょうど1人・脱落した人がいて・対戦が続いているときだけ。それ以外は null（'wins' なら最後の1人になった時点で終わるので出ない）。
 * 残り = 脱落した人の最多の通過ゲート数 ＋ 1 − 今の通過ゲート数（同じゲート数ならスコアで上回れば1位なので、それより早く決まることがある）
 */
export function leadGatesLeft(view: readonly PlayerView[]): { id: number; left: number } | null {
  const alive = view.filter((p) => p.state === 'run' || p.state === 'stop');
  const outs = view.filter((p) => p.state === 'out');
  if (alive.length !== 1 || outs.length === 0 || view.some((p) => p.state === 'won')) return null;
  const top = Math.max(...outs.map((p) => p.gates));
  const left = top + 1 - alive[0]!.gates;
  return left >= 1 ? { id: alive[0]!.id, left } : null;
}

/** ゴースト（ランキングの記録から作った bot）の席か。記録が使えず普通の CPU で代用した席も、表示名（ランキング◯位）で分かる */
export function isGhost(p: Pick<PlayerInfo, 'bot' | 'name'>): boolean {
  return (p.bot !== null && p.bot.startsWith('ghost')) || (p.name ?? '').startsWith(GHOST_NAME_PREFIX);
}

/**
 * 画面に出す名前。自分は「あなた」、ほかの人（オンラインのともだち）・CPU は動物の名前、ゴーストは「◯◯のゴースト」。
 * me は自分の席（CPU 対戦は 0、オンラインは session.me）。
 * reveal=false（対戦中の見せ方が「人と同じ」：settings.ghostLook）なら、ゴースト・CPU も人と同じく動物の名前だけ。結果画面はいつも reveal=true
 */
export function playerName(p: Pick<PlayerInfo, 'id' | 'kind' | 'animal' | 'bot' | 'name'>, me: number = ME, reveal = true): string {
  if (p.id === me) return 'あなた';
  const a = p.animal ? animalName(p.animal as AnimalId) : p.kind === 'cpu' && reveal ? `CPU ${p.id}` : `プレイヤー ${p.id}`;
  return reveal && isGhost(p) ? `${a}のゴースト` : a;
}

/** 名前の下の小さな説明（結果画面・観戦のバー）：CPU の強さ・ゴーストの元の順位。reveal=false なら出さない */
export function playerSub(p: Pick<PlayerInfo, 'kind' | 'level' | 'bot' | 'name'>, reveal = true): string {
  if (p.kind !== 'cpu' || !reveal) return '';
  if (isGhost(p)) {
    const from = p.name ?? 'ランキング';
    if (p.bot === 'ghost-replay') return `${from}の記録をそのまま再生`;
    if (p.bot === 'ghost-mimic') return `${from}の記録のまね`;
    // サーバーが明かした席の中身（SeatTag）から作ったゴースト：方式までは届かない
    if (p.level === null) return `${from}の記録`;
    return `${from}（記録が使えず CPU・${p.level ? CPU_LEVEL_LABEL[p.level] : ''}）`;
  }
  return p.level ? `CPU・${CPU_LEVEL_LABEL[p.level]}` : 'CPU';
}

/** 観戦で見る相手を選ぶ。dir = 0（最初の1人：いちばん先を走っている人）／ -1・+1（席の順にとなりの人） */
export function spectateTarget(view: readonly PlayerView[], current: number | null, dir: -1 | 0 | 1): number | null {
  const alive = view.filter((p) => p.state === 'run' || p.state === 'stop');
  if (alive.length === 0) return current;
  if (dir === 0 || current === null) {
    if (current !== null && alive.some((p) => p.id === current)) return current;
    return [...alive].sort((a, b) => b.D - a.D || a.id - b.id)[0]!.id;
  }
  const ids = alive.map((p) => p.id);
  const i = ids.indexOf(current);
  if (i < 0) return ids[0]!;
  return ids[(i + dir + ids.length) % ids.length]!;
}

/** 席の中身（オンライン担当の SeatTag と同じ形。ランクマッチで伏せていた席を、サーバーが明かすときに届く） */
export interface SeatTagLike {
  seat: number;
  kind: 'human' | 'ghost' | 'cpu';
  rank: number | null;
  level: CpuLevel | null;
}

/**
 * 明かされた席の中身（tags）で、足りない分を補う（playerName・playerSub・isGhost がそのまま使える形）。
 * - 伏せて届いた席（kind 'human'・名前なし）：ゴースト → kind 'cpu'・名前「ランキング◯位」、CPU → kind 'cpu'・bot 'cpu'・強さ
 * - 明かしたあとのサーバーの見え方には bot（ghost-mimic など）は入るが、ランキングの順位（名前）は入らないので、名前だけ補う
 * - もとから名前まで分かる席（プライベートルーム・CPU 対戦）・人間はそのまま
 */
export function withTag<T extends Pick<PlayerInfo, 'id' | 'kind' | 'bot' | 'name' | 'level'>>(p: T, tags: readonly SeatTagLike[] | null): T {
  const t = tags?.find((x) => x.seat === p.id);
  if (!t || t.kind === 'human') return p;
  if (t.kind === 'ghost') {
    if (p.name) return p;
    const known = p.bot !== null && p.bot.startsWith('ghost');
    return { ...p, kind: 'cpu', bot: known ? p.bot : null, level: known ? p.level : null, name: t.rank ? ghostName(t.rank) : GHOST_NAME_PREFIX };
  }
  if (p.kind === 'cpu') return p;
  return { ...p, kind: 'cpu', bot: 'cpu', level: t.level, name: null };
}

/** 画面が使う対戦の見え方（core の Versus と、オンラインの OnlineVersusView の共通部分） */
export interface VersusViewLike {
  readonly players: readonly PlayerInfo[];
  readonly now: number;
  view(t?: number): PlayerView[];
  standings(): Standing[];
  winners(): number[];
  isOver(): boolean;
  laneX(viewer: number, target: number, t?: number): number | null;
  /** 遅らせた様子で相手を見せているか（オンラインの観戦。docs/online-design.md 14.1）。CPU 対戦にはない */
  readonly lagging?: boolean;
  /** 相手の表示が今どれだけ遅れているか（ms） */
  displayLagMs?(t?: number): number;
}

/** 相手のできごと（core の VersusEvent と、オンラインの OnlineEvent の共通部分。画面は out と end だけ使う） */
export type RivalEvent =
  | { type: 'own' | 'other'; player: number }
  | { type: 'out'; player: number; t: number; gates: number; score: number; rank: number; alive: number }
  | { type: 'end'; t: number };

/**
 * 対戦1回の進行（CPU 対戦の VersusSession と、オンラインの OnlinePlay が同じ形）。
 * online のときは一時停止・観戦のとばしがなく、走り出しはサーバーの時刻（countdownLeft）
 */
export interface VersusLike {
  readonly online: boolean;
  readonly me: number;
  readonly v: VersusViewLike;
  readonly game: Game;
  readonly clock: { readonly timeF: number; readonly running: boolean };
  readonly running: boolean;
  readonly meDone: boolean;
  readonly paused: boolean;
  readonly pauses: PauseRecord[];
  readonly presses: number;
  begin(realMs: number): void;
  press(lane: Lane, realMs: number): boolean;
  frame(realMs: number): GameEvent[];
  drainOthers(): RivalEvent[];
  pause(realMs: number, reason: PauseRecord['reason']): void;
  resume(realMs: number): void;
  stop(): void;
  skipToEnd(): boolean;
  /** 走り出すまでの残り（オンラインだけ。CPU 対戦は 0） */
  countdownLeft(realMs: number): number;
  /** 観戦席（プライベートルームで走らずに見るだけ。me は -1 で view に自分はいない）。CPU 対戦にはない */
  readonly watching?: boolean;
  /** サーバーが明かした席の中身（ランクマッチで伏せている間は null。CPU 対戦はいつも null＝中身は players にある） */
  readonly tags: readonly SeatTagLike[] | null;
  /**
   * 通信の対戦だけ（Q-46 ⑤・19章）：届いていないゲートを待っている／通信をつなぎ直している／0 から続けて届いたゲートの数。
   * CPU 対戦にはない（ゲートはその場で作る）
   */
  readonly waiting?: boolean;
  readonly reconnecting?: boolean;
  readonly gatesReceived?: number;
}

export class VersusSession implements VersusLike {
  readonly online = false;
  readonly tags = null;
  readonly v: Versus;
  readonly me = ME;
  readonly clock: GameClock;
  readonly pauses: PauseRecord[] = [];
  presses = 0;
  /** 自分以外のイベント（他人・脱落・終了）。app.ts が毎フレーム drainOthers で受け取る */
  private others: VersusEvent[] = [];
  private queue: { lane: Lane; t: number }[] = [];
  private pausedAt: { real: number; rec: PauseRecord } | null = null;

  constructor(v: Versus, maxFrameMs: number) {
    this.v = v;
    this.clock = new GameClock(maxFrameMs);
  }

  /** 自分の Game（自分の走り・問題・HUD） */
  get game(): Game {
    return this.v.ownGame(this.me);
  }

  /** 対戦が続いていて時計が動いている（自分が脱落していても観戦のあいだは true） */
  get running(): boolean {
    return this.clock.running && !this.v.isOver();
  }

  get paused(): boolean {
    return this.pausedAt !== null;
  }

  /** 自分が脱落した（または勝って止まった） */
  get meDone(): boolean {
    return this.game.isOver() || this.v.isOver();
  }

  begin(realMs: number): void {
    this.clock.start(realMs, 0);
  }

  countdownLeft(): number {
    return 0;
  }

  /** レーン入力。対戦が止まっている・自分が脱落していれば false */
  press(lane: Lane, realMs: number): boolean {
    if (!this.running || this.game.isOver()) return false;
    this.presses += 1;
    this.queue.push({ lane, t: this.clock.timeAt(realMs) });
    return true;
  }

  /** フレームごとに呼ぶ。自分のイベントを返し、ほかは others にためる */
  frame(realMs: number): GameEvent[] {
    if (this.running) this.step(realMs);
    return this.split();
  }

  drainOthers(): VersusEvent[] {
    const e = this.others;
    this.others = [];
    return e;
  }

  private split(): GameEvent[] {
    const own: GameEvent[] = [];
    for (const e of this.v.drainEvents()) {
      if (e.type === 'own' && e.player === this.me) own.push(e.ev);
      else this.others.push(e);
    }
    return own;
  }

  private step(realMs: number): void {
    const t = this.clock.tick(realMs);
    const q = this.queue;
    this.queue = [];
    for (const p of q) {
      if (this.v.isOver() || this.game.isOver()) break;
      this.v.input(this.me, p.lane, Math.min(p.t, t));
    }
    this.v.advanceTo(t);
  }

  pause(realMs: number, reason: PauseRecord['reason']): void {
    if (this.pausedAt || !this.running) return;
    this.step(realMs);
    this.clock.pause();
    const rec: PauseRecord = { t: this.clock.now, ms: 0, reason };
    this.pauses.push(rec);
    this.pausedAt = { real: realMs, rec };
  }

  resume(realMs: number): void {
    if (!this.pausedAt) return;
    this.pausedAt.rec.ms = Math.max(0, Math.round(realMs - this.pausedAt.real));
    this.pausedAt = null;
    this.queue = [];
    if (!this.v.isOver()) this.clock.resume(realMs);
  }

  stop(): void {
    this.clock.pause();
    this.queue = [];
  }

  /**
   * 観戦をとばして最後まで進める（自分が脱落した後だけ。CPU だけなので計算はすぐ終わる）。
   * 再生の上限（ゲーム内2時間）まで進めても終わらなければそこで止める。終わったら true
   */
  skipToEnd(limitMs: number = DEFAULT_REPLAY_LIMIT_MS): boolean {
    if (!this.game.isOver()) return false;
    this.queue = [];
    let t = this.v.now;
    while (!this.v.isOver() && t < limitMs) {
      t = Math.min(limitMs, t + 10_000);
      this.v.advanceTo(t);
    }
    this.split();
    this.clock.pause();
    return this.v.isOver();
  }
}
