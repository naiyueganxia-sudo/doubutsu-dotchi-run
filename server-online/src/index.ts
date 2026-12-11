import { RankingClient } from '../../src/net/rankingClient.ts';
import { defaultOnlineConfig, GUARD_KEYS, parseDevPrefs, type OnlineConfig } from '../../src/online/config.ts';
import { ERROR_TEXT, isRoomCode, type CreateRoomResponse, type ErrorCode } from '../../src/online/protocol.ts';
import { GuardCore, type GuardKind, type GuardLimits, type GuardResult, type GuardState } from './guard.ts';
import { RankedLobby } from './ranked.ts';
import { RoomCore, type Conn, type GhostSource, type RoomDeps } from './room.ts';

/**
 * プライベートルームのサーバー（Cloudflare Workers ＋ Durable Objects ＋ WebSocket）。
 * 手元の `npm run online:dev`（wrangler dev）だけで使う。本番公開（deploy）・Cloudflare のリソース作成はしない。
 *
 * - POST /api/online/rooms             部屋を作る（合言葉を決めて予約し、{ code, hostKey } を返す）
 * - GET  /api/online/rooms/:code/ws    部屋へつなぐ（WebSocket）。最初に hello を送る
 * - GET  /api/online/ranked/ws         ランクマッチの受付へつなぐ（WebSocket）。hello を送ると goto（試合の部屋と入る券）が返る
 * - GET  /api/online/ranked/rooms/:id/ws  ランクマッチの試合の部屋（待ち行列＋対戦。部屋ごとの Durable Object）。券つきの hello を送る
 *
 * 公開前の対策（docs/online-design.md 16章。①〜④を 2026-12-08 に採用）：
 * - つなぐ前に、接続元（IP）ごとの回数を Guard（IP ごとの Durable Object）で数える。超えたら断る（tooMany）
 * - ランクマッチは受付（Ranked）と試合（Room の 'ranked:<id>'）に分けた。受付は Turnstile・端末の鍵・入る券だけを扱う
 *
 * ゴーストの記録はランキングのサーバー（RANKING_API、手元は http://127.0.0.1:8789）の GET /api/ghosts から取る。
 *
 * Workers の型は使う部分だけここで定義する（@cloudflare/workers-types を入れないため）。
 */

interface DurableObjectId {
  toString(): string;
}
interface DurableObjectStub {
  fetch(req: Request | string, init?: RequestInit): Promise<Response>;
}
export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId, opts?: { locationHint?: string }): DurableObjectStub;
}
interface DurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  deleteAll(): Promise<void>;
}
interface DurableObjectState {
  storage: DurableObjectStorage;
}
interface CfWebSocket {
  accept(): void;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'message', fn: (ev: { data: unknown }) => void): void;
  addEventListener(type: 'close' | 'error', fn: () => void): void;
}
declare const WebSocketPair: { new (): { 0: CfWebSocket; 1: CfWebSocket } };

export interface Env {
  ROOMS: DurableObjectNamespace;
  /** ランクマッチの待ち行列（1つだけ。名前 'ranked'） */
  RANKED?: DurableObjectNamespace;
  /** 受け付ける呼び出し元（カンマ区切り。localhost・127.0.0.1 は常に可） */
  ALLOWED_ORIGINS?: string;
  /** ゴーストの記録を取るランキングのサーバー（空ならゴーストなし＝普通の CPU で埋める） */
  RANKING_API?: string;
  /** '1' なら開発者画面の値（hello の dev：見え方・待ち時間）を使う。手元の試遊だけ（公開するときは空に） */
  ALLOW_DEV_PREFS?: string;
  /** 接続元（IP）ごとの回数制限（IP ごとに1つ。名前 'ip:<IP>'） */
  GUARD?: DurableObjectNamespace;
  /** 署名の秘密の値（端末の鍵・入る券）。公開するときは wrangler secret で入れる。空ならランクマッチは使えない */
  SIGN_SECRET?: string;
  /** Turnstile の秘密のキー（空なら確かめない）。手元は Cloudflare 公開のテスト用（いつも通る） */
  TURNSTILE_SECRET?: string;
  /** '1'（本番）なら、本物の SIGN_SECRET・TURNSTILE_SECRET がそろうまでランクマッチを開かない（入れ忘れ・テスト用の値のまま公開するのを防ぐ） */
  REQUIRE_SECRETS?: string;
}

