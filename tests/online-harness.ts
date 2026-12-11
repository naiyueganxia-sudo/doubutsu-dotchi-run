import type { Lane } from '../src/core/config.ts';
import { OnlineClient, type WsLike } from '../src/online/client.ts';
import { defaultOnlineConfig, type DevPrefs, type OnlineConfig } from '../src/online/config.ts';
import type { OnlineVersusSession } from '../src/online/session.ts';
import { RankedLobby } from '../server-online/src/ranked.ts';
import { RoomCore, type Conn, type GhostSource, type RoomDeps } from '../server-online/src/room.ts';

/**
 * オンライン対戦のテスト用の模擬環境：仮想の時計で、本物の OnlineClient と本物の RoomCore（ランクマッチは RankedLobby）を
 * 遅延つきの偽の WebSocket でつなぐ（通信・サーバーの実行環境なしで全体を動かす）。
 */

export class Sim {
  now = 0;
  private q: { t: number; n: number; fn: () => void }[] = [];
  private n = 0;
  at(t: number, fn: () => void): { t: number; n: number; fn: () => void } {
    const e = { t: Math.max(t, this.now), n: this.n++, fn };
    this.q.push(e);
    return e;
  }
  cancel(e: unknown): void {
    this.q = this.q.filter((x) => x !== e);
  }
  /** 時刻 t まで進める（その時刻までの予定をすべて実行） */
  runUntil(t: number): void {
    for (;;) {
      let k = -1;
      for (let i = 0; i < this.q.length; i++) {
        const x = this.q[i]!;
        if (x.t <= t && (k < 0 || x.t < this.q[k]!.t || (x.t === this.q[k]!.t && x.n < this.q[k]!.n))) k = i;
      }
      if (k < 0) break;
      const e = this.q.splice(k, 1)[0]!;
      this.now = e.t;
      e.fn();
    }
    this.now = t;
  }
}

let keyN = 0;

/** サーバー側のつなぎ先（部屋・受付） */
interface Target {
  message(conn: Conn, raw: unknown): void;
  disconnect(conn: Conn): void;
}

/** 偽の WebSocket の対（ブラウザ側 FakeWs ↔ サーバー側 Conn）。片道 latency ms。つなぎ先は URL で決まる */
class FakeWs implements WsLike {
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  conn: Conn;
  readonly url: string;
  private env: TestEnv;
  private target: Target;
  latency: () => number;
  constructor(env: TestEnv, url: string, latency: () => number, ip: string) {
    this.env = env;
    this.url = url;
    this.target = env.route(url);
    this.latency = latency;
    const self = this;
    const target = this.target;
    this.conn = {
      ip,
      send(data: string) {
        if (self.readyState === 3) return;
        env.sim.at(env.sim.now + self.latency(), () => self.readyState === 1 && self.onmessage?.({ data }));
      },
      // サーバーから閉じる：先に送ったメッセージが届いてから閉じる
      close() {
        env.sim.at(env.sim.now + self.latency(), () => {
          if (self.readyState === 3) return;
          self.readyState = 3;
          self.onclose?.({});
          target.disconnect(self.conn);
        });
      },
    };
    env.sim.at(env.sim.now + this.latency(), () => {
      this.readyState = 1;
      this.onopen?.({});
    });
  }
  send(data: string): void {
    if (this.readyState !== 1) return;
    this.env.sim.at(this.env.sim.now + this.latency(), () => this.target.message(this.conn, data));
  }
  /** ブラウザから閉じる：先に送ったメッセージが届いてからサーバーに知らせる */
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.env.sim.at(this.env.sim.now + this.latency(), () => this.target.disconnect(this.conn));
  }
  /** 切断（両側に知らせる） */
  drop(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.target.disconnect(this.conn);
    this.env.sim.at(this.env.sim.now + 1, () => this.onclose?.({}));
  }
}

export interface TestClient {
  c: OnlineClient;
  /** ブラウザの時計のずれ（performance.now の基準は端末ごとに違う） */
  base: number;
  latency: number;
  sockets: FakeWs[];
}

