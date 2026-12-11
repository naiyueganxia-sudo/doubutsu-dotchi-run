import type { PreparedGhost } from '../../src/core/ghost.ts';
import type { PlayerInfo, PlayerView, VersusEntry } from '../../src/core/versus.ts';
import { PROTOCOL_VERSION, type DevPrefs, type OnlineConfig } from '../../src/online/config.ts';
import {
  ERROR_TEXT,
  parseClientMsg,
  type BotSpec,
  type ClientMsg,
  type ErrorCode,
  type LaneMark,
  type MatchInfo,
  type MemberInfo,
  type RoomInfo,
  type RoomMode,
  type Role,
  type RoomState,
  type SeatTag,
  type ServerMsg,
} from '../../src/online/protocol.ts';
import { ANIMAL_IDS, type AnimalId } from '../../src/render/animals.ts';
import { Rng, mix } from '../../src/core/rng.ts';
import type { GateContent } from '../../src/core/types.ts';
import type { BotCheckResult } from '../../src/online/botCheck.ts';
import { botProgress, botSeatTarget, botThresholds } from '../../src/online/botFill.ts';
import { ONLINE_VERSION, onlineGhostEntry, prepareOnlineGhosts } from '../../src/online/setup.ts';
import { MatchRunner } from './match.ts';
import { checkTicket } from './sign.ts';

/**
 * ゴーストの記録を取ってくる（ランキングのサーバーの GET /api/ghosts?n=&seed=）。
 * 取れなければ null（または空）を返す。例外を出してもよい（普通の CPU で埋める）
 */
export type GhostSource = (n: number, seed: number | null) => Promise<readonly unknown[] | null>;

/**
 * 部屋1つの状態（待合室・対戦・結果）。docs/online-design.md 2章・6章・12章。
 * mode 'ranked'（ランクマッチ）では待合室＝待ち行列：ホストなし、人数がそろうか rankedWaitMs で、足りない席をゴースト・CPU で埋めて始める。
 * 実行環境（Durable Object・WebSocket）に依存しない：接続は Conn、時計と乱数は deps で受け取る。
 * Durable Object（index.ts）は WebSocket のメッセージをここへ渡し、tickMs ごとに tick() を呼ぶだけ。
 */

export interface Conn {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  /** 接続元（IP。合言葉の間違いを数えるため。わからなければなし） */
  ip?: string | null;
}

export interface RoomDeps {
  now: () => number;
  /** 32bit のシード */
  randomSeed: () => number;
  /** 再接続の鍵（推測されにくい文字列） */
  randomKey: () => string;
  /** 照合が合わなかったときなど（サーバーのログ） */
  log?: (msg: string) => void;
  /** ゴーストの記録（なければゴーストの席は普通の CPU） */
  ghosts?: GhostSource;
  /** 開発者画面の値（hello の dev）を使う（手元の試遊だけ。公開するときは false） */
  allowDev?: boolean;
  /**
   * 署名の秘密の値（ランクマッチの部屋に入る券を確かめる。16.4）。なければ券を見ない（テスト・試作の口）。
   * 受付（RankedLobby）と同じ値
   */
  secret?: string;
  /** 合言葉の間違い（その部屋がない）を接続元ごとに数える（16.3。Worker の Guard へ。接続元は conn から） */
  onCodeFail?: (conn: Conn) => void;
  /** ランクマッチの部屋が人を集めるのをやめた（始まった・閉じた）。受付に知らせる（16.4） */
  rankedGone?: (room: string) => void;
}

/** その人だけに効く開発者画面の値（見え方） */
const VIEW_KEYS = ['laneShowOut', 'laneShowRunning', 'spectateDelayMs', 'laneStyle', 'laneCapRunners', 'inputWindow', 'inputSlackMs', 'inputWindowMinMs'] as const;
/** 部屋に効く値（最初の人のもの） */
const ROOM_KEYS = [
  'rankedWaitMs',
  'rankedExtendMs',
  'rankedExtendBelowMs',
  'rankedMaxWaitMs',
  'rankedBotDisplay',
  'rankTie',
  'survivor',
  'rankedBotJoin',
  'rankedBotFirstMs',
  'rankedBotEndMs',
  'rankedBotTiming',
  'rankedBotClump',
  'rankedBotLastFixed',
  'botCheck',
  'botCheckMinDecisions',
  'botCheckFastMs',
  'botCheckFastShare',
  'botCheckMaxSpread',
  'botCheckStreak',
  'gateLead',
  'rankedBotJitter',
  'rankedBotCurve',
  'rankedBotGapMs',
  'rankedBotRefillMs',
  'rankedBotSwap',
] as const;

/** 対戦（MatchRunner）に渡す、その部屋の値（rcfg）の項目 */
const MATCH_KEYS = ['rankTie', 'survivor', 'botCheck', 'botCheckMinDecisions', 'botCheckFastMs', 'botCheckFastShare', 'botCheckMaxSpread', 'botCheckStreak'] as const;
function pickRcfg(c: OnlineConfig, keys: readonly (keyof OnlineConfig)[]): Partial<OnlineConfig> {
  const out: Partial<OnlineConfig> = {};
  for (const k of keys) (out as Record<string, unknown>)[k] = c[k];
  return out;
}

function pickKeys(p: DevPrefs | undefined, keys: readonly (keyof DevPrefs)[]): DevPrefs {
  const out: DevPrefs = {};
  if (p) for (const k of keys) if (p[k] !== undefined) (out as Record<string, unknown>)[k] = p[k];
  return out;
}

interface Member {
  id: number;
  kind: 'human' | 'bot';
  /** 走る／観戦（観戦席は走る枠に数えず、対戦の席もない） */
  role: Role;
  animal: AnimalId | null;
  bot: BotSpec | null;
  key: string;
  conn: Conn | null;
  /** 切れた時刻（つながっていれば null） */
  lostAt: number | null;
  /** 相手のレーンを席ごとにどのゲートまで送ったか（対戦の開始・再接続で作り直す） */
  laneSent?: number[];
  /** 最後に送った遅らせた様子の時刻 */
  lagSent?: number;
  /** 配った最後のゲート番号（Q-46 ⑤。undefined = まだ配っていない） */
  gateSent?: number;
  /** その人の見え方（開発者画面の値を重ねた設定） */
  view?: OnlineConfig;
  /** ランクマッチ：端末の id（入る券から。1つの待ち行列に1端末1席。16.2③） */
  device?: string;
  /** サーバーで計った往復時間（新しいほど後ろ。rttKeep 回ぶん）と、最後に送った sping の時刻 */
  rtt?: number[];
  spingAt?: number;
  spingSent?: number;
  /**
   * ランクマッチの待ち中に入ってきた bot（17章）：入った時点で決めたゴーストの記録の番号（ghostPool の添え字）。
   * null = 普通の CPU。プライベートルームでホストが足した bot は undefined
   */
  fill?: number | null;
}