/** Cloudflare が公開している Turnstile のテスト用の秘密のキー（いつも通る／いつも落ちる／使い済み） */
const TURNSTILE_TEST_SECRET = /^[123]x0{31}AA$/;
/** 手元の wrangler.jsonc の仮の SIGN_SECRET */
const DEV_SIGN_SECRET = 'local-dev-only-not-a-secret';

/** ランクマッチを開けないなら、その理由（開けるなら null）。プライベートルームはこれに関係なく使える */
export function rankedBlocked(env: Pick<Env, 'SIGN_SECRET' | 'TURNSTILE_SECRET' | 'REQUIRE_SECRETS'>): string | null {
  if (!env.SIGN_SECRET) return 'SIGN_SECRET がない';
  if (env.REQUIRE_SECRETS !== '1') return null;
  if (env.SIGN_SECRET === DEV_SIGN_SECRET || env.SIGN_SECRET.length < 32) return 'SIGN_SECRET が手元用の値か短い（32文字以上）';
  if (!env.TURNSTILE_SECRET) return 'TURNSTILE_SECRET がない';
  if (TURNSTILE_TEST_SECRET.test(env.TURNSTILE_SECRET)) return 'TURNSTILE_SECRET がテスト用';
  return null;
}

const CFG: OnlineConfig = defaultOnlineConfig();

/** RANKING_API が設定にないときの通信先（手元のランキングのサーバー）。Worker の入口は関数・クラス以外を export できない */
const DEFAULT_RANKING_API = 'http://127.0.0.1:8789';

/**
 * ランキングのサーバーからゴーストの記録を取る（ブラウザと同じ RankingClient.fetchGhosts。版の違う応答は空になる）。
 * Workers の fetch は cache 指定を受けない版があるので外して渡す
 */
export function rankingGhostSource(base: string, timeoutMs: number, fetchFn: typeof fetch = (i, init) => fetch(i, init)): GhostSource {
  if (!base) return async () => null;
  const rc = new RankingClient({
    base,
    timeoutMs,
    fetch: (input, init) => {
      const { cache: _c, ...rest } = init ?? {};
      return fetchFn(input, rest);
    },
  });
  return (n, seed) => rc.fetchGhosts({ n, seed });
}

/** 接続ごとの情報（接続元と、そのときの回数制限の値） */
const CONN_INFO = new WeakMap<Conn, { ip: string | null; lim: GuardLimits }>();

function roomDeps(env: Env): RoomDeps {
  return {
    now: () => Date.now(),
    randomSeed,
    randomKey,
    log: (s) => console.log(s),
    ghosts: rankingGhostSource(env.RANKING_API ?? DEFAULT_RANKING_API, CFG.ghostFetchTimeoutMs),
    allowDev: env.ALLOW_DEV_PREFS === '1',
    secret: env.SIGN_SECRET || undefined,
    onCodeFail: (conn) => {
      const info = CONN_INFO.get(conn);
      if (info?.ip) void guardCall(env, info.ip, { op: 'fail', lim: info.lim });
    },
    rankedGone: (room) => {
      if (!env.RANKED) return;
      void env.RANKED.get(env.RANKED.idFromName('ranked'))
        .fetch(`https://ranked/closed?room=${encodeURIComponent(room)}`, { method: 'POST' })
        .catch(() => undefined);
    },
  };
}