export interface TestEnvOptions {
  /** ランクマッチ（受付 RankedLobby と試合ごとの部屋） */
  ranked?: boolean;
  /** ゴーストの記録 */
  ghosts?: GhostSource;
  /** 開発者画面の値（hello の dev）を使う */
  allowDev?: boolean;
  /** Turnstile の確かめ（なければ確かめない） */
  verifyHuman?: (token: string, ip: string | null) => Promise<boolean>;
  /** 署名の秘密の値（省くと 'test-secret'。null なら部屋は券を見ない） */
  secret?: string | null;
}

export interface TestClientOptions {
  /** Turnstile の答えを用意する */
  human?: () => Promise<string | null>;
  /** 端末の鍵の置き場所（省くとこのクライアントだけのもの。同じ端末の別タブを作るときに渡す） */
  device?: { get(): string | null; set(key: string): void };
  /** 接続元（IP） */
  ip?: string;
}

/** 端末の鍵の置き場所（メモリ） */
export function memoryDevice(): { key: string | null; get(): string | null; set(k: string): void } {
  const d = {
    key: null as string | null,
    get: () => d.key,
    set: (k: string) => {
      d.key = k;
    },
  };
  return d;
}

/** ランクマッチの受付と試合の部屋をまとめて見る（テスト用。今ある試合の部屋を作った順に） */
export interface RankedView {
  readonly core: RankedLobby;
  list(): RoomCore[];
  readonly active: boolean;
}

export class TestEnv {
  readonly sim = new Sim();
  readonly cfg: OnlineConfig;
  /** プライベートルームの部屋（ranked のときは使わない） */
  readonly room: RoomCore;
  /** ランクマッチの受付と試合の部屋（ranked のときだけ） */
  readonly lobby: RankedView | null;
  /** ランクマッチの試合の部屋（名前 → 部屋。閉じたものも残す＝本物の Durable Object と同じ） */
  readonly rankedRooms = new Map<string, RoomCore>();
  /** 合言葉の間違いを報告された接続元 */
  readonly codeFails: (string | null)[] = [];
  readonly logs: string[] = [];
  private seedN: number;
  private readonly deps: RoomDeps;
  private ipN = 0;

  constructor(code = '1234', seed = 12345, cfg: Partial<OnlineConfig> = {}, opts: TestEnvOptions = {}) {
    this.cfg = { ...defaultOnlineConfig(), ...cfg };
    this.seedN = seed;
    const secret = opts.secret === undefined ? 'test-secret' : opts.secret;
    const now = () => 1_000_000 + this.sim.now;
    const randomKey = () => `key${String(++keyN).padStart(8, '0')}`;
    const log = (s: string) => this.logs.push(s);
    let core: RankedLobby | null = null;
    this.deps = {
      now,
      randomSeed: () => this.seedN,
      randomKey,
      log,
      ghosts: opts.ghosts,
      allowDev: opts.allowDev,
      secret: secret ?? undefined,
      onCodeFail: (conn) => this.codeFails.push(conn.ip ?? null),
      rankedGone: (room) => core?.closed(room),
    };
    this.room = new RoomCore(code, this.cfg, this.deps);
    if (opts.ranked) {
      core = new RankedLobby(this.cfg, { now, randomKey, secret: secret ?? 'test-secret', verifyHuman: opts.verifyHuman, allowDev: opts.allowDev, log });
      const rooms = this.rankedRooms;
      const lobbyCore = core;
      this.lobby = {
        core: lobbyCore,
        list: () => [...rooms.values()].filter((r) => !r.closed),
        get active() {
          return [...rooms.values()].some((r) => !r.closed);
        },
      };
    } else this.lobby = null;
    // サーバーの時計（tickMs ごと）
    const tick = () => {
      this.room.tick();
      for (const r of this.rankedRooms.values()) r.tick();
      this.sim.at(this.sim.now + this.cfg.tickMs, tick);
    };
    this.sim.at(this.cfg.tickMs, tick);
  }

