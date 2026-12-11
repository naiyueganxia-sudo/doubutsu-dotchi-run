import type { CpuLevel } from '../core/config.ts';
import { defaultOnlineConfig, GUARD_KEYS, PROTOCOL_VERSION, type DevPrefs, type OnlineConfig } from './config.ts';
import { parseServerMsg, type ClientMsg, type CreateRoomResponse, type ErrorCode, type Role, type RoomInfo, type RoomMode, type SeatTag, type ServerMsg } from './protocol.ts';
import { OnlineVersusSession } from './session.ts';
import { ONLINE_VERSION } from './setup.ts';
import { TimeSync } from './timeSync.ts';
import type { AnimalId } from '../render/animals.ts';

/**
 * プライベートルーム・ランクマッチの接続（ブラウザ側）。DOM 非依存（WebSocket・fetch・時計は差し替えられる）。
 * 画面担当はこれを使って待合室・待ち行列・対戦画面を作る（docs/online-design.md 8章・12章）。
 *
 *   const c = new OnlineClient({ base: 'http://127.0.0.1:8795' });
 *   c.on('room', (room) => …);              // 待合室・待ち行列の表示を更新（room.mode・room.fillAt）
 *   c.on('start', (session) => …);          // 対戦の画面へ（session は VersusSession と同じ形）
 *   c.on('end', (session) => …);            // 結果へ（session.v.standings()、session.tags で席の中身）
 *   c.on('error', (code, msg) => …);
 *   const code = await c.createRoom('cat');  // または c.joinRoom('1234', null) ／ c.joinRanked('cat')
 */

/** WebSocket のうち使う部分（ブラウザの WebSocket・テストの偽物） */
export interface WsLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface OnlineClientDeps {
  /** サーバーの場所（例：http://127.0.0.1:8795）。空ならオンラインは使えない */
  base: string;
  fetch?: typeof fetch;
  makeSocket?: (url: string) => WsLike;
  /** performance.now() と同じ基準の時計 */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  cfg?: OnlineConfig;
  /**
   * 開発者画面の値（見え方・待ち時間。試遊で比べる）。hello で送る。サーバーが ALLOW_DEV_PREFS のときだけ効く。
   * 見え方はその人だけ、待ち時間・席の見せ方はランクマッチの部屋の最初の人のもの
   */
  dev?: DevPrefs;
  /**
   * 名前なしの端末の鍵を覚えておく場所（ランクマッチ。16.2④）。省くとブラウザの localStorage（使えなければ覚えない）
   */
  device?: { get(): string | null; set(key: string): void };
  /**
   * Turnstile（人か機械かの確認）の答えを用意する（画面担当がウィジェットで作る。サイトキーは cfg.turnstileSiteKey）。
   * ランクマッチに並ぶたびに呼ぶ（答えは1回しか使えない）。null・省略なら送らない（サーバーが確認を求めていれば断られる）
   */
  human?: () => Promise<string | null>;
}

const DEVICE_STORE_KEY = 'kanjiRun.onlineDevice';

/** ブラウザの localStorage（使えなければ何もしない） */
function localDeviceStore(): { get(): string | null; set(key: string): void } {
  return {
    get: () => {
      try {
        return globalThis.localStorage?.getItem(DEVICE_STORE_KEY) ?? null;
      } catch {
        return null;
      }
    },
    set: (k) => {
      try {
        globalThis.localStorage?.setItem(DEVICE_STORE_KEY, k);
      } catch {
        /* 覚えられない（プライベートブラウズなど） */
      }
    },
  };
}

export type ConnStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

type Handlers = {
  room: (room: RoomInfo) => void;
  /** 伏せていた席の中身が届いた（ランクマッチの結果。end より先に届く） */
  reveal: (tags: SeatTag[]) => void;
  start: (session: OnlineVersusSession) => void;
  end: (session: OnlineVersusSession) => void;
  error: (code: ErrorCode | 'network', msg: string) => void;
  status: (status: ConnStatus) => void;
};