/** Turnstile の答えを Cloudflare の siteverify で確かめる（16.2④。秘密のキーがなければ確かめない） */
export function turnstileVerifier(secret: string, timeoutMs: number, fetchFn: typeof fetch = (i, init) => fetch(i, init)): ((token: string, ip: string | null) => Promise<boolean>) | undefined {
  if (!secret) return undefined;
  return async (token, ip) => {
    const body: Record<string, string> = { secret, response: token };
    if (ip) body.remoteip = ip;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      const j = (await r.json()) as { success?: unknown };
      return j.success === true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** 回数制限の値（設定の既定。ALLOW_DEV_PREFS なら URL の dev で開発者画面の値を重ねる） */
export function guardLimits(url: URL, env: Env, cfg: OnlineConfig = CFG): GuardLimits {
  const lim: GuardLimits = { codeFailPerMin: cfg.codeFailPerMin, codeFailBlockMs: cfg.codeFailBlockMs, ipCreatePerMin: cfg.ipCreatePerMin, ipJoinPerMin: cfg.ipJoinPerMin, ipQueuePerMin: cfg.ipQueuePerMin };
  if (env.ALLOW_DEV_PREFS !== '1') return lim;
  const raw = url.searchParams.get('dev');
  if (!raw) return lim;
  let dev = null;
  try {
    dev = parseDevPrefs(JSON.parse(raw));
  } catch {
    dev = null;
  }
  if (dev) for (const k of GUARD_KEYS) if (dev[k] !== undefined) lim[k] = dev[k]!;
  return lim;
}

/** Guard（IP ごとの Durable Object）に聞く。Guard がない・IP が分からないときは通す */
async function guardCall(env: Env, ip: string | null, body: { op: 'check'; kind: GuardKind; lim: GuardLimits } | { op: 'fail'; lim: GuardLimits }): Promise<GuardResult> {
  if (!env.GUARD || !ip) return { ok: true, retryMs: 0 };
  try {
    const r = await env.GUARD.get(env.GUARD.idFromName(`ip:${ip}`)).fetch('https://guard/', { method: 'POST', body: JSON.stringify(body) });
    return (await r.json()) as GuardResult;
  } catch {
    return { ok: true, retryMs: 0 }; // 数えられないときは通す（遊べなくなるほうを避ける）
  }
}

/** WebSocket で断る（ブラウザは WebSocket の HTTP の状態を読めないので、つないでからエラーを送って閉じる） */
function wsRefuse(code: ErrorCode): Response {
  const pair = new WebSocketPair();
  const server = pair[1];
  server.accept();
  server.send(JSON.stringify({ type: 'error', code, msg: ERROR_TEXT[code] }));
  server.close(4000, code);
  return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit & { webSocket: CfWebSocket });
}

/** Durable Object へ渡す要求（接続元と回数制限の値を付ける） */
function forward(req: Request, url: string, ip: string | null, lim: GuardLimits): Request {
  const r = new Request(url, req);
  if (ip) r.headers.set('X-Client-IP', ip);
  r.headers.set('X-Guard-Limits', JSON.stringify(lim));
  return r;
}

/** 呼び出し元の確認（ランキングと同じ考え方：localhost・127.0.0.1 は常に可） */
export function originAllowed(origin: string | null, allowed: readonly string[]): boolean {
  if (origin === null) return false;
  try {
    const u = new URL(origin);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]') return true;
  } catch {
    return false;
  }
  return allowed.includes(origin);
}

function cors(origin: string): Record<string, string> {
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' };
}

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });
}

/** 推測されにくい文字列（再接続の鍵・ホストの鍵） */
export function randomKey(): string {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  let s = '';
  for (const x of b) s += x.toString(16).padStart(2, '0');
  return s;
}

function randomSeed(): number {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return b[0]! >>> 0;
}

function randomCode(len: number): string {
  const b = new Uint32Array(1);
  crypto.getRandomValues(b);
  return String(b[0]! % 10 ** len).padStart(len, '0');
}

