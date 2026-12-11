/**
 * 時刻合わせ（docs/online-design.md 3.2）。DOM 非依存。
 * ping を送った時刻 c（ブラウザの時計）と、pong のサーバーの時計 s、受け取った時刻 r から
 * 往復 rtt = r − c、ずれ = s − (c + rtt/2)。直近の標本のうち rtt が最小のもの（同じなら新しいもの）のずれを使う。
 */

export interface SyncSample {
  rtt: number;
  offset: number;
}

export class TimeSync {
  private samples: SyncSample[] = [];
  private readonly keep: number;

  constructor(keep = 12) {
    this.keep = Math.max(1, keep);
  }

  /** 標本の数 */
  get count(): number {
    return this.samples.length;
  }

  /** ずれが分かったか */
  get ready(): boolean {
    return this.samples.length > 0;
  }

  /** pong を受け取った。c = 送った時刻、s = サーバーの時計、r = 受け取った時刻（c・r は同じブラウザの時計） */
  add(c: number, s: number, r: number): void {
    const rtt = r - c;
    if (!Number.isFinite(rtt) || rtt < 0 || !Number.isFinite(s)) return;
    this.samples.push({ rtt, offset: s - (c + rtt / 2) });
    if (this.samples.length > this.keep) this.samples.shift();
  }

  private best(): SyncSample | null {
    let b: SyncSample | null = null;
    for (const x of this.samples) if (!b || x.rtt <= b.rtt) b = x; // 同じなら新しい標本
    return b;
  }

  /** サーバーの時計 − ブラウザの時計（分からなければ 0） */
  get offset(): number {
    return this.best()?.offset ?? 0;
  }

  /** いちばん小さい往復時間（分からなければ null） */
  get rtt(): number | null {
    return this.best()?.rtt ?? null;
  }

  /** ブラウザの時計 local のときのサーバーの時計 */
  serverTime(local: number): number {
    return local + this.offset;
  }
}