export class RoomCore {
  readonly code: string;
  readonly cfg: OnlineConfig;
  readonly mode: RoomMode;
  private readonly deps: RoomDeps;
  state: RoomState = 'lobby';
  host: number | null = null;
  /** 閉じた（Durable Object は以後つながせない。合言葉は空く） */
  closed = false;
  match: MatchRunner | null = null;
  /** 今の対戦の席 → メンバー番号 */
  private seats: number[] = [];
  private members: Member[] = [];
  private nextId = 0;
  private reservation: { hostKey: string; until: number } | null = null;
  private emptySince: number | null = null;
  private lastSnap = -Infinity;
  /** 部屋に効く設定（ランクマッチの待ち時間・席の見せ方。最初の人の開発者画面の値を重ねる） */
  private rcfg: OnlineConfig;
  /** 少し前までの相手の様子（遅らせて見せるため。spectateDelayMs より少し長く持つ） */
  private hist: { t: number; views: PlayerView[] }[] = [];
  /** ランクマッチ：待ち行列に最初の人が入った時刻と、そのとき決めた対戦のシード（ゴーストの記録はこのシードを優先して取る） */
  private queueSince: number | null = null;
  private queueSeed: number | null = null;
  /** 足りない席を埋めて始める時刻（人が来ると延びる。O-15） */
  private fillDeadline: number | null = null;
  /** ゴーストの記録（用意済み）と、取ってくる状態。gen は reset で古い通信の結果を捨てるため */
  private ghostPool: PreparedGhost[] = [];
  private ghostLoad: 'idle' | 'loading' | 'done' = 'idle';
  /** ランクマッチの待ち中の bot：入るしきい値（botFill.ts）・次に入れる時刻・入った数（動物を選ぶ乱数に使う） */
  private botTh: number[] = [];
  private nextBotAt = 0;
  private botSerial = 0;
  /** この待ちで同時にいた人の数の最大（席の数の目標の土台。人が抜けても下げず、空いた席を bot で埋め直す） */
  private peakHumans = 0;
  private gen = 0;
  /** 今の対戦の ID（MatchInfo.id。シードの代わりに同じ対戦かを見分ける） */
  private matchId = '';
  /** 今の対戦のあとの bot らしさ（人の席ごと。ログに残したもの。テスト・開発用に読める） */
  botChecks: { seat: number; device: string | null; result: BotCheckResult }[] = [];
  /** 今の対戦の席の中身 */
  private tags: SeatTag[] = [];
  /** 締め切った（新しい人は入れない。16.3） */
  locked = false;
  /** 対戦中・結果のときに観戦席として途中から入るのを許す（ホストが変える。16.3） */
  watchLate: boolean;
  /** ランクマッチ：受付に「もう人を集めない」と知らせた */
  private goneSent = false;
  /** ランクマッチ：部屋ができた時刻と、まだ誰も入っていないか（券を持った人が来るまでは閉じない） */
  private readonly bornAt: number;
  private unused = true;

  constructor(code: string, cfg: OnlineConfig, deps: RoomDeps, mode: RoomMode = 'private') {
    this.code = code;
    this.cfg = cfg;
    this.deps = deps;
    this.mode = mode;
    this.rcfg = cfg;
    this.watchLate = cfg.watchLateDefault;
    this.bornAt = deps.now();
  }

  get ranked(): boolean {
    return this.mode === 'ranked';
  }

  /** その再接続の鍵の人がいるか（ランクマッチの振り分け用） */
  hasKey(key: string): boolean {
    return this.members.some((m) => m.kind === 'human' && m.key === key);
  }

  /** 人間の数（待ち行列の人数） */
  humanCount(): number {
    return this.members.filter((m) => m.kind === 'human').length;
  }

  /** 走る人の数（bot を含む。観戦席は数えない） */
  private players(): number {
    return this.members.filter((m) => m.role === 'play').length;
  }

  /** 観戦席の人数 */
  private watchers(): number {
    return this.members.filter((m) => m.role === 'watch').length;
  }

  /** ランクマッチ：足りない席を埋めて始める時刻 */
  fillAt(): number | null {
    return this.ranked && this.state === 'lobby' && this.queueSince !== null ? this.fillDeadline : null;
  }

  /** 空いている（予約も人もいない）。新しい部屋として予約できる */
  isFree(): boolean {
    const now = this.deps.now();
    if (this.reservation && this.reservation.until <= now) this.reservation = null;
    return this.closed ? true : this.members.length === 0 && this.reservation === null;
  }

  /** 部屋を予約する（作る人に hostKey を渡す）。使われていれば false */
  reserve(hostKey: string): boolean {
    if (!this.isFree()) return false;
    this.reset();
    this.reservation = { hostKey, until: this.deps.now() + this.cfg.reserveMs };
    this.emptySince = this.deps.now();
    return true;
  }

  private reset(): void {
    this.state = 'lobby';
    this.host = null;
    this.closed = false;
    this.match = null;
    this.seats = [];
    this.members = [];
    this.nextId = 0;
    this.reservation = null;
    this.emptySince = null;
    this.queueSince = null;
    this.queueSeed = null;
    this.fillDeadline = null;
    this.rcfg = this.cfg;
    this.ghostPool = [];
    this.ghostLoad = 'idle';
    this.botTh = [];
    this.nextBotAt = 0;
    this.peakHumans = 0;
    this.botChecks = [];
    this.botSerial = 0;
    this.gen += 1;
    this.tags = [];
    this.locked = false;
    this.watchLate = this.cfg.watchLateDefault;
  }

  /** ゴーストの記録を取って用意しておく（1つの部屋で1回。取れなければ普通の CPU で埋める） */
  private loadGhosts(seed: number | null): void {
    if (this.ghostLoad !== 'idle') return;
    const src = this.deps.ghosts;
    if (!src) {
      this.ghostLoad = 'done';
      return;
    }
    this.ghostLoad = 'loading';
    const gen = this.gen;
    const n = Math.max(0, Math.min(this.cfg.ghostMaxPerMatch, this.cfg.maxPlayers - 1));
    const done = (pool: PreparedGhost[], note: string) => {
      if (gen !== this.gen) return;
      this.ghostPool = pool;
      this.ghostLoad = 'done';
      this.deps.log?.(`room ${this.code}: ゴースト ${note}`);
    };
    let p: Promise<readonly unknown[] | null>;
    try {
      p = src(n, seed);
    } catch {
      p = Promise.resolve(null);
    }
    p.then(
      (recs) => {
        if (!recs || recs.length === 0) return done([], recs ? '記録なし（CPU で埋める）' : '取れない（CPU で埋める）');
        const pool = prepareOnlineGhosts(recs.slice(0, n)).filter((g) => g.record !== null);
        done(pool, `${pool.length}件（${pool.map((g) => g.mode + (g.verified ? '' : '?')).join(',')}）`);
      },
      () => done([], '取れない（CPU で埋める）'),
    );
  }

