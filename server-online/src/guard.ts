import type { OnlineConfig } from '../../src/online/config.ts';

/**
 * 接続元（IP）ごとの回数制限（docs/online-design.md 16.2③・16.3）。実行環境に依存しない。
 * Durable Object（index.ts の Guard）を IP ごとに1つ作り（名前 'ip:<IP>'）、つなぐ前に Worker が check を呼ぶ。
 * 1分ごとの窓で数える（窓は最初の1回から1分）。合言葉の間違いが多すぎたら、しばらく部屋に入るのを断る。
 *
 * - create：部屋を作る（ipCreatePerMin）
 * - join：プライベートルーム・ランクマッチの試合につなぐ（ipJoinPerMin。つなぎ直しも数える）。合言葉の間違いで止められているときは断る
 * - queue：ランクマッチの受付につなぐ（ipQueuePerMin）
 * - codeFail：合言葉の間違いを数える（codeFailPerMin を超えたら codeFailBlockMs のあいだ join を断る）
 */
export type GuardKind = 'create' | 'join' | 'queue';
export type GuardLimits = Pick<OnlineConfig, 'codeFailPerMin' | 'codeFailBlockMs' | 'ipCreatePerMin' | 'ipJoinPerMin' | 'ipQueuePerMin'>;

export interface GuardResult {
  ok: boolean;
  /** 断ったとき、あと何 ms で入れるようになるか */
  retryMs: number;
}

const WINDOW = 60_000;

export interface GuardState {
  /** 窓ごとの回数：[窓の始まり, 回数] */
  counts: Record<string, [number, number]>;
  /** この時刻まで join を断る */
  blockedUntil: number;
}

export class GuardCore {
  state: GuardState = { counts: {}, blockedUntil: 0 };

  private bump(name: string, now: number): number {
    const c = this.state.counts[name];
    if (!c || now - c[0] >= WINDOW) {
      this.state.counts[name] = [now, 1];
      return 1;
    }
    c[1] += 1;
    return c[1];
  }

  private left(name: string, now: number): number {
    const c = this.state.counts[name];
    return c ? Math.max(0, c[0] + WINDOW - now) : 0;
  }

  /** 1回ぶん数えて、通してよいか */
  check(kind: GuardKind, lim: GuardLimits, now: number): GuardResult {
    if (kind === 'join' && now < this.state.blockedUntil) return { ok: false, retryMs: this.state.blockedUntil - now };
    const max = kind === 'create' ? lim.ipCreatePerMin : kind === 'join' ? lim.ipJoinPerMin : lim.ipQueuePerMin;
    const n = this.bump(kind, now);
    return n <= max ? { ok: true, retryMs: 0 } : { ok: false, retryMs: this.left(kind, now) };
  }

  /** 合言葉の間違いを1回数える。超えたら止める */
  codeFail(lim: GuardLimits, now: number): void {
    const n = this.bump('codeFail', now);
    if (n > lim.codeFailPerMin) this.state.blockedUntil = Math.max(this.state.blockedUntil, now + lim.codeFailBlockMs);
  }

  /** もう覚えておかなくてよい（窓も止めるのも過ぎた） */
  idle(now: number): boolean {
    return now >= this.state.blockedUntil && Object.values(this.state.counts).every(([t]) => now - t >= WINDOW);
  }
}
