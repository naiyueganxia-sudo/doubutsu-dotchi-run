import type { GhostRecord } from '../core/ghost.ts';
import type { VersusEntry } from '../core/versus.ts';
import { botProgress, botSeatTarget, botThresholds, type BotFillParams, type BotTimingParams } from '../online/botFill.ts';
import type { OnlineClient } from '../online/client.ts';
import { ANIMAL_IDS, type AnimalId } from '../render/animals.ts';
import { ghostSeats, ghostSummary } from './ghostPlay.ts';

/**
 * ランクマッチ（見知らぬ人と対戦）の待ち行列。DOM 非依存（時計は呼ぶ側から渡す）。
 * ユーザー決定 2026-12-01：人数は8人・足りない席はゴーストで埋める・段位やポイントは今は付けない。
 *
 * - OnlineRankQueue：サーバーの待ち行列（オンライン担当の OnlineClient.joinRanked。docs/online-design.md 12章）。
 *   人数は room.members、残り時間はサーバーの fillAt（client.fillLeft()）。そろったらサーバーが 'start' を送り、app.ts はプライベートルームと同じ流れで対戦を始める
 * - 待ち中にゴースト・CPU が1人ずつ席に入ってくる（ユーザー要望 R-41 2026-12-08「ずっと一人とかだと寂しい」。docs/online-design.md 17章）。
 *   サーバーは room.members に bot も入れて送る（伏せているあいだは人と同じ形）。画面は席の ids の増減で「入ってきた」「抜けた」を出す（bot と人を区別しない）
 * - LocalMatchQueue：通信がつながらないとき（通信先がない・切れた）に、この端末だけで遊ぶための待ち行列。
 *   待ち時間・見せ方はサーバーと同じ値（src/online/config.ts の rankedWaitMs・rankedBotDisplay）を使う（とりまとめ決定「サーバー側を正」）。
 *   待っているあいだにランキングからゴーストの記録を取り（プレイ中は通信しない）、時間になったら足りない席をゴースト（足りなければ普通の CPU）で埋める
 */

export interface QueueStatus {
  /** connecting：つないでいる／waiting：待っている／filling：時間になり、ゴーストを用意している／ready：始められる／cancelled */
  phase: 'connecting' | 'waiting' | 'filling' | 'ready' | 'cancelled';
  /** つなぎ直している途中（待ち行列の席はサーバーが残している） */
  reconnecting: boolean;
  /** あつまった人（自分を入れる） */
  count: number;
  /** あつまった人の希望の動物（入った順。null＝おまかせ） */
  animals: (AnimalId | null)[];
  /** 席の id（animals と同じ順。増えた id＝入ってきた、消えた id＝抜けた。人と bot は区別しない） */
  ids: (number | string)[];
  /** 自分の席の id（分からなければ null） */
  me: number | string | null;
  max: number;
  /** 残り時間（ms）。分からなければ null */
  leftMs: number | null;
  totalMs: number;
  /** この端末だけで待つ待ち行列か（画面に「つながっていない」と出す） */
  local: boolean;
}

/** 待ち画面が使う形（サーバーの待ち行列・端末だけの待ち行列で共通） */
export interface RankQueue {
  readonly local: boolean;
  status(now: number): QueueStatus;
  /** 待ち中のキャンセル（サーバーの待ち行列なら client.leave()） */
  cancel(): void;
}

/** サーバーの待ち行列（OnlineClient.joinRanked のあと）。開始は client の 'start' で届く */
export class OnlineRankQueue implements RankQueue {
  readonly local = false;
  private readonly client: OnlineClient;
  private readonly wish: AnimalId | null;
  private cancelled = false;

  constructor(client: OnlineClient, wish: AnimalId | null) {
    this.client = client;
    this.wish = wish;
  }

  status(): QueueStatus {
    const c = this.client;
    const r = c.room;
    const base = { reconnecting: c.status === 'reconnecting', max: r?.maxPlayers ?? 8, totalMs: c.cfg.rankedWaitMs, local: false };
    if (this.cancelled) return { ...base, phase: 'cancelled', count: 0, animals: [], ids: [], me: null, leftMs: null };
    if (!r) return { ...base, phase: 'connecting', count: 1, animals: [this.wish], ids: ['me'], me: 'me', leftMs: null };
    const left = c.fillLeft();
    const phase = r.state !== 'lobby' ? 'ready' : left === 0 ? 'filling' : 'waiting';
    return { ...base, phase, count: r.members.length, animals: r.members.map((m) => m.animal), ids: r.members.map((m) => m.id), me: c.member, leftMs: left };
  }

  cancel(): void {
    this.cancelled = true;
    this.client.leave();
  }
}

/** 仮の待ち行列が用意した対戦の中身（CPU 対戦と同じ VersusSession で走る） */
export interface LocalMatch {
  seed: number;
  ghosts: VersusEntry[];
  /** 開発者画面・確認用の短い説明（ゴーストの内訳など） */
  info: string;
}

