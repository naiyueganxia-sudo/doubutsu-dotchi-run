import { defaultVersusConfig, type Lane, type VersusConfig } from '../../src/core/config.ts';
import { botCheck, type BotCheckResult } from '../../src/online/botCheck.ts';
import type { GameEvent, InputRecord } from '../../src/core/game.ts';
import { replayVersus, Versus, type PlayerView, type PublicGameEvent, type VersusEntry, type VersusEvent } from '../../src/core/versus.ts';
import type { OnlineConfig } from '../../src/online/config.ts';
import type { OnlineEvent } from '../../src/online/protocol.ts';
import { onlineOwnCourse, onlineVersusSetup, skeletonFactory } from '../../src/online/setup.ts';
import { Tempo } from '../../src/core/tempo.ts';
import type { CourseSource, GateContent } from '../../src/core/types.ts';

/**
 * 対戦1回ぶんの進行（サーバーが判定の正本。docs/online-design.md 3.3）。実行環境に依存しない。
 * - 対戦の時刻 = サーバーの時計 − startAt。判定は確定時刻（対戦の時刻 − graceMs）までしか進めない
 * - 確定時刻より後の入力は時刻順にためて、確定時刻が来たら core の Versus.input に渡す
 * - 確定時刻を過ぎて届いた入力は core が現在時刻に寄せる → adjust で本人に知らせる
 */

export interface Adjust {
  seat: number;
  seq: number;
  /** サーバーで決まった入力時刻（null = 受け付けなかった） */
  t: number | null;
}

export interface TickResult {
  events: OnlineEvent[];
  adjusts: Adjust[];
}

interface Pending {
  seat: number;
  seq: number;
  /** 送られてきた時刻 */
  claimed: number;
  /** 判定に使う時刻（未来すぎる時刻は寄せる） */
  t: number;
  lane: Lane;
}

export type AcceptedInput = InputRecord & { seq: number };

/** 判定済みのゲートで通ったレーンと通過時刻 */
export interface JudgedLane {
  lane: Lane;
  t: number;
}

export class MatchRunner {
  readonly cfg: OnlineConfig;
  readonly seed: number;
  readonly startAt: number;
  readonly entries: readonly VersusEntry[];
  readonly v: Versus;
  /** 時間の上限を過ぎて打ち切った */
  timedOut = false;
  /** 終了時の照合の結果（null = まだ／しない） */
  verified: boolean | null = null;

  private pending: Pending[] = [];
  private readonly accepted: AcceptedInput[][];
  private readonly lastSeq: number[];
  private readonly recent: number[][];
  /** 脱落・終了のできごと（再接続した人に送る） */
  private readonly history: OnlineEvent[] = [];
  /** 席ごとの、判定済みのゲートで通ったレーン（ゲート番号順。O-07 の見せ方に使う） */
  private readonly judged: JudgedLane[][];
  /** 正解レーンを引くためのコース（全員同じコース。CPU の判定イベントにはレーンが含まれないので正誤から求める） */
  private answers: CourseSource | null = null;

  /** 順位の決め方（core の VersusConfig。rankTie・survivor は cfg の値。既定は core の既定） */
  readonly vcfg: VersusConfig;

  constructor(cfg: OnlineConfig, seed: number, entries: readonly VersusEntry[], startAt: number) {
    this.cfg = cfg;
    this.seed = seed >>> 0;
    this.entries = entries;
    this.startAt = startAt;
    this.vcfg = { ...defaultVersusConfig(), rankTie: cfg.rankTie, survivor: cfg.survivor };
    this.v = new Versus(onlineVersusSetup(this.seed, entries, this.vcfg));
    this.accepted = entries.map(() => []);
    this.lastSeq = entries.map(() => -1);
    this.recent = entries.map(() => []);
    this.judged = entries.map(() => []);
  }

  /** 席 seat が判定済みのゲートで通ったレーン（ゲート番号順） */
  judgedOf(seat: number): readonly JudgedLane[] {
    return this.judged[seat] ?? [];
  }

  private answerLane(index: number): Lane {
    // 骨組みのコース（問題を作らない。正解レーンは普通のコースと同じ。Q-41）
    this.answers ??= skeletonFactory()(this.seed, new Tempo(this.v.cfg), this.v.cfg);
    return this.answers.get(index).answerLane;
  }

  /**
   * 席 seat の本当の横位置 0..1（時刻 T）。人・CPU・ゴーストの全席（core の Versus.seatX：受け付けた入力の列でレーンの動きをたどり直す。
   * 過去の時刻・迷って戻る動き・移動の途中も正しい。O-07b）。見る人の制限はしないので、遅らせて・止めて使う
   */
  realX(seat: number, T: number): number {
    return this.v.seatX(seat, T);
  }

