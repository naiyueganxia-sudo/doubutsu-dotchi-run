/**
 * 効果音（WebAudio で合成。音声ファイルは使わない）。ON/OFF 可。
 * iPhone の Safari ではユーザー操作の中で unlock() を呼ぶ必要がある。
 */
/** 全体の大きさ（音量 1 のとき。前からの値） */
const MASTER = 0.32;

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  enabled = true;
  /** 効果音の音量（0〜1。1＝今までの大きさ。BGM とは別のつまみ。ユーザー決定 2026-12-10） */
  private vol = 1;

  get volume(): number {
    return this.vol;
  }

  set volume(v: number) {
    this.vol = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 1));
    if (this.master) this.master.gain.value = MASTER * this.vol;
  }

  /** BGM（src/audio/bgm.ts）と AudioContext を共有するための読み取り口。unlock() 前は null */
  get audioContext(): AudioContext | null {
    return this.ctx;
  }

  unlock(): void {
    try {
      if (!this.ctx) {
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        this.ctx = new AC();
        this.master = this.ctx.createGain();
        this.master.gain.value = MASTER * this.vol;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
  }

  private tone(freq: number, start: number, dur: number, type: OscillatorType, vol: number, slideTo?: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.enabled || this.vol <= 0) return;
    const t = ctx.currentTime + start;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private noise(start: number, dur: number, vol: number, hp = 1200): void {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.enabled || this.vol <= 0) return;
    const t = ctx.currentTime + start;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = hp;
    const g = ctx.createGain();
    g.gain.value = vol;
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t);
  }

  /** 正解：ポンッ。コンボで少しずつ高くなる */
  correct(combo: number): void {
    const k = Math.min(combo, 20);
    const base = 620 * Math.pow(2, (k % 12) / 24);
    this.noise(0, 0.05, 0.25, 2500);
    this.tone(base, 0, 0.08, 'triangle', 0.5, base * 1.5);
    this.tone(base * 1.5, 0.05, 0.1, 'sine', 0.3);
  }

  /** 不正解：バリアが割れる */
  wrong(): void {
    this.noise(0, 0.22, 0.45, 1800);
    this.tone(420, 0, 0.18, 'square', 0.15, 160);
    this.tone(180, 0.02, 0.25, 'sawtooth', 0.2, 90);
  }

  recover(): void {
    [0, 4, 7, 12].forEach((n, i) => this.tone(660 * Math.pow(2, n / 12), i * 0.05, 0.12, 'sine', 0.35));
  }

  bonus(): void {
    [0, 7, 12, 16, 19].forEach((n, i) => this.tone(784 * Math.pow(2, n / 12), i * 0.045, 0.12, 'triangle', 0.35));
    this.noise(0.2, 0.15, 0.12, 6000);
  }

  levelUp(): void {
    [0, 2, 4, 7, 12].forEach((n, i) => this.tone(523 * Math.pow(2, n / 12), i * 0.05, 0.12, 'square', 0.16));
  }

  /** ミス後の停止の 2・1（控えめ）と再開（last） */
  stopTick(last: boolean): void {
    this.tone(last ? 988 : 620, 0, last ? 0.16 : 0.07, 'triangle', last ? 0.3 : 0.2);
  }

  countdown(last: boolean): void {
    this.tone(last ? 1046 : 660, 0, last ? 0.25 : 0.1, 'triangle', 0.4);
  }

  gameOver(): void {
    this.noise(0, 0.35, 0.4, 900);
    [12, 7, 3, 0].forEach((n, i) => this.tone(392 * Math.pow(2, n / 12), 0.15 + i * 0.13, 0.22, 'triangle', 0.35));
  }

  /** ランクマッチの待ち：席にだれかが入ってきた（ポポン） */
  seatJoin(): void {
    this.tone(700, 0, 0.07, 'triangle', 0.28, 980);
    this.tone(1046, 0.07, 0.1, 'sine', 0.24);
  }

  /** ランクマッチの待ち：席からだれかが抜けた（控えめ） */
  seatLeave(): void {
    this.tone(520, 0, 0.12, 'sine', 0.14, 330);
  }

  // ---- Phase 4 で足した音（ユーザー決定 2026-12-10。どれも短く軽く。見た目・判定には関係しない） ----

  /** 一時停止：ふわっと下がる2音 */
  pause(): void {
    this.tone(660, 0, 0.08, 'sine', 0.16);
    this.tone(495, 0.08, 0.12, 'sine', 0.14);
  }

  /** 再開（カウントダウンの前）：上がる2音 */
  resume(): void {
    this.tone(495, 0, 0.07, 'sine', 0.14);
    this.tone(660, 0.07, 0.1, 'sine', 0.16);
  }

  /** 結果画面（ふつう）：やさしい和音 */
  result(): void {
    this.tone(523, 0, 0.22, 'triangle', 0.16);
    this.tone(659, 0.05, 0.22, 'triangle', 0.14);
    this.tone(784, 0.1, 0.3, 'triangle', 0.14);
  }

  /** 自己ベスト更新：明るいファンファーレ */
  best(): void {
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, i * 0.09, 0.14, 'square', 0.12));
    this.tone(1318, 0.38, 0.4, 'triangle', 0.2);
    this.noise(0.38, 0.25, 0.05, 4000);
  }

  /** 対戦で1位：ファンファーレ（自己ベストより短く） */
  win(): void {
    [659, 784, 1046].forEach((f, i) => this.tone(f, i * 0.1, 0.14, 'square', 0.12));
    this.tone(1318, 0.32, 0.35, 'triangle', 0.2);
  }

  /** 対戦でほかの人が脱落した：控えめな下がる音 */
  rivalOut(): void {
    this.tone(440, 0, 0.1, 'sine', 0.1, 300);
  }

  click(): void {
    this.tone(880, 0, 0.04, 'sine', 0.2);
  }

  move(): void {
    this.tone(300, 0, 0.04, 'sine', 0.08, 420);
  }
}
