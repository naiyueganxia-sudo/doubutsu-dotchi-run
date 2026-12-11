import type { Lane } from '../core/config.ts';
import type { Game, GameEvent } from '../core/game.ts';
import type { PlayerInfo, PlayerState, PlayerView, Standing } from '../core/versus.ts';
import type { OnlineConfig } from './config.ts';
import type { ClientMsg, LaneMark, MatchInfo, OnlineEvent, SeatTag, ServerMsg } from './protocol.ts';
import type { GateFeed } from '../core/gateFeed.ts';
import type { GateContent } from '../core/types.ts';
import { newOwnGame, onlineFeedCourse, type OwnCourse } from './setup.ts';
import type { TimeSync } from './timeSync.ts';

/**
 * オンライン対戦1回ぶんのブラウザ側（docs/online-design.md 4章）。DOM 非依存。
 * CPU 対戦の VersusSession（src/app/versusPlay.ts）と同じ形にしてある：
 *   game / frame(realMs) / press(lane, realMs) / drainOthers() / running / meDone / stop() / clock.timeF / v
 * 違い：自分の席 me は 0 とは限らない。pause・skipToEnd はない（時計はサーバーと共通で止められない）。
 *
 * - 自分の走りは自分の Game で予測する（入力したらすぐ動き、正誤もすぐ出る）
 * - コースはシードから作らない：サーバーが配ったゲートだけを持つ GateFeed で走る（Q-46 ⑤・19章）。まだ届いていないゲートの手前では
 *   Game が待つ（waiting）。シードは対戦が終わってから courseSeed に届く
 * - 入力はサーバーへも送る。サーバーが時刻を寄せた・受け付けなかった（adjust）ら、自分の Game を作り直す
 * - 相手はサーバーのスナップショットを補間して表示（renderDelayMs 遅れ）。相手のレーンは届かない
 * - realMs はすべて performance.now() と同じ基準（TimeSync の標本と同じ時計）
 */

interface Sent {
  seq: number;
  /** 自分の Game で受け付けた時刻 */
  t: number;
  lane: Lane;
  /** サーバーが決めた時刻（undefined = 知らせなし＝そのまま、null = 受け付けなかった） */
  eff?: number | null;
}

interface Snap {
  t: number;
  views: PlayerView[];
}

/** 遅らせた相手の様子（サーバーの lag） */
interface LagSnap extends Snap {
  delay: number;
  x: (number | null)[];
}

export class OnlineVersusSession {
  readonly match: MatchInfo;
  /** 自分の席（観戦席は -1） */
  readonly me: number;
  /** 観戦席（走らずに見るだけ。席・自分の Game の進行・入力はない。相手は脱落した人の観戦と同じく遅らせて届く） */
  readonly watching: boolean;
  readonly v: OnlineVersusView;
  readonly cfg: OnlineConfig;
  game: Game;
  presses = 0;
  /** 作り直した回数（確認用） */
  rebuilds = 0;
  /**
   * 席の中身（人間・ゴースト・CPU）。null = 伏せている（ランクマッチの対戦中。結果の前に reveal で届く）。
   * プライベートルームは最初から入っている
   */
  tags: SeatTag[] | null;

  /**
   * コース全体のシード（対戦が終わってから 'course' で届く。それまで null）。結果・記録で普通のコースに作り直すとき用
   */
  courseSeed: number | null = null;

  private readonly own: OwnCourse & { feed: GateFeed };
  private readonly sync: TimeSync;
  private readonly sendMsg: (m: ClientMsg) => void;
  private sent: Sent[] = [];
  private nextSeq = 0;
  private others: OnlineEvent[] = [];
  private stopped = false;
  private mt = -Infinity;
  private mtF = -Infinity;
  /** 作り直しで新たに出た終了イベント（frame で返す） */
  private extra: GameEvent[] = [];

  constructor(match: MatchInfo, sync: TimeSync, send: (m: ClientMsg) => void, cfg: OnlineConfig, gates: readonly GateContent[] = []) {
    this.match = match;
    this.watching = match.you === null;
    this.me = match.you ?? -1;
    this.cfg = cfg;
    this.sync = sync;
    this.sendMsg = send;
    this.own = onlineFeedCourse();
    for (const g of gates) this.own.feed.push(g);
    this.game = newOwnGame(this.own);
    this.v = new OnlineVersusView(this, match.players, cfg);
    this.tags = match.tags ? match.tags.map((t) => ({ ...t })) : null;
  }