  /** URL からつなぎ先を決める（Worker の振り分けと同じ） */
  route(url: string): Target {
    if (/\/api\/online\/ranked\/ws/.test(url)) {
      if (!this.lobby) throw new Error('ranked ではない');
      return this.lobby.core;
    }
    const m = /\/api\/online\/ranked\/rooms\/([0-9A-Za-z]+)\/ws/.exec(url);
    if (m) {
      let r = this.rankedRooms.get(m[1]!);
      if (!r) {
        r = new RoomCore(m[1]!, this.cfg, this.deps, 'ranked');
        this.rankedRooms.set(m[1]!, r);
      }
      return r;
    }
    return this.room;
  }

  /** 対戦のシードを変える（次に始まる部屋から） */
  setSeed(seed: number): void {
    this.seedN = seed;
  }

  /**
   * 時刻を ms 進める。ゴーストの記録を取る通信（Promise）が途中で終わるよう、step ごとに待つ。
   * テストの中では runUntil の代わりにこれを使う（ゴーストを使うとき）
   */
  async advance(ms: number, step = 500): Promise<void> {
    const end = this.sim.now + ms;
    while (this.sim.now < end) {
      this.sim.runUntil(Math.min(end, this.sim.now + step));
      // ゴーストの記録・Turnstile の確かめ（すぐ解決する Promise）の続きを流す。タイマーは待たない（速さのため）
      for (let k = 0; k < 32; k++) await Promise.resolve();
    }
  }

  client(base: number, latency: number, dev?: DevPrefs, opts: TestClientOptions = {}): TestClient {
    const tc: TestClient = { c: null as unknown as OnlineClient, base, latency, sockets: [] };
    const ip = opts.ip ?? `10.0.0.${++this.ipN}`;
    tc.c = new OnlineClient({
      base: 'http://test',
      cfg: this.cfg,
      dev,
      device: opts.device ?? memoryDevice(),
      human: opts.human,
      now: () => base + this.sim.now,
      makeSocket: (url) => {
        const ws = new FakeWs(this, url, () => tc.latency, ip);
        tc.sockets.push(ws);
        return ws;
      },
      setTimer: (fn, ms) => this.sim.at(this.sim.now + ms, fn),
      clearTimer: (h) => this.sim.cancel(h),
      fetch: async () => {
        const hostKey = `host${String(++keyN).padStart(8, '0')}`;
        this.room.reserve(hostKey);
        return new Response(JSON.stringify({ code: this.room.code, hostKey }), { status: 200 });
      },
    });
    return tc;
  }

  /** 今つながっているソケットを切る */
  dropSocket(tc: TestClient): void {
    tc.sockets[tc.sockets.length - 1]?.drop();
  }
}

/**
 * 走る人のまね：前のゲートを通ったら、次のゲートの答え（missAt に入っていれば反対）へ動く。
 * フレームは frameMs ごと。キーを押した時刻はブラウザの時計。
 */
export function autoPlay(env: TestEnv, tc: TestClient, missAt: (gate: number) => boolean, frameMs = 16): void {
  let planned = -1;
  const step = () => {
    const s: OnlineVersusSession | null = tc.c.session;
    if (s && s.running) {
      const real = tc.base + env.sim.now;
      s.frame(real);
      const g = s.game;
      // ゲートはサーバーが少しずつ配る（Q-46 ⑤）。まだ届いていなければ、届いてから決める
      if (!g.isOver() && s.countdownLeft(real) === 0 && planned !== g.nextGate && g.hasGate(g.nextGate)) {
        const i = g.nextGate;
        const ans = g.gate(i).answerLane;
        const want = (missAt(i) ? 1 - ans : ans) as Lane;
        if (want !== g.mover.target) s.press(want, real);
        planned = i;
      }
      s.drainOthers();
    }
    env.sim.at(env.sim.now + frameMs, step);
  };
  env.sim.at(env.sim.now + frameMs, step);
}
