import { parseDevPrefs, PROTOCOL_VERSION, type OnlineConfig } from '../../src/online/config.ts';
import { ERROR_TEXT, parseClientMsg, type ErrorCode, type ServerMsg } from '../../src/online/protocol.ts';
import { ONLINE_VERSION } from '../../src/online/setup.ts';
import type { Conn } from './room.ts';
import { checkDeviceKey, makeDeviceKey, makeTicket } from './sign.ts';

/**
 * ランクマッチの受付（docs/online-design.md 12章・16.4）。実行環境に依存しない。
 * 待ち行列と対戦そのものは、試合ごとの部屋（RoomCore の mode 'ranked'。Durable Object は 'ranked:<部屋>'）が持つ。
 * 受付がするのは次だけ（重い処理を1か所に集めないため。O-16 の案B、2026-12-08 採用）：
 * 1. hello を受けて、Turnstile（人か機械かの確認）を確かめる（16.2④。turnstile の設定しだい）
 * 2. 名前なしの端末の鍵を確かめる。なければ新しく出す（署名つき）
 * 3. 「いま人を集めている部屋」を決め（なければ作る）、その部屋に入る券（部屋・端末・期限つき）を渡す（goto）
 * ブラウザは goto を受けたら、その部屋につなぎ直して券つきの hello を送る。
 * 部屋が人を集めるのをやめたら（始まった・閉じた）、部屋が closed(部屋) で知らせてくる。
 */
export interface LobbyDeps {
  now: () => number;
  /** 推測されにくい英数字（端末の id・部屋の名前に使う） */
  randomKey: () => string;
  /** 署名の秘密の値（部屋と同じ） */
  secret: string;
  /** Turnstile の答えを確かめる（Cloudflare の siteverify）。なければ確かめない（TURNSTILE_SECRET が空のとき） */
  verifyHuman?: (token: string, ip: string | null) => Promise<boolean>;
  allowDev?: boolean;
  log?: (msg: string) => void;
  /**
   * 人を集めている部屋が変わった（Durable Object の保存領域に置く。受付は人がつないでいない間に休むので、
   * メモリだけだと起き直したときに忘れて、2人目が別の部屋に入ってしまう）
   */
  saveFilling?: (room: string | null) => void;
}

export class RankedLobby {
  readonly cfg: OnlineConfig;
  private readonly deps: LobbyDeps;
  /** いま人を集めている部屋の名前 */
  private filling: string | null = null;
  /** 確かめている途中の接続（切れたら答えない） */
  private readonly pending = new Set<Conn>();

  constructor(cfg: OnlineConfig, deps: LobbyDeps) {
    this.cfg = cfg;
    this.deps = deps;
  }

  /** いま人を集めている部屋（テスト・開発者画面用） */
  get fillingRoom(): string | null {
    return this.filling;
  }

  /** 保存しておいた「人を集めている部屋」に戻す（Durable Object が起き直したとき） */
  restore(room: string | null): void {
    this.filling = room;
  }

  /** 部屋が人を集めるのをやめた（始まった・閉じた） */
  closed(room: string): void {
    if (this.filling !== room) return;
    this.filling = null;
    this.deps.saveFilling?.(null);
  }

  message(conn: Conn, raw: unknown): void {
    const msg = parseClientMsg(raw);
    if (msg?.type === 'ping') return send(conn, { type: 'pong', c: msg.c, s: this.deps.now() });
    if (!msg || msg.type !== 'hello') return fail(conn, 'badMessage');
    if (this.pending.has(conn)) return;
    if (msg.proto !== PROTOCOL_VERSION || msg.ver !== ONLINE_VERSION) return fail(conn, 'version');
    const dev = this.deps.allowDev && msg.dev ? parseDevPrefs(msg.dev) : null;
    const mode = dev?.turnstile ?? this.cfg.turnstile;
    const known = checkDeviceKey(this.deps.secret, msg.device);
    const needHuman = this.deps.verifyHuman !== undefined && (mode === 'always' || (mode === 'newDevice' && known === null));
    if (!needHuman) return this.admit(conn, known);
    if (!msg.human) return fail(conn, 'human');
    this.pending.add(conn);
    const verify = this.deps.verifyHuman!;
    let p: Promise<boolean>;
    try {
      p = verify(msg.human, conn.ip ?? null);
    } catch {
      p = Promise.resolve(false);
    }
    p.then(
      (ok) => ok,
      () => false,
    ).then((ok) => {
      if (!this.pending.delete(conn)) return; // 待つ間に切れた
      if (!ok) return fail(conn, 'human');
      this.admit(conn, known);
    });
  }

  disconnect(conn: Conn): void {
    this.pending.delete(conn);
  }

  /** 端末の鍵（なければ出す）と、人を集めている部屋の券を渡す */
  private admit(conn: Conn, known: string | null): void {
    const id = known ?? this.newId();
    const device = makeDeviceKey(this.deps.secret, id);
    if (this.filling === null) {
      this.filling = `r${this.newId().slice(0, 20)}`;
      this.deps.saveFilling?.(this.filling);
    }
    const ticket = makeTicket(this.deps.secret, this.filling, id, this.deps.now() + this.cfg.ticketTtlMs);
    send(conn, { type: 'goto', room: this.filling, ticket, device });
  }

  private newId(): string {
    return this.deps.randomKey().replace(/[^0-9a-zA-Z]/g, '').slice(0, 40);
  }
}

function send(conn: Conn, msg: ServerMsg): void {
  try {
    conn.send(JSON.stringify(msg));
  } catch {
    /* 切れかけの接続 */
  }
}

function fail(conn: Conn, code: ErrorCode): void {
  send(conn, { type: 'error', code, msg: ERROR_TEXT[code] });
  conn.close(4000, code);
}