  /** 席 seat の中身（伏せていれば null） */
  tagOf(seat: number): SeatTag | null {
    return this.tags?.find((t) => t.seat === seat) ?? null;
  }

  // ---- 時計 ----

  /** 対戦の時刻（整数ms、単調）。開始前は負 */
  timeAt(realMs: number): number {
    const f = this.sync.serverTime(realMs) - this.match.startAt;
    if (f > this.mtF) this.mtF = f;
    const t = Math.floor(this.mtF);
    if (t > this.mt) this.mt = t;
    return this.mt;
  }

  /** CPU 対戦の GameClock と同じ読み方（timeF・now・running） */
  get clock(): { timeF: number; now: number; running: boolean } {
    return { timeF: Math.max(0, this.mtF), now: Math.max(0, this.mt), running: this.running };
  }

  /** 走り出すまでの残り（ms。0 なら走っている） */
  countdownLeft(realMs: number): number {
    return Math.max(0, -this.timeAt(realMs));
  }

  /** 対戦が続いている（自分が脱落していても観戦のあいだは true） */
  get running(): boolean {
    return !this.stopped && !this.v.isOver();
  }

  /** 自分が脱落した（または対戦が終わった）。観戦席はいつも true */
  get meDone(): boolean {
    return this.watching || this.game.isOver() || this.v.isOver();
  }

  get paused(): boolean {
    return false;
  }

  /** 自分の Game が、まだ届いていないゲートの手前で待っている（画面は「つなぎ直し中」と同じ見せ方。19章） */
  get waiting(): boolean {
    return !this.watching && this.running && this.game.waitingGate !== null;
  }

  /** 届いたゲート（0 から続けて届いている数） */
  get gatesReceived(): number {
    return this.own.feed.contiguous;
  }

  /** 配られたゲートを足す（'start'・'gates'・'sync'。次の frame で続きを判定する） */
  addGates(gates: readonly GateContent[]): void {
    for (const g of gates) this.own.feed.push(g);
  }

  // ---- 自分の操作と進行 ----

  /** レーン入力。受け付けたら true（開始前・脱落後・同じレーンは false） */
  press(lane: Lane, realMs: number): boolean {
    if (this.watching || !this.running || this.game.isOver()) return false;
    const t = this.timeAt(realMs);
    if (t < 0) return false;
    this.presses += 1;
    if (!this.game.input(lane, t)) return false;
    const ins = this.game.inputs;
    const eff = ins[ins.length - 1]!.t;
    const seq = this.nextSeq++;
    this.sent.push({ seq, t: eff, lane });
    this.sendMsg({ type: 'input', seq, t: eff, lane });
    return true;
  }

  /** フレームごとに呼ぶ。自分の GameEvent を返す */
  frame(realMs: number): GameEvent[] {
    const t = this.timeAt(realMs);
    if (this.running && t >= 0 && !this.watching) this.game.advanceTo(t);
    const ev = this.extra.length > 0 ? [...this.extra, ...this.game.drainEvents()] : this.game.drainEvents();
    this.extra = [];
    return ev;
  }

  /** 相手のできごと・脱落・終了（core の VersusEvent と同じ形）。自分の脱落（out）も入る */
  drainOthers(): OnlineEvent[] {
    const e = this.others;
    this.others = [];
    return e;
  }

  stop(): void {
    this.stopped = true;
  }

  // ---- サーバーから ----

  onServer(msg: ServerMsg): void {
    switch (msg.type) {
      case 'ev':
        for (const e of msg.events) {
          if (e.type === 'other' && e.player === this.me) continue; // 自分の正誤は予測で出している
          if (e.type === 'out') this.v.onOut(e);
          if (e.type === 'end') {
            this.v.onEnd(e);
            this.rebuild(e.t); // 勝者の得点は終了時刻で凍結。予測で先に進んだ分を消す
          }
          this.others.push(e);
        }
        return;
      case 'snap':
        this.v.addSnap({ t: msg.t, views: msg.views });
        return;
      case 'adjust': {
        const s = this.sent.find((x) => x.seq === msg.seq);
        if (!s) return;
        s.eff = msg.t;
        this.rebuild(null);
        return;
      }
      case 'sync':
        this.applySync(msg);
        return;
      case 'reveal':
        this.tags = msg.tags.map((t) => ({ ...t }));
        return;
      case 'lanes':
        this.v.addLanes(msg.add);
        return;
      case 'gates':
        this.addGates(msg.add);
        return;
      case 'course':
        this.courseSeed = msg.seed >>> 0;
        return;
      case 'lag':
        this.v.addLag({ t: msg.t, delay: msg.delay, views: msg.views, x: msg.x });
        return;
      case 'lagTail':
        for (const sn of msg.snaps) this.v.addLag({ ...sn, delay: msg.delay });
        return;
      default:
        return;
    }
  }