  /** 人がいる・予約されている・対戦中（Durable Object が時計を回し続ける必要がある） */
  get active(): boolean {
    return !this.closed && (this.members.length > 0 || this.reservation !== null);
  }

  info(): RoomInfo {
    return {
      code: this.code,
      state: this.state,
      host: this.host,
      members: this.members.map((m): MemberInfo => {
        // ランクマッチで席の中身を伏せているあいだは、待ち中の bot も人と同じ形にする（Q-50・O-18。17章）
        if (m.kind === 'bot' && this.ranked && this.hidden()) return { id: m.id, kind: 'human', role: m.role, animal: m.animal, bot: null, online: true };
        return { id: m.id, kind: m.kind, role: m.role, animal: m.animal, bot: m.bot, online: m.kind === 'bot' || m.conn !== null };
      }),
      maxPlayers: this.cfg.maxPlayers,
      maxWatchers: this.ranked ? 0 : this.cfg.maxWatchers,
      settingId: 'official',
      mode: this.mode,
      fillAt: this.fillAt(),
      locked: this.locked,
      watchLate: this.watchLate,
    };
  }

  // ---- 接続 ----

  /** メッセージを受け取った。conn がまだ hello していなければ hello だけを受け付ける */
  message(conn: Conn, raw: unknown): void {
    const msg = parseClientMsg(raw);
    if (!msg) return this.fail(conn, 'badMessage', false);
    const me = this.members.find((m) => m.conn === conn) ?? null;
    if (msg.type === 'ping') return send(conn, { type: 'pong', c: msg.c, s: this.deps.now() });
    if (!me) {
      if (msg.type !== 'hello') return this.fail(conn, 'badMessage', true);
      return this.hello(conn, msg);
    }
    this.handle(me, msg);
  }

  /** 接続が切れた */
  disconnect(conn: Conn): void {
    const m = this.members.find((x) => x.conn === conn);
    if (!m) return;
    m.conn = null;
    m.lostAt = this.deps.now();
    this.broadcastRoom();
  }

  private fail(conn: Conn, code: ErrorCode, close: boolean): void {
    send(conn, { type: 'error', code, msg: ERROR_TEXT[code] });
    if (close) conn.close(4000, code);
  }

  private hello(conn: Conn, msg: Extract<ClientMsg, { type: 'hello' }>): void {
    if (msg.proto !== PROTOCOL_VERSION || msg.ver !== ONLINE_VERSION) return this.fail(conn, 'version', true);
    const now = this.deps.now();
    // 再接続：同じ鍵の人の席に戻る
    if (msg.key) {
      const m = this.members.find((x) => x.kind === 'human' && x.key === msg.key);
      if (m) {
        if (m.conn && m.conn !== conn) m.conn.close(4001, 'replaced');
        m.conn = conn;
        m.lostAt = null;
        send(conn, { type: 'welcome', member: m.id, key: m.key, room: this.info() });
        if (this.match && this.state !== 'lobby') this.sendSync(m);
        this.broadcastRoom();
        return;
      }
    }
    if (msg.key && this.ranked) return this.fail(conn, 'closed', true); // ランクマッチは鍵の人がいなければ戻れない
    if (this.ranked && this.closed) return this.fail(conn, 'closed', true); // 終わった試合の部屋（受付へ戻ってやり直す）
    if (!this.ranked && this.isFree()) {
      this.deps.onCodeFail?.(conn); // 合言葉の間違い（総当たり対策。16.3）
      return this.fail(conn, 'notFound', true);
    }
    const role: Role = msg.role ?? 'play';
    if (this.ranked && role === 'watch') return this.fail(conn, 'unsupported', true); // ランクマッチの観戦席はない
    if (this.locked) return this.fail(conn, 'locked', true);
    let device: string | undefined;
    if (this.ranked && this.deps.secret !== undefined) {
      // 受付が出した券（この部屋あて・期限内）を持っている人だけ（16.4）
      const d = checkTicket(this.deps.secret, msg.ticket, this.code, now);
      if (d === null) return this.fail(conn, 'ticket', true);
      device = d;
    }
    if (role === 'watch') {
      // 観戦席：走る枠に数えない。対戦中・結果は、ホストが許しているときだけ途中から入れる（16.3）
      if (this.state !== 'lobby' && !(this.cfg.watchMidJoin && this.watchLate)) return this.fail(conn, 'watchLate', true);
      if (this.watchers() >= this.cfg.maxWatchers) return this.fail(conn, 'full', true);
    } else {
      if (this.state !== 'lobby') return this.fail(conn, 'playing', true);
      if (device !== undefined) {
        // 1つの待ち行列に1端末1席（16.2③）。切れたままの同じ端末（読み込み直した）は入れ替える
        const same = this.members.find((x) => x.kind === 'human' && x.device === device);
        if (same && same.conn) return this.fail(conn, 'otherTab', true);
        if (same) this.members = this.members.filter((x) => x !== same);
      }
      // ランクマッチの待ち中の bot は人が来たら抜けるので、数えるのは人だけ（17章）
      if ((this.ranked ? this.humanCount() : this.players()) >= this.cfg.maxPlayers) return this.fail(conn, 'full', true);
    }
    const m: Member = { id: this.nextId++, kind: 'human', role, animal: msg.animal, bot: null, key: this.deps.randomKey(), conn, lostAt: null };
    if (device !== undefined) m.device = device;
    this.unused = false;
    if (this.deps.allowDev && msg.dev) m.view = { ...this.cfg, ...pickKeys(msg.dev, VIEW_KEYS) };
    this.members.push(m);
    if (this.ranked) {
      // 待ち行列：最初の人でシードを決め、ゴーストの記録を取りはじめる（待ち時間のあいだに用意する）
      if (this.queueSince === null) {
        this.queueSince = now;
        this.queueSeed = this.deps.randomSeed() >>> 0;
        if (this.deps.allowDev && msg.dev) this.rcfg = { ...this.cfg, ...pickKeys(msg.dev, ROOM_KEYS) };
        this.fillDeadline = now + Math.min(this.rcfg.rankedWaitMs, this.rcfg.rankedMaxWaitMs);
        this.botTh = botThresholds(this.cfg.maxPlayers - 1, this.queueSeed, this.rcfg);
        this.nextBotAt = now;
        this.loadGhosts(this.queueSeed);
      } else if (this.fillDeadline !== null && this.fillDeadline - now < this.rcfg.rankedExtendBelowMs) {
        // 新しい人が来た：残りが rankedExtendBelowMs（30秒）未満なら締め切りに rankedExtendMs（10秒）を足す
        // （ユーザー決定「30秒未満になってから増えた場合に10秒追加」。上限は最初の人から rankedMaxWaitMs）
        this.fillDeadline = Math.max(this.fillDeadline, Math.min(this.queueSince + this.rcfg.rankedMaxWaitMs, this.fillDeadline + this.rcfg.rankedExtendMs));
      }
      // 空いた席があれば、人はそこに入って全体が1人増える。席が全部埋まっていたときだけ、待ち中に入っていた bot と入れ替える
      // （17章。2026-12-09 ユーザー「枠が開いてる場合に人が開いてる場合は 増える形でうめる 8人埋まってた時に入れ替える」）
      this.peakHumans = Math.max(this.peakHumans, this.humanCount());
      if (this.players() > this.cfg.maxPlayers) this.swapOutBot();
      send(conn, { type: 'welcome', member: m.id, key: m.key, room: this.info() });
      if (this.humanCount() >= this.cfg.maxPlayers) return this.startMatch();
      this.broadcastRoom();
      return;
    }
    if (this.reservation && msg.hostKey === this.reservation.hostKey) {
      this.host = m.id;
      this.reservation = null;
      if (this.deps.allowDev && msg.dev?.watchLateDefault !== undefined) this.watchLate = msg.dev.watchLateDefault;
      // 部屋の設定（順位の決め方など）はホストの開発者画面の値
      if (this.deps.allowDev && msg.dev) this.rcfg = { ...this.cfg, ...pickKeys(msg.dev, ROOM_KEYS) };
    } else if (this.host === null && (!this.reservation || this.reservation.until <= now)) {
      this.host = m.id;
      this.reservation = null;
    }
    send(conn, { type: 'welcome', member: m.id, key: m.key, room: this.info() });
    // 対戦中・結果に入った観戦席：今の対戦を送る（様子は遅らせて届く）
    if (this.match && this.state !== 'lobby') this.sendSync(m);
    this.broadcastRoom();
  }