  /**
   * 判定レーンからの横位置の近似 0..1（時刻 T）：前のゲートのレーンにいて、次のゲートの laneLeadMs 手前からそのレーンへ動く。
   * ゲート番号 limit 以降のレーンは使わない（その手前で止める）
   */
  judgedX(seat: number, T: number, limit = Infinity): number {
    const j = this.judged[seat] ?? [];
    const n = Math.min(j.length, limit);
    let k = 0;
    while (k < n && j[k]!.t <= T) k++;
    const cur: number = k > 0 ? j[k - 1]!.lane : this.v.cfg.initialLane;
    const next = k < n ? j[k]! : undefined;
    if (!next || next.lane === cur) return cur;
    const start = next.t - this.cfg.laneLeadMs;
    if (T <= start) return cur;
    return cur + (next.lane - cur) * Math.min(1, (T - start) / Math.max(1, this.v.cfg.moveMs));
  }

  private record(seat: number, index: number, lane: Lane, t: number): void {
    const a = this.judged[seat];
    if (a && a.length === index) a.push({ lane, t });
  }

  isOver(): boolean {
    return this.v.isOver() || this.timedOut;
  }

  /** 対戦の時刻（サーバーの時計から） */
  matchTime(serverNow: number): number {
    return Math.floor(serverNow - this.startAt);
  }

  /** 確定時刻 */
  confirmedTime(serverNow: number): number {
    return this.matchTime(serverNow) - this.cfg.graceMs;
  }

  /** 席 seat が受け付けられた入力（再接続の sync 用） */
  inputsOf(seat: number): AcceptedInput[] {
    return [...(this.accepted[seat] ?? [])];
  }

  /** 席 seat が次に使うべき通し番号（再読み込みした人のため） */
  nextSeqOf(seat: number): number {
    return (this.lastSeq[seat] ?? -1) + 1;
  }

  /** これまでの脱落・終了 */
  pastEvents(): OnlineEvent[] {
    return [...this.history];
  }

  /** 画面用の公開情報（確定時刻の時点） */
  views(): PlayerView[] {
    return this.v.view(this.v.now);
  }

  /** 判定を確定時刻まで進める */
  tick(serverNow: number): TickResult {
    const out: TickResult = { events: [], adjusts: [] };
    if (this.isOver()) return out;
    const tc = this.confirmedTime(serverNow);
    if (tc < 0) return out;
    const limit = this.cfg.matchLimitMs;
    const until = Math.min(tc, limit);
    if (until > this.v.now || this.pending.length > 0) {
      this.pending.sort((a, b) => a.t - b.t || a.seat - b.seat || a.seq - b.seq);
      while (this.pending.length > 0 && this.pending[0]!.t <= until && !this.v.isOver()) this.apply(this.pending.shift()!, out);
      this.v.advanceTo(until);
    }
    if (this.v.isOver()) {
      for (const p of this.pending) out.adjusts.push({ seat: p.seat, seq: p.seq, t: null });
      this.pending = [];
    }
    this.collect(out);
    if (!this.v.isOver() && tc >= limit) this.timedOut = true;
    if (this.v.isOver() && this.cfg.verifyOnEnd && this.verified === null) this.verified = this.verify();
    return out;
  }

  /**
   * 席 seat の入力を受け取る（seq は本人の通し番号。同じ番号・古い番号は二重送信として無視）。
   * 先に確定時刻まで進めてから扱うので、返す TickResult にはその分のできごとも入る。
   * windowMs：ブラウザが言う時刻をどこまで前にさかのぼって認めるか（人ごとの幅。16.2①）。省くと graceMs（全員同じ）。
   * それより前を言ってきたら「今 − windowMs」に寄せる（adjust で本人に知らせる）
   */
  input(seat: number, seq: number, t: number, lane: Lane, serverNow: number, windowMs: number = this.cfg.graceMs): TickResult {
    const out = this.tick(serverNow);
    if (seat < 0 || seat >= this.entries.length || this.entries[seat]!.kind !== 'human') return out;
    if (seq <= this.lastSeq[seat]!) return out;
    this.lastSeq[seat] = seq;
    if (this.isOver()) {
      out.adjusts.push({ seat, seq, t: null });
      return out;
    }
    // 連打の制限（1秒あたり・ためる数）
    const now = serverNow;
    const rec = this.recent[seat]!;
    while (rec.length > 0 && rec[0]! <= now - 1000) rec.shift();
    const mine = this.pending.filter((p) => p.seat === seat).length;
    if (rec.length >= this.cfg.maxInputsPerSec || mine >= this.cfg.maxPending) {
      out.adjusts.push({ seat, seq, t: null });
      return out;
    }
    rec.push(now);
    const mt = this.matchTime(serverNow);
    const floor = mt - Math.max(0, Math.min(windowMs, this.cfg.graceMs));
    const tt = t > mt + this.cfg.futureTolMs ? mt : Math.max(t, floor);
    const p: Pending = { seat, seq, claimed: t, t: tt, lane };
    if (tt <= this.v.now) {
      // 確定時刻を過ぎて届いた：core が現在時刻（確定時刻）に寄せる
      this.apply(p, out);
      this.collect(out);
    } else this.pending.push(p);
    return out;
  }