/** つなぎ直さない失敗 */
const FATAL: readonly string[] = ['notFound', 'full', 'playing', 'version', 'closed', 'origin', 'locked', 'watchLate', 'tooMany', 'otherTab', 'human', 'ticket'];
/** ランクマッチの試合の部屋に入れなかった（始まった・いっぱい・券が古い）：受付へ戻ってやり直す */
const RANKED_RETRY: readonly string[] = ['full', 'playing', 'ticket', 'closed'];
const OPEN = 1;

export class OnlineClient {
  readonly cfg: OnlineConfig;
  readonly sync: TimeSync;
  status: ConnStatus = 'idle';
  room: RoomInfo | null = null;
  /** 部屋の中の自分の番号 */
  member: number | null = null;
  code: string | null = null;
  session: OnlineVersusSession | null = null;
  /** つないでいる先（プライベートルーム／ランクマッチ） */
  mode: RoomMode = 'private';
  /** 入るときに選んだ 走る／観戦（入ったあとは room の自分の role が正） */
  private wantRole: Role = 'play';

  private readonly base: string;
  private readonly dev: DevPrefs | null;
  private readonly deps: Required<Omit<OnlineClientDeps, 'base' | 'cfg' | 'dev' | 'human'>> & Pick<OnlineClientDeps, 'human'>;
  private ws: WsLike | null = null;
  private key: string | null = null;
  private hostKey: string | null = null;
  private animal: AnimalId | null = null;
  private tries = 0;
  private leaving = false;
  private fatal = false;
  private pingTimer: unknown = null;
  private retryTimer: unknown = null;
  private pingsSent = 0;
  /** ランクマッチ：受付につないでいる（goto を待っている）。false なら試合の部屋（code が部屋の名前） */
  private atLobby = false;
  /** ランクマッチ：試合の部屋に入る券と、受付へ戻った回数 */
  private ticket: string | null = null;
  private lobbyTries = 0;
  /** 受付に送る Turnstile の答え */
  private humanToken: string | null = null;
  /** 並び直し・退室で古い非同期の続きを捨てるため */
  private flow = 0;
  private handlers: { [K in keyof Handlers]: Handlers[K][] } = { room: [], reveal: [], start: [], end: [], error: [], status: [] };