  private handle(me: Member, msg: ClientMsg): void {
    const isHost = this.host === me.id;
    switch (msg.type) {
      case 'hello':
        return; // 二重の hello は無視
      case 'animal':
        if (this.state !== 'lobby') return this.err(me, 'state');
        me.animal = msg.animal;
        return this.broadcastRoom();
      case 'role':
        // 走る／観戦の切り替え（プライベートルームの待合室だけ）
        if (this.ranked) return this.err(me, 'unsupported');
        if (this.state !== 'lobby') return this.err(me, 'state');
        if (msg.role === me.role) return;
        if (msg.role === 'play' && this.players() >= this.cfg.maxPlayers) return this.err(me, 'full');
        if (msg.role === 'watch' && this.watchers() >= this.cfg.maxWatchers) return this.err(me, 'full');
        me.role = msg.role;
        return this.broadcastRoom();
      case 'addBot':
        if (!isHost) return this.err(me, 'notHost');
        if (this.state !== 'lobby') return this.err(me, 'state');
        if (this.players() >= this.cfg.maxPlayers) return this.err(me, 'full');
        if (msg.bot.kind === 'ghost') this.loadGhosts(null); // 記録は始めるまでに取る（間に合わなければ普通の CPU）
        this.members.push({ id: this.nextId++, kind: 'bot', role: 'play', animal: null, bot: msg.bot, key: '', conn: null, lostAt: null });
        return this.broadcastRoom();
      case 'removeBot': {
        if (!isHost) return this.err(me, 'notHost');
        if (this.state !== 'lobby') return this.err(me, 'state');
        const i = this.members.findIndex((m) => m.id === msg.member && m.kind === 'bot');
        if (i >= 0) this.members.splice(i, 1);
        return this.broadcastRoom();
      }
      case 'start':
        if (!isHost) return this.err(me, 'notHost');
        if (this.state !== 'lobby') return this.err(me, 'state');
        // 走る人（bot を含む）が2人以上。人が全員観戦で、bot だけの対戦を見るのもよい
        if (this.players() < 2) return this.err(me, 'tooFew');
        return this.startMatch();
      case 'input': {
        const mt = this.match;
        if (!mt || this.state !== 'playing') return;
        const seat = this.seats.indexOf(me.id);
        if (seat < 0) return;
        this.deliver(mt.input(seat, msg.seq, msg.t, msg.lane, this.deps.now(), this.inputWindow(me)));
        return this.afterMatchStep();
      }
      case 'again':
        if (this.ranked) return this.err(me, 'state'); // ランクマッチは並び直す（client.again が新しい待ち行列へ）
        if (!isHost) return this.err(me, 'notHost');
        if (this.state !== 'result') return this.err(me, 'state');
        this.state = 'lobby';
        this.match = null;
        this.seats = [];
        // 切れたままの人はここで抜ける
        this.members = this.members.filter((m) => m.kind === 'bot' || m.conn !== null);
        this.fixHost();
        return this.broadcastRoom();
      case 'leave':
        this.remove(me);
        me.conn?.close(1000, 'leave');
        return;
      case 'ping':
        return;
      case 'lock':
      case 'watchLate':
        // 部屋を締め切る／観戦の途中参加を許す（ホスト。プライベートルームだけ。16.3）
        if (this.ranked) return this.err(me, 'unsupported');
        if (!isHost) return this.err(me, 'notHost');
        if (msg.type === 'lock') this.locked = msg.on;
        else {
          // 途中から見るのを許すかは、スタート前だけ切り替えられる（ユーザー決定 2026-12-08）
          if (this.state !== 'lobby') return this.err(me, 'state');
          this.watchLate = msg.on;
        }
        return this.broadcastRoom();
      case 'spong': {
        // 往復時間：最後に送った sping への返事だけを数える（作った時刻は受け付けない）
        if (me.spingAt === undefined || msg.s !== me.spingAt) return;
        const rtt = this.deps.now() - msg.s;
        me.spingAt = undefined;
        if (rtt < 0 || rtt > 10_000) return;
        (me.rtt ??= []).push(rtt);
        while (me.rtt.length > Math.max(1, this.cfg.rttKeep)) me.rtt.shift();
        return;
      }
    }
  }

