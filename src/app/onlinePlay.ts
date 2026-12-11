import type { Lane } from '../core/config.ts';
import type { Game, GameEvent } from '../core/game.ts';
import type { OnlineClient } from '../online/client.ts';
import type { OnlineVersusSession } from '../online/session.ts';
import type { PauseRecord } from './play.ts';
import type { RivalEvent, SeatTagLike, VersusLike, VersusViewLike } from './versusPlay.ts';

/**
 * プライベートルームの対戦1回（オンライン担当の OnlineVersusSession）を、CPU 対戦の VersusSession と同じ形で app.ts から使うためのつなぎ。DOM 非依存。
 * 違い（online-report.md 3章）：自分の席は session.me・一時停止なし・観戦のとばしなし・走り出しはサーバーの時刻（countdownLeft）・相手のレーンは見えない。
 * 再接続でオンライン担当の OnlineClient が session を作り直すことがあるので、いつも client の今の session を見る（なくなったら最後のもの）
 */
export class OnlinePlay implements VersusLike {
  readonly online = true;
  readonly pauses: PauseRecord[] = [];
  private readonly client: OnlineClient;
  private last: OnlineVersusSession;

  constructor(client: OnlineClient, session: OnlineVersusSession) {
    this.client = client;
    this.last = session;
  }

  /** 今の対戦（client が作り直していればそちら。同じ対戦＝対戦の ID（match.id）が同じものだけ。Q-46 ⑤：シードは対戦中は来ない） */
  get s(): OnlineVersusSession {
    const c = this.client.session;
    if (c && c !== this.last && c.match.id === this.last.match.id) this.last = c;
    return this.last;
  }

  get me(): number {
    return this.s.me;
  }
  /** 観戦席（プライベートルームで走らずに見るだけ。席がないので me は -1、view に自分はいない。docs/online-design.md 15章） */
  get watching(): boolean {
    return this.s.watching;
  }
  get v(): VersusViewLike {
    return this.s.v;
  }
  get game(): Game {
    return this.s.game;
  }
  get clock(): { timeF: number; running: boolean } {
    return this.s.clock;
  }
  get running(): boolean {
    return this.s.running;
  }
  get meDone(): boolean {
    return this.s.meDone;
  }
  get paused(): boolean {
    return false;
  }
  get presses(): number {
    return this.s.presses;
  }
  /** サーバーが明かした席の中身（ランクマッチで伏せている間は null。rankedBotDisplay 'result' なら結果の直前に届く） */
  get tags(): readonly SeatTagLike[] | null {
    return this.s.tags;
  }
  /** 対戦のシード（Q-46 ⑤：対戦が終わってから届く。それまで null） */
  get seed(): number | null {
    return this.s.courseSeed;
  }
  /** 届いていないゲートを待っている（自分の Game がそのゲートの手前で止まっている） */
  get waiting(): boolean {
    return this.s.waiting;
  }
  /** 通信をつなぎ直している */
  get reconnecting(): boolean {
    return this.client.status === 'reconnecting';
  }
  /** 0 から続けて届いたゲートの数（観戦席は、最初のゲートが届くまで「待機中です」） */
  get gatesReceived(): number {
    return this.s.gatesReceived;
  }

  /** 走り出しはサーバーの開始時刻で決まる（画面の READY? の代わりに countdownLeft） */
  begin(): void {}
  countdownLeft(realMs: number): number {
    return this.s.countdownLeft(realMs);
  }
  press(lane: Lane, realMs: number): boolean {
    return this.s.press(lane, realMs);
  }
  frame(realMs: number): GameEvent[] {
    return this.s.frame(realMs);
  }
  drainOthers(): RivalEvent[] {
    return this.s.drainOthers();
  }
  /** 一時停止はない（時計はサーバーと共通。タブを隠しても進む：O-13） */
  pause(): void {}
  resume(): void {}
  stop(): void {
    this.s.stop();
  }
  skipToEnd(): boolean {
    return false;
  }
}