  constructor(deps: OnlineClientDeps) {
    this.cfg = deps.cfg ?? defaultOnlineConfig();
    this.base = deps.base.replace(/\/+$/, '');
    this.dev = deps.dev && Object.keys(deps.dev).length > 0 ? { ...deps.dev } : null;
    this.sync = new TimeSync(this.cfg.syncKeep);
    this.deps = {
      fetch: deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a)),
      makeSocket: deps.makeSocket ?? ((url: string) => new WebSocket(url) as unknown as WsLike),
      now: deps.now ?? (() => performance.now()),
      setTimer: deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
      device: deps.device ?? localDeviceStore(),
      human: deps.human,
    };
  }

  get enabled(): boolean {
    return this.base !== '';
  }

  /** 自分がホストか */
  get isHost(): boolean {
    return this.room !== null && this.member !== null && this.room.host === this.member;
  }

  on<K extends keyof Handlers>(type: K, fn: Handlers[K]): () => void {
    (this.handlers[type] as Handlers[K][]).push(fn);
    return () => {
      const a = this.handlers[type] as Handlers[K][];
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    };
  }

  private emit<K extends keyof Handlers>(type: K, ...args: Parameters<Handlers[K]>): void {
    for (const fn of [...this.handlers[type]]) (fn as (...a: Parameters<Handlers[K]>) => void)(...args);
  }

  private setStatus(s: ConnStatus): void {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }

  // ---- 部屋に入る・出る ----

  /** 自分の 走る／観戦（部屋に入っていなければ入るときの選択） */
  get role(): Role {
    const m = this.room?.members.find((x) => x.id === this.member);
    return m ? m.role : this.wantRole;
  }

  /** 部屋を作って入る（自分がホスト。role 'watch' なら観戦席のホスト）。合言葉を返す */
  async createRoom(animal: AnimalId | null, role: Role = 'play'): Promise<string> {
    this.wantRole = role;
    const res = await this.deps.fetch(`${this.base}/api/online/rooms${this.devQuery()}`, { method: 'POST' });
    if (res.status === 429) throw new Error('少し待ってから、もう一度ためしてね');
    if (!res.ok) throw new Error(`うまく部屋を作れませんでした。もう一度ためしてね（${res.status}）`);
    const body = (await res.json()) as CreateRoomResponse;
    this.hostKey = body.hostKey;
    this.open('private', body.code, animal);
    return body.code;
  }

  /**
   * 合言葉の部屋に入る。role 'watch' は観戦席（走らずに見るだけ。8人の枠に数えない）。
   * 観戦席なら対戦中でも途中から入れる（走る人は待合室のときだけ）
   */
  joinRoom(code: string, animal: AnimalId | null, role: Role = 'play'): void {
    this.wantRole = role;
    this.hostKey = null;
    this.open('private', code, animal);
  }

  /**
   * ランクマッチの待ち行列に入る（見知らぬ人と。8人そろうか rankedWaitMs で、足りない席をゴースト・CPU で埋めて始まる）。
   * やめるときは leave()（待ち中のキャンセル）。結果からもう一度並ぶときは again()
   */
  joinRanked(animal: AnimalId | null): void {
    if (this.ws && this.ws.readyState === OPEN) this.send({ type: 'leave' });
    this.wantRole = 'play';
    this.hostKey = null;
    this.lobbyTries = 0;
    this.toLobby(animal);
  }

  /**
   * ランクマッチの受付へ（16.4）：Turnstile の答えを用意してから受付につなぎ、goto を待つ。
   * goto が来たら試合の部屋につなぎ直す（handle の goto）
   */
  private toLobby(animal: AnimalId | null): void {
    this.open('ranked', 'lobby', animal, false);
    this.atLobby = true;
    this.ticket = null;
    const flow = this.flow;
    this.setStatus(this.lobbyTries === 0 ? 'connecting' : 'reconnecting');
    const go = (token: string | null) => {
      if (flow !== this.flow || this.leaving) return;
      this.humanToken = token;
      this.connect();
    };
    if (!this.deps.human) return go(null);
    this.deps.human().then(go, () => go(null));
  }

  /** 部屋を締め切る／開ける（ホスト。プライベートルームだけ。締めると新しい人は入れない。16.3） */
  lock(on: boolean): void {
    this.send({ type: 'lock', on });
  }

  /** 対戦中・結果のときに、観戦席として途中から入るのを許す／許さない（ホスト。16.3） */
  allowWatchLate(on: boolean): void {
    this.send({ type: 'watchLate', on });
  }

  /** ランクマッチ：足りない席を埋めて始まるまでの残り（ms）。待ち行列にいなければ null */
  fillLeft(): number | null {
    const at = this.room?.mode === 'ranked' && this.room.state === 'lobby' ? this.room.fillAt : null;
    if (at === null || at === undefined) return null;
    return Math.max(0, at - this.sync.serverTime(this.deps.now()));
  }

  private open(mode: RoomMode, code: string, animal: AnimalId | null, connect = true): void {
    this.close();
    this.flow += 1;
    this.atLobby = false;
    this.mode = mode;
    this.code = code;
    this.animal = animal;
    this.key = null;
    this.tries = 0;
    this.leaving = false;
    this.fatal = false;
    this.room = null;
    this.member = null;
    this.session = null;
    if (connect) this.connect();
  }

  /** 部屋を出る */
  leave(): void {
    if (this.ws && this.ws.readyState === OPEN) this.send({ type: 'leave' });
    this.leaving = true;
    this.flow += 1;
    this.close();
    this.room = null;
    this.member = null;
    this.session?.stop();
    this.session = null;
    this.setStatus('closed');
  }

  private close(): void {
    this.stopTimers();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close(1000, 'bye');
      } catch {
        /* すでに閉じている */
      }
    }
  }

  private stopTimers(): void {
    if (this.pingTimer !== null) this.deps.clearTimer(this.pingTimer);
    if (this.retryTimer !== null) this.deps.clearTimer(this.retryTimer);
    this.pingTimer = this.retryTimer = null;
  }

  /**
   * 開発者画面の回数制限の値（つなぐ前に Worker が見るので URL で渡す。サーバーが ALLOW_DEV_PREFS のときだけ効く）
   */
  private devQuery(): string {
    if (!this.dev) return '';
    const g: Record<string, unknown> = {};
    for (const k of GUARD_KEYS) if (this.dev[k] !== undefined) g[k] = this.dev[k];
    return Object.keys(g).length > 0 ? `?dev=${encodeURIComponent(JSON.stringify(g))}` : '';
  }

  private wsUrl(code: string): string {
    const ws = this.base.replace(/^http/, 'ws');
    const q = this.devQuery();
    if (this.mode !== 'ranked') return `${ws}/api/online/rooms/${code}/ws${q}`;
    return this.atLobby ? `${ws}/api/online/ranked/ws${q}` : `${ws}/api/online/ranked/rooms/${code}/ws${q}`;
  }

  private connect(): void {
    if (!this.code) return;
    this.setStatus(this.tries === 0 ? 'connecting' : 'reconnecting');
    const ws = this.deps.makeSocket(this.wsUrl(this.code));
    this.ws = ws;
    ws.onopen = () => {
      const hello: ClientMsg = { type: 'hello', proto: PROTOCOL_VERSION, ver: ONLINE_VERSION, animal: this.animal };
      if (this.key) hello.key = this.key;
      else if (this.hostKey) hello.hostKey = this.hostKey;
      if (this.dev) hello.dev = this.dev;
      if (this.wantRole === 'watch') hello.role = 'watch';
      if (this.mode === 'ranked' && this.atLobby) {
        const d = this.deps.device.get();
        if (d) hello.device = d;
        if (this.humanToken) hello.human = this.humanToken;
        this.humanToken = null; // 1回しか使えない
      } else if (this.mode === 'ranked' && !this.key && this.ticket) hello.ticket = this.ticket;
      this.send(hello);
      this.pingsSent = 0;
      this.ping();
    };
    ws.onmessage = (ev) => {
      const msg = parseServerMsg(ev.data);
      if (msg) this.handle(msg);
    };
    ws.onclose = () => this.lost();
    ws.onerror = () => {
      /* close が続いて来る */
    };
  }

  private lost(): void {
    this.stopTimers();
    this.ws = null;
    if (this.leaving || this.fatal) {
      this.setStatus('closed');
      return;
    }
    // 一度も入れていない（welcome 前）・あきらめる回数を超えた
    if (this.tries >= this.cfg.reconnectTries || (this.key === null && this.tries > 0)) {
      this.setStatus('closed');
      this.emit('error', 'network', 'サーバーにつながりません');
      return;
    }
    const d = this.cfg.reconnectDelaysMs;
    const wait = d[Math.min(this.tries, d.length - 1)] ?? 1000;
    this.tries += 1;
    this.setStatus('reconnecting');
    this.retryTimer = this.deps.setTimer(() => {
      this.retryTimer = null;
      this.connect();
    }, wait);
  }

  /** 時刻合わせの ping（最初は短い間隔で syncSamples 回、その後 syncEveryMs ごと） */
  private ping(): void {
    if (!this.ws || this.ws.readyState !== OPEN) return;
    this.send({ type: 'ping', c: this.deps.now() });
    this.pingsSent += 1;
    const next = this.pingsSent < this.cfg.syncSamples ? 150 : this.cfg.syncEveryMs;
    this.pingTimer = this.deps.setTimer(() => {
      this.pingTimer = null;
      this.ping();
    }, next);
  }

  private send(m: ClientMsg): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) return; // 切れている間の入力は捨てる（戻ったら sync で合わせる）
    ws.send(JSON.stringify(m));
  }

  // ---- 待合室の操作 ----

  /** 待合室で 走る／観戦 を切り替える（スタート前だけ。プライベートルームだけ） */
  setRole(role: Role): void {
    this.wantRole = role;
    this.send({ type: 'role', role });
  }

  setAnimal(animal: AnimalId | null): void {
    this.animal = animal;
    this.send({ type: 'animal', animal });
  }

  /** bot を足す（ホスト）。level を省くと core が強さを混ぜる */
  addBot(level?: CpuLevel): void {
    this.send({ type: 'addBot', bot: level ? { kind: 'cpu', level } : { kind: 'cpu' } });
  }

  /** ゴーストの bot（ランキングの記録から。記録が取れなければ普通の CPU になる）。ghostId は口だけ（今は無視） */
  addGhost(ghostId?: string): void {
    this.send({ type: 'addBot', bot: ghostId ? { kind: 'ghost', ghostId } : { kind: 'ghost' } });
  }

  removeBot(member: number): void {
    this.send({ type: 'removeBot', member });
  }

  start(): void {
    this.send({ type: 'start' });
  }

  /** 結果から：プライベートルームは同じメンバーで待合室へ（ホスト）、ランクマッチは待ち行列に並び直す */
  again(): void {
    if (this.mode === 'ranked') return this.joinRanked(this.animal);
    this.send({ type: 'again' });
  }

  // ---- サーバーから ----

  private handle(msg: ServerMsg): void {
    switch (msg.type) {
      case 'welcome':
        this.key = msg.key;
        this.member = msg.member;
        this.room = msg.room;
        this.tries = 0;
        this.setStatus('open');
        this.emit('room', msg.room);
        return;
      case 'room': {
        const was = this.room?.state;
        this.room = msg.room;
        if (msg.room.state === 'lobby' && was !== 'lobby') this.session = null;
        this.emit('room', msg.room);
        return;
      }
      case 'pong':
        this.sync.add(msg.c, msg.s, this.deps.now());
        return;
      case 'start':
        this.session?.stop();
        this.session = new OnlineVersusSession(msg.match, this.sync, (m) => this.send(m), this.cfg, msg.gates);
        this.emit('start', this.session);
        return;
      case 'sync': {
        const same = this.session && this.session.match.id === msg.match.id;
        if (!same) {
          this.session = new OnlineVersusSession(msg.match, this.sync, (m) => this.send(m), this.cfg);
          this.session.applySync(msg);
          this.emit('start', this.session);
        } else this.session!.applySync(msg);
        if (this.session!.v.isOver()) this.emit('end', this.session!);
        return;
      }
      case 'ev': {
        const s = this.session;
        if (!s) return;
        const wasOver = s.v.isOver();
        s.onServer(msg);
        if (!wasOver && s.v.isOver()) this.emit('end', s);
        return;
      }
      case 'snap':
      case 'adjust':
      case 'lanes':
      case 'lag':
      case 'lagTail':
      case 'gates':
      case 'course':
        this.session?.onServer(msg);
        return;
      case 'reveal':
        this.session?.onServer(msg);
        this.emit('reveal', msg.tags);
        return;
      case 'goto': {
        // 受付から：試合の部屋へつなぎ直す（端末の鍵を覚えておく）
        if (this.mode !== 'ranked' || !this.atLobby) return;
        this.deps.device.set(msg.device);
        const animal = this.animal;
        this.open('ranked', msg.room, animal, false);
        this.ticket = msg.ticket;
        this.connect();
        return;
      }
      case 'sping':
        this.send({ type: 'spong', s: msg.s });
        return;
      case 'error':
        // ランクマッチ：試合の部屋に入れなかった（入る前に始まった・いっぱい）→ 受付からやり直す
        if (this.mode === 'ranked' && !this.atLobby && this.key === null && RANKED_RETRY.includes(msg.code) && this.lobbyTries < this.cfg.lobbyRetries) {
          this.lobbyTries += 1;
          this.toLobby(this.animal);
          return;
        }
        if (FATAL.includes(msg.code)) this.fatal = true;
        this.emit('error', msg.code, msg.msg);
        return;
    }
  }
}