  private apply(p: Pending, out: TickResult): void {
    const ok = this.v.input(p.seat, p.lane, p.t);
    if (!ok) {
      out.adjusts.push({ seat: p.seat, seq: p.seq, t: null });
      return;
    }
    const ins = this.v.ownGame(p.seat).inputs;
    const eff = ins[ins.length - 1]!.t;
    this.accepted[p.seat]!.push({ t: eff, lane: p.lane, seq: p.seq });
    if (eff !== p.claimed) out.adjusts.push({ seat: p.seat, seq: p.seq, t: eff });
  }

  private collect(out: TickResult): void {
    for (const e of this.v.drainEvents()) {
      if (e.type === 'own' && e.ev.type === 'gate') this.record(e.player, e.ev.index, e.ev.lane, e.ev.t);
      else if (e.type === 'other' && e.ev.type === 'gate') {
        // 判定レーン = 正解なら正解レーン、不正解なら反対（core の判定：correct = lane === answerLane）
        const ans = this.answerLane(e.ev.index);
        this.record(e.player, e.ev.index, e.ev.correct ? ans : ((1 - ans) as Lane), e.ev.t);
      }
      const o = toOnline(e);
      out.events.push(o);
      if (o.type !== 'other') this.history.push(o);
    }
  }

  /**
   * 対戦のあとの bot らしさ（人の席ごと。Q-53 ⑥・18章）。印をつけて数えるだけ。botCheck 'off' なら空。
   * 調べるのは、サーバーが受け付けた入力でたどった、その席の Game（判定・停止はサーバーのもの）
   */
  botChecks(): { seat: number; result: BotCheckResult }[] {
    if (this.cfg.botCheck === 'off' || !this.isOver()) return [];
    const out: { seat: number; result: BotCheckResult }[] = [];
    this.entries.forEach((e, seat) => {
      if (e.kind === 'human') out.push({ seat, result: botCheck(this.v.ownGame(seat), this.cfg) });
    });
    return out;
  }

  /**
   * Q-46 ⑤：時刻 t（対戦の時計）までに席 seat の人へ配っておくゲートの最後の番号（core の Versus.feedUntil。
   * その席の Game の位置で見る。確定前の停止はまだ入っていないので、位置は先に見積もられる＝配る側が少し先になる）
   */
  feedUntil(seat: number, t: number, lead: number): number {
    return this.v.feedUntil(seat, Math.max(0, t), lead);
  }

  /** 配るゲートの中身（from〜to。サーバーの普通のコース＝判定に使っているのと同じもの） */
  gateRange(from: number, to: number): GateContent[] {
    const c = this.content();
    const out: GateContent[] = [];
    for (let i = Math.max(0, from); i <= to; i++) out.push(c.get(i));
    return out;
  }

  private contentCourse: CourseSource | null = null;
  private content(): CourseSource {
    if (this.contentCourse) return this.contentCourse;
    const h = this.entries.findIndex((e) => e.kind === 'human');
    this.contentCourse = h >= 0 ? this.v.ownGame(h).course : onlineOwnCourse(this.seed).course;
    return this.contentCourse;
  }

  /** 受け付けた入力記録から replayVersus で最初から作り直し、順位が同じか */
  verify(): boolean {
    if (!this.v.isOver() || this.v.endedAt === null) return false;
    const logs = this.accepted.map((ins, player) => ({ player, inputs: ins.map(({ t, lane }) => ({ t, lane })) })).filter((l) => this.entries[l.player]!.kind === 'human');
    // 照合は骨組みのコースで（軽い検証 Q-41。結果は普通のコースと同じ）
    const r = replayVersus(onlineVersusSetup(this.seed, this.entries, this.vcfg, 'skeleton'), logs, this.v.endedAt);
    return r.isOver() && JSON.stringify(r.standings()) === JSON.stringify(this.v.standings());
  }
}

/** 他人に見せてよい形にする（レーン・正解レーン・移動遅延の推定を除く） */
export function toPublicEvent(ev: GameEvent): PublicGameEvent {
  if (ev.type !== 'gate') return ev;
  const { lane: _l, answerLane: _a, moveLate: _m, ...rest } = ev;
  return rest;
}

function toOnline(e: VersusEvent): OnlineEvent {
  switch (e.type) {
    case 'own':
      return { type: 'other', player: e.player, ev: toPublicEvent(e.ev) };
    case 'other':
      return e;
    case 'out':
      return e;
    case 'end':
      return e;
  }
}