  /** 再接続：サーバーが受け付けた入力で作り直す。これまでの脱落・終了も反映する */
  applySync(msg: Extract<ServerMsg, { type: 'sync' }>): void {
    this.addGates(msg.gates);
    if (msg.match.tags) this.tags = msg.match.tags.map((t) => ({ ...t }));
    this.sent = msg.inputs.map((p) => ({ seq: p.seq, t: p.t, lane: p.lane }));
    this.nextSeq = Math.max(this.nextSeq, msg.nextSeq);
    let end: number | null = null;
    for (const e of msg.events) {
      if (e.type === 'out' && !this.v.hasOut(e.player)) {
        this.v.onOut(e);
        this.others.push(e);
      }
      if (e.type === 'end' && !this.v.isOver()) {
        this.v.onEnd(e);
        this.others.push(e);
        end = e.t;
      }
    }
    this.rebuild(end);
  }

  /**
   * 自分の Game を作り直す（サーバーの時刻で入力を入れ直し、今の時刻＝または until まで進める）。
   * 作り直しで出たイベントは捨てる。ただし新たに終了したら終了イベントだけ frame で返す。
   */
  private rebuild(until: number | null): void {
    const old = this.game;
    const g = newOwnGame(this.own);
    const limit = until ?? Math.max(0, this.mt);
    for (const s of this.sent) {
      if (s.eff === null) continue;
      const t = s.eff ?? s.t;
      if (t > limit) break;
      g.input(s.lane, t);
    }
    g.advanceTo(Math.max(0, limit));
    const evs = g.drainEvents();
    if (g.isOver() && !old.isOver()) this.extra.push(...evs.filter((e) => e.type === 'over'));
    this.game = g;
    this.rebuilds += 1;
  }

  /** 自分の終了時刻（終わっていなければ null） */
  ownEnd(): number | null {
    const g = this.game;
    return g.isOver() && g.overGate !== null ? g.gateTime(g.overGate) : null;
  }
}

/**
 * 画面用の対戦の見え方（core の Versus のうち画面が使う部分と同じ形）。
 * players / view(t) / standings() / winners() / isOver() / laneX() / now
 */
export class OnlineVersusView {
  readonly players: readonly PlayerInfo[];
  status: 'playing' | 'over' = 'playing';
  endedAt: number | null = null;

  private readonly s: OnlineVersusSession;
  private readonly cfg: OnlineConfig;
  private snaps: Snap[] = [];
  private outs = new Map<number, { rank: number; t: number; gates: number; score: number }>();
  private standingsList: Standing[] = [];
  private winnersList: number[] = [];
  /** 相手が判定済みのゲートで通ったレーン（席ごと、ゲート番号順。サーバーが見せてよいぶんだけ届く） */
  private lanes: { lane: Lane; t: number }[][] = [];
  /** 遅らせた相手の様子（見え方が 'delayed' のときだけ届く） */
  private lag: LagSnap[] = [];

  constructor(s: OnlineVersusSession, players: readonly PlayerInfo[], cfg: OnlineConfig) {
    this.s = s;
    this.players = players;
    this.cfg = cfg;
  }

  get now(): number {
    return this.s.clock.now;
  }

  isOver(): boolean {
    return this.status === 'over';
  }

  hasOut(player: number): boolean {
    return this.outs.has(player);
  }

  onOut(e: Extract<OnlineEvent, { type: 'out' }>): void {
    this.outs.set(e.player, { rank: e.rank, t: e.t, gates: e.gates, score: e.score });
    this.standingsList.push({ id: e.player, rank: e.rank, state: 'out', t: e.t, gates: e.gates, score: e.score });
  }

  onEnd(e: Extract<OnlineEvent, { type: 'end' }>): void {
    this.status = 'over';
    this.endedAt = e.t;
    this.winnersList = [...e.winners];
    this.standingsList = [...e.standings];
  }