/** Worker の入口（テストでは env.ROOMS に偽の Durable Object を渡す） */
export async function handleRequest(req: Request, env: Env, cfg: OnlineConfig = CFG): Promise<Response> {
  const url = new URL(req.url);
  const origin = req.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!originAllowed(origin, allowed)) return json({ error: 'origin' }, 403);
  const h = cors(origin!);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  const ip = req.headers.get('CF-Connecting-IP');
  const lim = guardLimits(url, env, cfg);

  if (url.pathname === '/api/online/rooms' && req.method === 'POST') {
    const g = await guardCall(env, ip, { op: 'check', kind: 'create', lim });
    if (!g.ok) return json({ error: 'tooMany', retryMs: g.retryMs }, 429, h);
    // 合言葉を決めて予約する（使われていたら別の合言葉で）
    for (let i = 0; i < 30; i++) {
      const code = randomCode(cfg.codeLength);
      const hostKey = randomKey();
      const stub = env.ROOMS.get(env.ROOMS.idFromName(`room:${code}`));
      const r = await stub.fetch(`https://room/reserve?code=${code}`, { method: 'POST', body: JSON.stringify({ hostKey }) });
      if (r.status === 200) return json({ code, hostKey } satisfies CreateRoomResponse, 200, h);
    }
    return json({ error: 'busy' }, 503, h);
  }

  const m = /^\/api\/online\/rooms\/([0-9]+)\/ws$/.exec(url.pathname);
  if (m && req.method === 'GET') {
    const code = m[1]!;
    if (!isRoomCode(code, cfg.codeLength)) return json({ error: 'code' }, 404, h);
    if (req.headers.get('Upgrade') !== 'websocket') return json({ error: 'upgrade' }, 426, h);
    const g = await guardCall(env, ip, { op: 'check', kind: 'join', lim });
    if (!g.ok) return wsRefuse('tooMany');
    const stub = env.ROOMS.get(env.ROOMS.idFromName(`room:${code}`));
    return stub.fetch(forward(req, `https://room/ws?code=${code}`, ip, lim));
  }

  if (url.pathname === '/api/online/ranked/ws' && req.method === 'GET') {
    if (!env.RANKED) return json({ error: 'notFound' }, 404, h);
    if (req.headers.get('Upgrade') !== 'websocket') return json({ error: 'upgrade' }, 426, h);
    const g = await guardCall(env, ip, { op: 'check', kind: 'queue', lim });
    if (!g.ok) return wsRefuse('tooMany');
    const stub = env.RANKED.get(env.RANKED.idFromName('ranked'), { locationHint: 'apac' });
    return stub.fetch(forward(req, 'https://ranked/ws', ip, lim));
  }

  const rm = /^\/api\/online\/ranked\/rooms\/([0-9A-Za-z]{1,40})\/ws$/.exec(url.pathname);
  if (rm && req.method === 'GET') {
    if (req.headers.get('Upgrade') !== 'websocket') return json({ error: 'upgrade' }, 426, h);
    const g = await guardCall(env, ip, { op: 'check', kind: 'join', lim });
    if (!g.ok) return wsRefuse('tooMany');
    const stub = env.ROOMS.get(env.ROOMS.idFromName(`ranked:${rm[1]}`));
    return stub.fetch(forward(req, `https://room/ws?ranked=${rm[1]}`, ip, lim));
  }
  return json({ error: 'notFound' }, 404, h);
}

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handleRequest(req, env);
  },
};

/**
 * 部屋（合言葉ごとに1つ）。状態はメモリだけ（止まると部屋は消える。試作）。
 * WebSocket は通常の accept（休止 API は使わない：対戦中はサーバーの時計で判定を進めるため常駐が要る）。
 */
export class Room {
  private core: RoomCore | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly env: Env;

  constructor(_state: unknown, env: Env) {
    this.env = env;
  }

  private room(code: string, ranked: boolean): RoomCore {
    this.core ??= new RoomCore(code, CFG, roomDeps(this.env), ranked ? 'ranked' : 'private');
    return this.core;
  }

  private ensureTimer(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      const c = this.core;
      if (!c || !c.tick() || !c.active) {
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
      }
    }, CFG.tickMs);
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    // プライベートルーム（code）か、ランクマッチの試合の部屋（ranked）
    const rid = url.searchParams.get('ranked');
    const code = rid ?? url.searchParams.get('code') ?? '';
    if (rid !== null ? !/^[0-9A-Za-z]{1,40}$/.test(rid) : !isRoomCode(code, CFG.codeLength)) return new Response('bad code', { status: 400 });
    const room = this.room(code, rid !== null);

    if (url.pathname === '/reserve' && req.method === 'POST') {
      let hostKey: unknown = null;
      try {
        hostKey = ((await req.json()) as { hostKey?: unknown }).hostKey;
      } catch {
        /* 形が違う */
      }
      if (typeof hostKey !== 'string') return new Response('bad', { status: 400 });
      if (!room.reserve(hostKey)) return new Response('used', { status: 409 });
      this.ensureTimer();
      return new Response('ok', { status: 200 });
    }

    if (url.pathname === '/ws') {
      const res = acceptWs(
        {
          message: (c, raw) => {
            room.message(c, raw);
            this.ensureTimer();
          },
          disconnect: (c) => room.disconnect(c),
        },
        req,
      );
      this.ensureTimer();
      return res;
    }
    return new Response('not found', { status: 404 });
  }
}

/** Worker から渡された接続元と回数制限の値 */
function connInfo(req: Request): { ip: string | null; lim: GuardLimits } {
  let lim: GuardLimits | null = null;
  try {
    lim = JSON.parse(req.headers.get('X-Guard-Limits') ?? 'null') as GuardLimits | null;
  } catch {
    lim = null;
  }
  return {
    ip: req.headers.get('X-Client-IP'),
    lim: lim ?? { codeFailPerMin: CFG.codeFailPerMin, codeFailBlockMs: CFG.codeFailBlockMs, ipCreatePerMin: CFG.ipCreatePerMin, ipJoinPerMin: CFG.ipJoinPerMin, ipQueuePerMin: CFG.ipQueuePerMin },
  };
}