  /**
   * ブラウザが言う入力時刻をどこまで前にさかのぼって認めるか（16.2①）。
   * personal：その人の往復時間（最近の最大）÷2 ＋ inputSlackMs（下限 inputWindowMinMs、上限 graceMs）。まだ計れていなければ graceMs
   */
  inputWindow(m: Member): number {
    const c = m.view ?? this.cfg;
    if (c.inputWindow !== 'personal' || !m.rtt || m.rtt.length === 0) return this.cfg.graceMs;
    const w = Math.max(...m.rtt) / 2 + c.inputSlackMs;
    return Math.round(Math.min(this.cfg.graceMs, Math.max(c.inputWindowMinMs, w)));
  }

  /** メンバー番号の人の入力の幅（テスト・ログ用） */
  inputWindowOf(member: number): number | null {
    const m = this.members.find((x) => x.id === member && x.kind === 'human');
    return m ? this.inputWindow(m) : null;
  }

  /** ランクマッチ：受付に「もう人を集めない」と知らせる（1回だけ） */
  private gone(): void {
    if (!this.ranked || this.goneSent) return;
    this.goneSent = true;
    this.deps.rankedGone?.(this.code);
  }

  private err(m: Member, code: ErrorCode): void {
    if (m.conn) send(m.conn, { type: 'error', code, msg: ERROR_TEXT[code] });
  }

  /** メンバーを抜く。対戦中は席を残す（切れた扱い） */
  private remove(m: Member): void {
    if (this.state === 'playing' && this.seats.includes(m.id)) {
      m.conn = null;
      m.lostAt = this.deps.now();
    } else {
      this.members = this.members.filter((x) => x !== m);
      this.fixHost();
      // ランクマッチの待ち中に人が抜けたら、空いた席に bot が入るのは少しあとにする（すぐ入れ替わって見えないように）
      if (this.ranked && this.state === 'lobby') this.nextBotAt = Math.max(this.nextBotAt, this.deps.now() + this.rcfg.rankedBotRefillMs);
    }
    this.broadcastRoom();
  }

  /** ホストがいなければ、つながっている人の中で一番早く入った人に移す（暫定 O-09） */
  private fixHost(): void {
    if (this.ranked) return;
    const h = this.members.find((m) => m.id === this.host && m.kind === 'human');
    if (h) return;
    const next = this.members.find((m) => m.kind === 'human' && m.conn !== null) ?? this.members.find((m) => m.kind === 'human');
    this.host = next ? next.id : null;
  }

  // ---- 対戦 ----

  private startMatch(): void {
    const now = this.deps.now();
    if (this.ranked) {
      // 待ち行列で切れたままの人は外す（席を空けて、ゴースト・CPU で埋める）
      this.members = this.members.filter((m) => m.kind === 'bot' || m.conn !== null);
      if (this.humanCount() === 0) return;
    }
    const cap = this.cfg.ghostMaxPerMatch;
    const ranks: (number | null)[] = [];
    /** 待ち中に入った bot が先に決めたゴーストは使わない */
    const taken = new Set(this.members.flatMap((m) => (typeof m.fill === 'number' ? [m.fill] : [])));
    const ghostAt = (i: number): VersusEntry => {
      const g = this.ghostPool[i]!;
      ranks.push(g.record?.rank ?? null);
      return onlineGhostEntry(g);
    };
    /** ゴーストの席（記録が残っていなければ普通の CPU。強さは core が混ぜる） */
    const ghostOrCpu = (): VersusEntry => {
      const i = this.nextGhost(taken, cap);
      if (i === null) {
        ranks.push(null);
        return { kind: 'cpu' };
      }
      taken.add(i);
      return ghostAt(i);
    };
    const entries: VersusEntry[] = [];
    this.seats = [];
    for (const m of this.members) {
      if (m.role !== 'play') continue; // 観戦席は対戦の席を持たない
      this.seats.push(m.id);
      if (m.kind === 'human') {
        ranks.push(null);
        entries.push({ kind: 'human', animal: m.animal });
      } else if (typeof m.fill === 'number' && this.ghostPool[m.fill]) entries.push(ghostAt(m.fill));
      else if (m.fill === null) {
        ranks.push(null);
        entries.push({ kind: 'cpu', animal: m.animal }); // 待ち中に見せた動物のまま
      } else if (m.bot?.kind === 'ghost') entries.push(ghostOrCpu());
      else {
        ranks.push(null);
        entries.push({ kind: 'cpu', level: m.bot?.kind === 'cpu' ? m.bot.level : undefined });
      }
    }
    if (this.ranked) {
      while (entries.length < this.cfg.maxPlayers) {
        this.seats.push(-1);
        entries.push(ghostOrCpu());
      }
    }
    const seed = this.ranked && this.queueSeed !== null ? this.queueSeed : this.deps.randomSeed();
    this.match = new MatchRunner({ ...this.cfg, ...pickRcfg(this.rcfg, MATCH_KEYS) }, seed, entries, now + this.cfg.countdownMs);
    this.matchId = this.deps.randomKey();
    this.botChecks = [];
    this.tags = this.match.v.players.map((p): SeatTag => {
      const ghost = p.kind === 'cpu' && typeof p.bot === 'string' && p.bot.startsWith('ghost');
      return { seat: p.id, kind: p.kind === 'human' ? 'human' : ghost ? 'ghost' : 'cpu', rank: ghost ? (ranks[p.id] ?? null) : null, level: p.kind === 'cpu' ? p.level : null };
    });
    this.state = 'playing';
    this.queueSince = null;
    this.fillDeadline = null;
    this.lastSnap = -Infinity;
    this.hist = [];
    for (const m of this.members) {
      m.laneSent = undefined;
      m.lagSent = undefined;
      m.gateSent = undefined;
    }
    this.broadcastRoom();
    // シードは送らない。最初に配るゲートを 'start' に入れる（gate(0) がすぐ読めるように。19章）
    for (const m of this.members) if (m.conn) send(m.conn, { type: 'start', match: this.matchInfo(m), gates: this.newGates(m) });
    this.gone();
  }

  /** まだ使っていないゴーストの番号（上限 cap まで）。なければ null */
  private nextGhost(taken: ReadonlySet<number>, cap: number): number | null {
    if (taken.size >= cap) return null;
    for (let i = 0; i < this.ghostPool.length; i++) if (!taken.has(i)) return i;
    return null;
  }