  addLag(sn: LagSnap): void {
    const last = this.lag[this.lag.length - 1];
    if (last && sn.t <= last.t) return;
    this.lag.push(sn);
    if (this.lag.length > 400) this.lag.shift();
  }

  /**
   * 遅らせた様子で相手を見せているか。対戦が終わっても、遅らせた時刻が終わりの時刻に追いつくまでは true
   * （画面は true のあいだ結果へ移らずに待つ。追いついたら最後の様子にもどる）
   */
  get lagging(): boolean {
    if (this.lag.length === 0) return false;
    if (!this.isOver()) return true;
    return this.endedAt !== null && this.lagR(this.now) < this.endedAt;
  }

  /** 相手の表示が今どれだけ遅れているか（ms。画面に「◯秒前」と出すとき用） */
  displayLagMs(t: number = this.now): number {
    if (this.lagging) return this.lag[this.lag.length - 1]!.delay + this.cfg.renderDelayMs;
    return this.delay(t);
  }

  /** 遅らせた様子の a・b（r の前後）と補間の割合 */
  private lagAt(r: number): { a: LagSnap; b: LagSnap | null; f: number } | null {
    const sn = this.lag;
    if (sn.length === 0) return null;
    let a: LagSnap | null = null;
    let b: LagSnap | null = null;
    for (const x of sn) {
      if (x.t <= r) a = x;
      else {
        b = x;
        break;
      }
    }
    if (!a) return { a: b!, b: null, f: 0 };
    return { a, b, f: b && b.t > a.t ? Math.min(1, (r - a.t) / (b.t - a.t)) : 0 };
  }

  private lagR(t: number): number {
    return t - this.lag[this.lag.length - 1]!.delay - this.cfg.renderDelayMs;
  }

  addLanes(add: readonly LaneMark[]): void {
    for (const [seat, g, lane, t] of add) {
      const a = (this.lanes[seat] ??= []);
      if (g === a.length) a.push({ lane, t });
      else if (g < a.length) a[g] = { lane, t };
    }
  }

  /** 席 seat について届いているレーンの数（確認用） */
  lanesKnown(seat: number): number {
    return this.lanes[seat]?.length ?? 0;
  }

  /**
   * 相手の表示の遅れ。走っている間は renderDelayMs、脱落したら spectRenderDelayMs へ少しずつ移る
   * （観戦ではゲートを通る前にそのレーンが届いているよう遅らせる。急に戻らないよう、遅れを足す間は相手が半分の速さで進む）
   */
  private delay(t: number): number {
    const base = this.cfg.renderDelayMs;
    const spect = Math.max(base, this.cfg.spectRenderDelayMs);
    if (this.s.watching) return spect;
    const end = this.s.ownEnd();
    if (end === null || spect === base) return base;
    return Math.min(spect, base + Math.max(0, t - end) * 0.5);
  }

  addSnap(sn: Snap): void {
    const last = this.snaps[this.snaps.length - 1];
    if (last && sn.t < last.t) return;
    this.snaps.push(sn);
    if (this.snaps.length > 40) this.snaps.shift();
  }

  standings(): Standing[] {
    return [...this.standingsList].sort((a, b) => a.rank - b.rank || a.id - b.id);
  }

  winners(): number[] {
    return this.isOver() ? [...this.winnersList] : [];
  }

  /** 相手の表示（スナップショットを補間。t − renderDelayMs の時点） */
  private otherAt(id: number, t: number): PlayerView {
    if (this.lagging) return this.otherLagAt(id, t);
    const info = this.players[id]!;
    const r = t - this.delay(t);
    const sn = this.snaps;
    let a: Snap | null = null;
    let b: Snap | null = null;
    for (const x of sn) {
      if (x.t <= r) a = x;
      else {
        b = x;
        break;
      }
    }
    // 対戦が終わったら最後のスナップショット（遅らせない）
    if (this.isOver() && sn.length > 0) {
      a = sn[sn.length - 1]!;
      b = null;
    }
    a ??= b;
    const va = a?.views[id];
    const base: PlayerView = va
      ? { ...va }
      : { ...info, state: 'run', D: -1, gates: 0, barrier: 0, score: 0, combo: 0, stopUntil: null, rank: null, endedAt: null };
    if (a && b && va && b.t > a.t) {
      const vb = b.views[id];
      if (vb) base.D = va.D + ((vb.D - va.D) * (r - a.t)) / (b.t - a.t);
    }
    // 確定した脱落・順位はイベントのほうを使う
    const o = this.outs.get(id);
    const st = this.standingsList.find((x) => x.id === id);
    if (st) {
      base.rank = st.rank;
      base.state = st.state === 'won' ? 'won' : 'out';
      base.score = st.score;
      base.endedAt = st.t;
    } else if (o) {
      base.rank = o.rank;
      base.state = 'out';
    }
    return base;
  }