export interface LocalQueueOptions {
  /** 対戦の人数（8） */
  max: number;
  waitMs: number;
  now: number;
  /** 自分の希望の動物（待ち画面の席に出す） */
  wish?: AnimalId | null;
  /** 対戦のシード（adoptSeed なら1人目のゴーストの記録のシードに差し替える） */
  seed: number;
  adoptSeed: boolean;
  /** ランキングからゴーストの記録を取る（RankingClient.fetchGhosts）。つながらなければ null */
  fetchGhosts(n: number, seed: number): Promise<readonly GhostRecord[] | null>;
  /**
   * 待ち中にゴースト・CPU が1人ずつ入ってくる演出の値（サーバーと同じ src/online/botFill.ts の計算。defaultOnlineConfig に開発者画面の値を重ねたもの）。
   * 入るタイミングは rankedBotTiming（'random' = ばらばら・rankedBotClump／'even' = ほぼ一定・rankedBotJitter）。
   * 省くと前の作り（時間まで1人）。端末だけなので ほかの人は来ない（空き席に人が増える・入れ替えはない）。始まる時刻は今のまま（waitMs）
   */
  botFill?: BotFillParams & BotTimingParams & { rankedBotGapMs: number };
}

export class LocalMatchQueue implements RankQueue {
  readonly local = true;
  private readonly max: number;
  private readonly waitMs: number;
  private readonly end: number;
  private match: LocalMatch | null = null;
  private done = false;
  private cancelled = false;
  private readonly wish: AnimalId | null;
  private readonly since: number;
  private readonly botFill: (BotFillParams & BotTimingParams & { rankedBotGapMs: number }) | null;
  private readonly thresholds: number[];
  /** 席に出している数（自分を入れる）と、最後に1人足した時刻 */
  private shown = 1;
  private lastJoin = -Infinity;
  /** ゴーストの記録の動物（届いたら席に出す） */
  private ghostAnimals: string[] = [];

  constructor(o: LocalQueueOptions) {
    this.wish = o.wish ?? null;
    this.max = o.max;
    this.waitMs = o.waitMs;
    this.since = o.now;
    this.end = o.now + o.waitMs;
    const seed = o.seed >>> 0;
    this.botFill = o.botFill ?? null;
    // しきい値は最初のシードで決める（adoptSeed で対戦のシードが変わっても、入ってくる予定は変えない）
    this.thresholds = this.botFill ? botThresholds(o.max - 1, seed, { rankedBotTiming: this.botFill.rankedBotTiming, rankedBotClump: this.botFill.rankedBotClump, rankedBotJitter: this.botFill.rankedBotJitter, rankedBotLastFixed: this.botFill.rankedBotLastFixed }) : [];
    o.fetchGhosts(o.max - 1, seed).then(
      (recs) => {
        if (this.cancelled) return;
        if (!recs || recs.length === 0) {
          this.match = { seed, ghosts: [], info: recs === null ? 'ランキングにつながらないので、全員 普通の CPU' : 'ゴーストにできる記録がないので、全員 普通の CPU' };
          return;
        }
        const use = recs.slice(0, o.max - 1);
        this.ghostAnimals = use.map((r) => r.animal);
        const s = o.adoptSeed ? use[0]!.seed >>> 0 : seed;
        const seats = ghostSeats(use);
        const rest = o.max - 1 - seats.entries.length;
        this.match = { seed: s, ghosts: seats.entries, info: `ゴースト ${seats.entries.length}人（${ghostSummary(seats.prepared, s)}）${rest > 0 ? `・普通の CPU ${rest}人` : ''}` };
      },
      () => {
        if (!this.cancelled) this.match = { seed, ghosts: [], info: 'ランキングにつながらないので、全員 普通の CPU' };
      },
    );
  }

  status(now: number): QueueStatus {
    const left = Math.max(0, this.end - now);
    const phase = this.cancelled ? 'cancelled' : this.done ? 'ready' : left > 0 ? 'waiting' : this.match ? 'ready' : 'filling';
    const n = this.seats(now);
    const animals = this.seatAnimals().slice(0, n);
    return { phase, reconnecting: false, count: n, animals, ids: animals.map((_, i) => (i === 0 ? 'me' : `bot${i}`)), me: 'me', max: this.max, leftMs: left, totalMs: this.waitMs, local: true };
  }

  /** 席に出す数（自分を入れる）。予定の数まで、rankedBotGapMs 以上あけて1人ずつ増やす（減らさない） */
  private seats(now: number): number {
    const b = this.botFill;
    if (!b || this.cancelled) return 1;
    const target = Math.min(this.max, botSeatTarget(this.thresholds, botProgress(now, this.since, this.end, b), b));
    if (target > this.shown && now - this.lastJoin >= b.rankedBotGapMs) {
      this.shown += 1;
      this.lastJoin = now;
    }
    return this.shown;
  }

  /** 席の動物：自分の希望、ゴーストの記録の動物、残りは使っていない動物の順（見た目だけ。対戦の動物はコアが決める） */
  private seatAnimals(): (AnimalId | null)[] {
    const out: (AnimalId | null)[] = [this.wish];
    for (const a of this.ghostAnimals) out.push((ANIMAL_IDS as readonly string[]).includes(a) ? (a as AnimalId) : null);
    const used = new Set(out);
    for (const a of ANIMAL_IDS) if (out.length < this.max && !used.has(a)) out.push(a);
    return out.slice(0, this.max);
  }

  /** 時間になり、ゴーストの用意もできたら、対戦の中身を1回だけ返す */
  poll(now: number): LocalMatch | null {
    if (this.cancelled || this.done || now < this.end || !this.match) return null;
    this.done = true;
    return this.match;
  }

  cancel(): void {
    this.cancelled = true;
  }
}