  /**
   * ランクマッチの待ち中：予定（botFill.ts）に合わせて bot を1人ずつ入れる（17章。ユーザーの要望 2026-12-08）。
   * ゴーストにするか CPU にするかは入った時点で決める（記録が残っていればゴースト。暫定）。記録を取っている途中は待つ（打ち切りまで）
   */
  private fillBots(now: number): void {
    if (this.rcfg.rankedBotJoin !== 'gradual' || this.queueSince === null || this.fillDeadline === null) return;
    if (now < this.nextBotAt) return;
    if (this.ghostLoad === 'loading' && now < this.queueSince + this.cfg.ghostFetchTimeoutMs) return;
    const target = Math.min(this.cfg.maxPlayers, botSeatTarget(this.botTh, botProgress(now, this.queueSince, this.fillDeadline, this.rcfg), this.rcfg, this.peakHumans));
    if (this.players() >= target) return;
    const taken = new Set(this.members.flatMap((m) => (typeof m.fill === 'number' ? [m.fill] : [])));
    const gi = this.nextGhost(taken, this.cfg.ghostMaxPerMatch);
    const g = gi === null ? undefined : this.ghostPool[gi];
    const animal = (g?.record?.animal as AnimalId | undefined) ?? this.botAnimal();
    this.members.push({
      id: this.nextId++,
      kind: 'bot',
      role: 'play',
      animal,
      bot: g ? { kind: 'ghost' } : { kind: 'cpu' },
      key: '',
      conn: null,
      lostAt: null,
      fill: g ? gi : null,
    });
    this.nextBotAt = now + this.rcfg.rankedBotGapMs;
    this.broadcastRoom();
  }

  /** CPU の bot の動物（席にいるほかの希望と重ならないものを、シードから選ぶ） */
  private botAnimal(): AnimalId {
    const used = new Set(this.members.map((m) => m.animal).filter((a) => a !== null));
    const free = ANIMAL_IDS.filter((a) => !used.has(a));
    const pool = free.length > 0 ? free : ANIMAL_IDS;
    const r = new Rng(mix(this.queueSeed ?? 0, 0x5eed + this.botSerial++));
    return pool[r.int(pool.length)]!;
  }

  /** 席が全部埋まっているところに人が来たので、待ち中に入っていた bot を1人抜く（rankedBotSwap。抜け方は人が抜けたときと同じに見える。暫定） */
  private swapOutBot(): void {
    const bots = this.members.filter((m) => m.kind === 'bot' && m.fill !== undefined);
    if (bots.length === 0) return;
    const out = this.rcfg.rankedBotSwap === 'first' ? bots[0]! : bots[bots.length - 1]!;
    this.members = this.members.filter((m) => m !== out);
  }

  /** 人数合わせの席を伏せているか（ランクマッチ。O-14） */
  private hidden(): boolean {
    if (!this.ranked) return false;
    const d = this.rcfg.rankedBotDisplay;
    return d === 'never' || (d === 'result' && !(this.match?.isOver() ?? false));
  }

  /** 伏せているあいだは、全員を同じ形にする（人間・ゴースト・CPU の区別・名前・強さを消す） */
  private mask<T extends PlayerInfo>(p: T): T {
    return this.hidden() ? { ...p, kind: 'human', name: null, level: null, bot: null } : { ...p };
  }

  private views(): PlayerView[] {
    return this.match!.views().map((v) => this.mask(v));
  }

  /** 今の対戦の席の中身（伏せていれば null。テスト・開発者画面用） */
  seatTags(): SeatTag[] | null {
    return this.hidden() ? null : this.tags.map((t) => ({ ...t }));
  }

  private matchInfo(m: Member): MatchInfo {
    const mt = this.match!;
    const seat = this.seats.indexOf(m.id);
    return {
      id: this.matchId,
      startAt: mt.startAt,
      players: mt.v.players.map((p) => this.mask(p)),
      seats: [...this.seats],
      you: seat >= 0 ? seat : null,
      ver: ONLINE_VERSION,
      graceMs: this.cfg.graceMs,
      settingId: 'official',
      mode: this.mode,
      tags: this.seatTags(),
    };
  }

  private sendSync(m: Member): void {
    const mt = this.match!;
    const seat = this.seats.indexOf(m.id);
    m.gateSent = undefined;
    send(m.conn!, { type: 'sync', match: this.matchInfo(m), gates: this.newGates(m), inputs: seat >= 0 ? mt.inputsOf(seat) : [], nextSeq: seat >= 0 ? mt.nextSeqOf(seat) : 0, events: mt.pastEvents(), state: this.state });
    if (mt.isOver()) send(m.conn!, { type: 'course', seed: mt.seed });
    if (this.state === 'playing') send(m.conn!, { type: 'snap', t: mt.v.now, views: this.views() });
    m.laneSent = undefined;
    m.lagSent = undefined;
    this.sendLanes();
  }

  /**
   * 対戦が終わった：遅らせて見ている人（見え方が 'delayed'）に、まだ送っていない様子を終わりの時刻までまとめて送る。
   * 終わったら全部見せてよいので、横位置は止めない。脱落してすぐ終わった人には、終わりの spectateDelayMs 前からの様子を送る
   */
  private sendLagTail(): void {
    const mt = this.match;
    if (!mt) return;
    const end = mt.v.now;
    const last = this.hist[this.hist.length - 1];
    if (!last || last.t < end) this.hist.push({ t: end, views: mt.views() });
    const views = mt.v.view(end);
    for (const m of this.members) {
      if (!m.conn || m.kind !== 'human') continue;
      const me = this.seats.indexOf(m.id);
      const vv = me >= 0 ? views[me] : undefined;
      if (!vv && m.role !== 'watch') continue;
      const vc = m.view ?? this.cfg;
      // 観戦席は、脱落した人の観戦と同じ扱い
      const out = !vv || vv.state === 'out' || (vv.state === 'won' && m.lagSent !== undefined);
      if ((out ? vc.laneShowOut : vc.laneShowRunning) !== 'delayed') continue;
      const from = Math.max(m.lagSent ?? -Infinity, end - vc.spectateDelayMs - 1000);
      const snaps = this.hist
        .filter((h) => h.t > from)
        .map((h) => ({
          t: h.t,
          views: h.views.map((v) => this.mask(v)),
          x: h.views.map((_, seat) => (seat === me ? null : Math.round((vc.laneStyle === 'real' ? mt.realX(seat, h.t) : mt.judgedX(seat, h.t)) * 1000) / 1000)),
        }));
      m.lagSent = end;
      if (snaps.length > 0) send(m.conn, { type: 'lagTail', delay: vc.spectateDelayMs, snaps });
    }
  }