/** 受け入れた WebSocket をつなぐ（Room・Ranked で共用） */
function acceptWs(target: { message(c: Conn, raw: unknown): void; disconnect(c: Conn): void }, req: Request): Response {
  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  server.accept();
  const info = connInfo(req);
  const conn: Conn = { send: (s) => server.send(s), close: (c, r) => server.close(c, r), ip: info.ip };
  CONN_INFO.set(conn, info);
  server.addEventListener('message', (ev) => target.message(conn, ev.data));
  server.addEventListener('close', () => target.disconnect(conn));
  server.addEventListener('error', () => target.disconnect(conn));
  return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: CfWebSocket });
}

/**
 * ランクマッチの受付（1つだけ。名前 'ranked'。docs/online-design.md 16.4）。
 * 待ち行列と対戦は試合ごとの部屋（Room の 'ranked:<id>'）が持つので、ここは時計を回さない。
 * 覚えるのは「人を集めている部屋」の名前だけ（保存領域に置く）。
 */
export class Ranked {
  private readonly lobby: RankedLobby | null;
  private readonly state: DurableObjectState;
  private loaded = false;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    const blocked = rankedBlocked(env);
    if (blocked !== null) console.log(`ranked: ${blocked}ので、ランクマッチは使えません`);
    this.lobby = blocked === null && env.SIGN_SECRET
      ? new RankedLobby(CFG, {
          now: () => Date.now(),
          randomKey,
          secret: env.SIGN_SECRET,
          verifyHuman: turnstileVerifier(env.TURNSTILE_SECRET ?? '', CFG.turnstileTimeoutMs),
          allowDev: env.ALLOW_DEV_PREFS === '1',
          log: (s) => console.log(s),
          saveFilling: (room) => void (room === null ? this.state.storage.deleteAll() : this.state.storage.put('filling', room)).catch(() => undefined),
        })
      : null;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (!this.loaded) {
      // 休んでいる間に忘れた「人を集めている部屋」を戻す
      this.lobby?.restore((await this.state.storage.get<string>('filling')) ?? null);
      this.loaded = true;
    }
    if (url.pathname === '/closed') {
      this.lobby?.closed(url.searchParams.get('room') ?? '');
      return new Response('ok');
    }
    if (url.pathname !== '/ws') return new Response('not found', { status: 404 });
    const lobby = this.lobby;
    if (!lobby) return wsRefuse('unsupported');
    return acceptWs({ message: (c, raw) => lobby.message(c, raw), disconnect: (c) => lobby.disconnect(c) }, req);
  }
}

/**
 * 接続元（IP）ごとの回数制限（IP ごとに1つ。docs/online-design.md 16.2③・16.3）。
 * 数えた値は Durable Object の保存領域にも置く（休んで起き直しても止めた状態を忘れないため）
 */
export class Guard {
  private readonly core = new GuardCore();
  private readonly state: DurableObjectState;
  private loaded = false;

  constructor(state: DurableObjectState, _env: Env) {
    this.state = state;
  }

  async fetch(req: Request): Promise<Response> {
    if (!this.loaded) {
      this.core.state = (await this.state.storage.get<GuardState>('g')) ?? this.core.state;
      this.loaded = true;
    }
    let body: { op?: unknown; kind?: unknown; lim?: unknown } = {};
    try {
      body = (await req.json()) as typeof body;
    } catch {
      return new Response('bad', { status: 400 });
    }
    const lim = (body.lim ?? null) as GuardLimits | null;
    if (!lim) return new Response('bad', { status: 400 });
    const now = Date.now();
    let res: GuardResult = { ok: true, retryMs: 0 };
    if (body.op === 'fail') this.core.codeFail(lim, now);
    else if (body.kind === 'create' || body.kind === 'join' || body.kind === 'queue') res = this.core.check(body.kind, lim, now);
    if (this.core.idle(now)) await this.state.storage.deleteAll();
    else await this.state.storage.put('g', this.core.state);
    return new Response(JSON.stringify(res), { headers: { 'Content-Type': 'application/json' } });
  }
}