  /** 遅らせた様子からの相手の表示。脱落・順位も、遅らせた時刻に来てから出す */
  private otherLagAt(id: number, t: number): PlayerView {
    const r = this.lagR(t);
    const p = this.lagAt(r)!;
    const va = p.a.views[id]!;
    const base: PlayerView = { ...va };
    const vb = p.b?.views[id];
    if (vb) base.D = va.D + (vb.D - va.D) * p.f;
    const o = this.outs.get(id);
    if (o && o.t <= r) {
      base.rank = o.rank;
      base.state = 'out';
    }
    return base;
  }

  /** 自分の表示（自分の Game から） */
  private ownAt(t: number): PlayerView {
    const s = this.s;
    const g = s.game;
    const info = this.players[s.me]!;
    const end = this.endedAt !== null ? this.endedAt : s.ownEnd();
    const tt = end !== null ? Math.min(t, end) : t;
    const st = this.standingsList.find((x) => x.id === s.me);
    const stop = !g.isOver() && !st ? g.stopAt(tt) : null;
    const state: PlayerState = st ? (st.state === 'won' ? 'won' : 'out') : g.isOver() ? 'out' : stop ? 'stop' : 'run';
    return {
      ...info,
      state,
      D: g.positionAt(tt),
      gates: g.nextGate,
      barrier: g.barrier,
      score: st ? st.score : g.score,
      combo: g.combo,
      stopUntil: stop ? stop.end : null,
      rank: st ? st.rank : (this.outs.get(s.me)?.rank ?? null),
      endedAt: st ? st.t : end,
    };
  }

  /** 画面用：全員の公開情報（t は描画の時刻。省略時は対戦の時計） */
  view(t: number = this.now): PlayerView[] {
    return this.players.map((p) => (p.id === this.s.me ? this.ownAt(t) : this.otherAt(p.id, t)));
  }

  /**
   * 横位置 0..1。自分は自分の Game から。相手は、サーバーから届いた「判定済みのゲートで通ったレーン」から作る（O-07）：
   * 前のゲートのレーンにいて、次のゲートの laneLeadMs 手前からそのレーンへ動く。次のゲートのレーンがまだ届いていなければ
   * 最後に分かっているレーンのまま（真ん中にはしない）。何も届いていなければ最初のレーン。
   * 時刻は相手の表示と同じだけ遅らせる（view(t) の前進位置と合う）。実際に動いた時刻・迷った動きは送らないので見た目だけの近似
   */
  laneX(viewer: number, target: number, t: number = this.now): number | null {
    if (viewer !== this.s.me) return null;
    if (target === this.s.me) {
      const end = this.endedAt ?? this.s.ownEnd();
      return this.s.game.mover.xAt(end !== null ? Math.min(t, end) : t);
    }
    if (!this.players[target]) return null;
    if (this.lagging) {
      const p = this.lagAt(this.lagR(t))!;
      const xa = p.a.x[target];
      const xb = p.b?.x[target];
      if (xa !== null && xa !== undefined) return xb !== null && xb !== undefined ? xa + (xb - xa) * p.f : xa;
    }
    const a = this.lanes[target] ?? [];
    const init: number = this.s.game.cfg.initialLane;
    if (this.isOver()) return a.length > 0 ? a[a.length - 1]!.lane : init;
    const r = t - this.delay(t);
    let k = 0;
    while (k < a.length && a[k]!.t <= r) k++;
    const cur: number = k > 0 ? a[k - 1]!.lane : init;
    const next = a[k];
    if (!next || next.lane === cur) return cur;
    const start = next.t - this.cfg.laneLeadMs;
    if (r <= start) return cur;
    const f = Math.min(1, (r - start) / Math.max(1, this.s.game.cfg.moveMs));
    return cur + (next.lane - cur) * f;
  }
}