  /**
   * 遅らせた相手の様子（O-07、ユーザー案「10秒遅れぐらいで観戦」）。見え方が 'delayed' の人に、spectateDelayMs より前の様子だけを送る。
   * 横位置は、見る人が走っていれば「見る人が通ったゲート」の手前で、脱落していれば（laneCapRunners）「まだ走っている人が通っていないゲート」の手前で止める
   * （各自の3秒停止が重なると10秒以上ずれるので、遅らせるだけでは先の答えが漏れる）
   */
  private sendLag(): void {
    const mt = this.match;
    if (!mt || mt.isOver()) return;
    const now = mt.v.now;
    const views = mt.v.view(now);
    const humans = mt.v.players.filter((p) => p.kind === 'human').map((p) => p.id);
    for (const m of this.members) {
      if (!m.conn || m.kind !== 'human') continue;
      const me = this.seats.indexOf(m.id);
      const vv = me >= 0 ? views[me] : undefined;
      if (!vv && m.role !== 'watch') continue;
      const vc = m.view ?? this.cfg;
      // 観戦席は、脱落した人の観戦と同じ扱い（自分の正誤も入力もない）
      const out = !vv || vv.state === 'out' || vv.state === 'won';
      if ((out ? vc.laneShowOut : vc.laneShowRunning) !== 'delayed') continue;
      const T = now - vc.spectateDelayMs;
      let e: { t: number; views: PlayerView[] } | undefined;
      for (const h of this.hist) {
        if (h.t <= T) e = h;
        else break;
      }
      if (!e || e.t === m.lagSent) continue;
      m.lagSent = e.t;
      // 横位置を止めるゲート番号
      let limit = Infinity;
      if (!out && vv) limit = vv.gates;
      else if (vc.laneCapRunners) {
        for (const h of humans) {
          const hv = views[h]!;
          if (h !== me && (hv.state === 'run' || hv.state === 'stop')) limit = Math.min(limit, hv.gates);
        }
      }
      const x = e.views.map((_, seat) => {
        if (seat === me) return null;
        const j = mt.judgedOf(seat);
        const cap = Number.isFinite(limit) ? (limit <= 0 ? 0 : j.length >= limit ? j[limit - 1]!.t : Infinity) : Infinity;
        const t = Math.min(e!.t, cap);
        const v = vc.laneStyle === 'real' ? mt.realX(seat, t) : mt.judgedX(seat, t, limit);
        return Math.round(v * 1000) / 1000;
      });
      send(m.conn, { type: 'lag', t: e.t, delay: vc.spectateDelayMs, views: e.views.map((v) => this.mask(v)), x });
    }
  }

  /**
   * 相手が判定済みのゲートで通ったレーンを、見る人ごとに見せてよいぶんだけ送る（O-07）。
   * 走っている人には「自分がもう通ったゲート」まで（先のゲートの答えが漏れない）、脱落した人には laneShowOut、終わったら全部
   */
  private sendLanes(): void {
    const mt = this.match;
    if (!mt) return;
    const views = mt.v.view(mt.v.now);
    const over = mt.isOver();
    for (const m of this.members) {
      if (!m.conn || m.kind !== 'human') continue;
      const me = this.seats.indexOf(m.id);
      const vv = me >= 0 ? views[me] : undefined;
      if (!vv && m.role !== 'watch') continue;
      const out = !vv || vv.state === 'out' || vv.state === 'won';
      const vc = m.view ?? this.cfg;
      const rule = over ? 'live' : out ? vc.laneShowOut : vc.laneShowRunning;
      // 'delayed' は遅らせた様子（lag）で見せるので、判定レーンは送らない。観戦席の 'passed' は通ったゲートがないので 0
      const limit = rule === 'live' ? Infinity : rule === 'passed' ? (vv?.gates ?? 0) : 0;
      const sent = (m.laneSent ??= this.seats.map(() => 0));
      const add: LaneMark[] = [];
      for (let seat = 0; seat < this.seats.length; seat++) {
        if (seat === me) continue;
        const j = mt.judgedOf(seat);
        const upto = Math.min(j.length, limit);
        for (let g = sent[seat]!; g < upto; g++) add.push([seat, g, j[g]!.lane, j[g]!.t]);
        if (upto > sent[seat]!) sent[seat] = upto;
      }
      if (add.length > 0) send(m.conn, { type: 'lanes', add });
    }
  }

  /**
   * Q-46 ⑤：まだ配っていないゲートを、その人に配る分だけ返す（m.gateSent を進める。19章）。
   * - 走っている人：その人の位置で、見え始めより gateLead ゲート早く（Versus.feedUntil）
   * - 脱落した人・観戦席：画面に描くぶん＝まだ走っている人のうちいちばん先の人の、その見る人に見せている時刻（'delayed' なら遅らせた時刻）での範囲
   * - 終わったら増やさない（シードを 'course' で送る）
   */
  private newGates(m: Member): GateContent[] {
    const mt = this.match;
    if (!mt || mt.isOver()) return [];
    const lead = this.rcfg.gateLead;
    const t = mt.matchTime(this.deps.now());
    const views = mt.v.view(mt.v.now);
    const me = this.seats.indexOf(m.id);
    const vv = me >= 0 ? views[me] : undefined;
    if (!vv && m.role !== 'watch') return [];
    const out = !vv || vv.state === 'out' || vv.state === 'won';
    let upto = -1;
    if (!out) upto = mt.feedUntil(me, t, lead);
    else {
      const vc = m.view ?? this.cfg;
      const tv = vc.laneShowOut === 'delayed' ? t - vc.spectateDelayMs : t;
      views.forEach((v, seat) => {
        if (v.state === 'run' || v.state === 'stop') upto = Math.max(upto, mt.feedUntil(seat, tv, lead));
      });
    }
    const from = (m.gateSent ?? -1) + 1;
    if (upto < from) return [];
    m.gateSent = upto;
    return mt.gateRange(from, upto);
  }

  /** つながっている人に、新しく配るゲートを送る（tick ごと） */
  private sendGates(): void {
    for (const m of this.members) {
      if (!m.conn || m.kind !== 'human') continue;
      const add = this.newGates(m);
      if (add.length > 0) send(m.conn, { type: 'gates', add });
    }
  }

  private deliver(r: ReturnType<MatchRunner['tick']>): void {
    const ended = r.events.some((e) => e.type === 'end');
    // 結果で明かす：end のできごとより先に席の中身を送る（結果の画面を出す時点でそろっている）
    if (this.ranked && this.rcfg.rankedBotDisplay === 'result' && ended) this.broadcast({ type: 'reveal', tags: this.seatTags() ?? [] });
    // 遅らせて見ている人へ、残りの様子を end より先に（最後の約10秒も見られるように）
    if (ended) this.sendLagTail();
    if (r.events.length > 0) this.broadcast({ type: 'ev', events: r.events });
    for (const a of r.adjusts) {
      const m = this.members.find((x) => x.id === this.seats[a.seat]);
      if (m?.conn) send(m.conn, { type: 'adjust', seq: a.seq, t: a.t });
    }
  }

  private afterMatchStep(): void {
    const mt = this.match;
    if (!mt || this.state !== 'playing' || !mt.isOver()) return;
    this.sendLanes();
    this.broadcast({ type: 'snap', t: mt.v.now, views: this.views() });
    this.state = 'result';
    if (mt.timedOut) this.broadcast({ type: 'error', code: 'closed', msg: '時間切れで対戦を終わりにしました' });
    if (mt.verified === false) this.deps.log?.(`room ${this.code}: 再計算の照合が合わない（seed ${mt.seed}）`);
    const tag = (id: number) => this.tags[id]?.kind ?? '?';
    this.deps.log?.(`room ${this.code}: 対戦終了（照合 ${mt.verified}）順位 ${mt.v.standings().map((s) => `${s.rank}位=${tag(s.id)}`).join(' ')}`);
    this.logBotChecks(mt);
    // 終わったのでコース全体を明かす（結果・記録用。19章）
    this.broadcast({ type: 'course', seed: mt.seed });
    this.broadcastRoom();
  }

  /**
   * 対戦のあとの bot らしさ（Q-53 ⑥・18章）をログに1席1行で残す。印をつけて数えるだけ（罰しない・本人や相手には送らない）。
   * 行は「botcheck」で始まる JSON（Workers のログで検索して数える）。端末の鍵は先頭8文字だけ（同じ端末に何度も印がつくかを見る）
   */
  private logBotChecks(mt: MatchRunner): void {
    this.botChecks = mt.botChecks().map(({ seat, result }) => {
      const m = this.members.find((x) => x.id === this.seats[seat]);
      return { seat, device: m?.device ? m.device.slice(0, 8) : null, result };
    });
    for (const c of this.botChecks) {
      const r = c.result;
      const line = { room: this.code, ranked: this.ranked, seat: c.seat, device: c.device, flags: r.flags, gates: r.gates, decisions: r.decisions, medianMs: r.medianMs, fastShare: Math.round(r.fastShare * 1000) / 1000, spread: r.spread === null ? null : Math.round(r.spread * 1000) / 1000, streak: r.streak };
      this.deps.log?.(`botcheck ${JSON.stringify(line)}`);
    }
  }

  /** 時計を進める（Durable Object が tickMs ごとに呼ぶ）。閉じたら false */
  tick(): boolean {
    if (this.closed) return false;
    const now = this.deps.now();
    // 回線の往復時間を計る（人ごとの入力の幅に使う。16.2①）
    for (const m of this.members) {
      if (m.kind !== 'human' || !m.conn) continue;
      const last = m.spingSent ?? -Infinity;
      if (now - last >= this.cfg.rttEveryMs) {
        m.spingSent = now;
        m.spingAt = now;
        send(m.conn, { type: 'sping', s: now });
      }
    }
    const mt = this.match;
    if (mt && this.state === 'playing') {
      this.deliver(mt.tick(now));
      this.sendLanes();
      this.sendGates();
      if (!mt.isOver() && now - this.lastSnap >= this.cfg.snapEveryMs && mt.confirmedTime(now) >= 0) {
        this.lastSnap = now;
        // 遅らせて見せるための記録（いちばん長い遅れ＋余裕だけ持つ）
        this.hist.push({ t: mt.v.now, views: mt.views() });
        const keep = Math.max(this.cfg.spectateDelayMs, ...this.members.map((x) => x.view?.spectateDelayMs ?? 0)) + 2000;
        while (this.hist.length > 0 && this.hist[0]!.t < mt.v.now - keep) this.hist.shift();
        this.sendLag();
        this.broadcast({ type: 'snap', t: mt.v.now, views: this.views() });
      }
      this.afterMatchStep();
    }
    // ランクマッチの待ち行列：人数がそろったら・時間が来たら（ゴーストの記録を取り終えるか打ち切りまで待って）始める
    if (this.ranked && this.state === 'lobby' && this.queueSince !== null && this.humanCount() > 0) {
      this.fillBots(now);
      const at = this.fillAt()!;
      const ready = this.ghostLoad !== 'loading' || now >= at + this.cfg.ghostFetchTimeoutMs;
      if (this.humanCount() >= this.cfg.maxPlayers || (now >= at && ready)) this.startMatch();
    }
    // 待合室・結果で切れたままの人は抜ける
    if (this.state !== 'playing') {
      const gone = this.members.filter((m) => m.kind === 'human' && m.conn === null && m.lostAt !== null && now - m.lostAt >= this.cfg.reconnectHoldMs);
      if (gone.length > 0) {
        this.members = this.members.filter((m) => !gone.includes(m));
        this.fixHost();
        this.broadcastRoom();
      }
    }
    if (this.reservation && this.reservation.until <= now) this.reservation = null;
    // 誰もつながっていない部屋を閉じる（人が1人もいなければすぐ、切れた人の席があれば emptyCloseMs 後）
    // ランクマッチの部屋は、受付が券を出してから最初の人が来るまで（ticketTtlMs）は閉じない
    const waitingFirst = this.ranked && this.unused && now - this.bornAt < this.cfg.ticketTtlMs;
    if (waitingFirst || this.reservation !== null || this.members.some((m) => m.kind === 'human' && m.conn !== null)) {
      this.emptySince = null;
      return true;
    }
    this.emptySince ??= now;
    const humans = this.members.some((m) => m.kind === 'human');
    if (humans && now - this.emptySince < this.cfg.emptyCloseMs) return true;
    this.reset();
    this.closed = true;
    this.gone();
    return false;
  }

  private broadcastRoom(): void {
    this.broadcast({ type: 'room', room: this.info() });
  }

  private broadcast(msg: ServerMsg): void {
    const s = JSON.stringify(msg);
    for (const m of this.members) if (m.conn) safeSend(m.conn, s);
  }
}

function send(conn: Conn, msg: ServerMsg): void {
  safeSend(conn, JSON.stringify(msg));
}

function safeSend(conn: Conn, s: string): void {
  try {
    conn.send(s);
  } catch {
    /* 切れかけの接続 */
  }
}
