/**
 * BGM（WebAudio でその場で合成するオリジナル曲。音声ファイルは使わない）。
 *
 * - 16分音符の格子で、先読みスケジューラ（setInterval で約25msごとに、少し先までの音を予約）で鳴らす。
 * - 曲：ハ長調・8小節×2（A：はずむメロディ／B：1オクターブ下のやわらかいメロディ＋キラキラのアルペジオ）。
 *   コード進行 | C | Am | F | G | F | G | Em Am | Dm G |。
 * - 強さ（0〜1）でテンポと楽器の数が上がる。ゲームの速度倍率（最初の通過間隔 ÷ 今の通過間隔）から setSpeed で渡す。
 *   テンポ・楽器の変化は小節の頭で反映する（拍がずれない）。
 * - 状態：stopped / playing / paused / fading（stop(fadeMs) のフェードアウト中）。
 * - DOM・ゲーム本体（src/core）には依存しない。AudioContext は外から渡す（効果音と共有できる）。
 *
 * 数値はすべて仮値。BGM_DEFAULTS を opts で上書きできる。
 */

export type BgmMode = 'title' | 'play';
export type BgmState = 'stopped' | 'playing' | 'paused' | 'fading';
export type BgmVoice = 'lead' | 'lead2' | 'bass' | 'stab' | 'arp' | 'kick' | 'clap' | 'snare' | 'hat' | 'ohat' | 'crash';

/** 1小節の中の音（step・len は16分音符単位。打楽器は midi = 0） */
export interface BgmNote {
  voice: BgmVoice;
  step: number;
  len: number;
  midi: number;
  vel: number;
}

export interface BgmConfig {
  /** 全体の音量（0〜1） */
  volume: number;
  /** プレイ中・強さ0のテンポ */
  baseBpm: number;
  /** 強さ1のテンポ */
  maxBpm: number;
  /** タイトルのテンポ */
  titleBpm: number;
  /** テンポ = base + (max − base) × 強さ^tempoCurve */
  tempoCurve: number;
  /** 1小節で変えるテンポの上限（急に変わりすぎないように。0 以下なら一気に変える） */
  bpmStepPerBar: number;
  /** この速度倍率で強さ1になる（速度倍率1で強さ0） */
  speedFull: number;
  /** 楽器が増える強さのしきい値 */
  layers: {
    /** キックが4つ打ちになる */
    fourFloor: number;
    /** ハイハットが16分・ベースに装飾・8小節目にフィル */
    hat16: number;
    /** アルペジオ・オープンハイハット・4小節ごとのクラッシュ */
    arp: number;
  };
  /** ミス後の停止中（duck）：ローパスと音量 */
  duck: { cutoffHz: number; gain: number; attackMs: number; releaseMs: number };
  pauseFadeMs: number;
  resumeFadeMs: number;
  /** 半音単位の移調 */
  transpose: number;
  /** 楽器ごとの音量 */
  mix: Record<BgmVoice, number>;
  /** 先読みの長さ（秒）と予約の間隔（ms）。タイマーが lookaheadSec 以上遅れると、その間は音が抜ける */
  lookaheadSec: number;
  intervalMs: number;
}

export const BGM_DEFAULTS: BgmConfig = {
  volume: 0.5,
  baseBpm: 128,
  maxBpm: 160,
  titleBpm: 104,
  tempoCurve: 1,
  bpmStepPerBar: 8,
  speedFull: 4,
  layers: { fourFloor: 0.2, hat16: 0.45, arp: 0.7 },
  // スマホのスピーカーは低音が出ないので、強くこもらせると「曲が止まった」ように聞こえる。弱め
  duck: { cutoffHz: 1500, gain: 0.6, attackMs: 150, releaseMs: 400 },
  pauseFadeMs: 60,
  resumeFadeMs: 120,
  transpose: 0,
  mix: {
    lead: 0.09,
    lead2: 0.12,
    bass: 0.16,
    stab: 0.045,
    arp: 0.035,
    kick: 0.4,
    clap: 0.13,
    snare: 0.12,
    hat: 0.05,
    ohat: 0.05,
    crash: 0.07,
  },
  // 重いフレーム（メインスレッドの詰まり）でも途切れないよう長め。一時停止・ミュート・duck は音量側で即座に効くので、長くても遅れない
  lookaheadSec: 0.35,
  intervalMs: 25,
};

export type BgmOptions = Partial<Omit<BgmConfig, 'layers' | 'duck' | 'mix'>> & {
  layers?: Partial<BgmConfig['layers']>;
  duck?: Partial<BgmConfig['duck']>;
  mix?: Partial<BgmConfig['mix']>;
  /** タイマー（テスト用に差し替え可。既定は setInterval / clearInterval） */
  timer?: BgmTimer;
};

export interface BgmTimer {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export function bgmConfig(opts: BgmOptions = {}): BgmConfig {
  const { layers, duck, mix, timer: _timer, ...rest } = opts;
  return {
    ...BGM_DEFAULTS,
    ...rest,
    layers: { ...BGM_DEFAULTS.layers, ...layers },
    duck: { ...BGM_DEFAULTS.duck, ...duck },
    mix: { ...BGM_DEFAULTS.mix, ...mix },
  };
}

// ---------------------------------------------------------------- 曲データ

export const STEPS_PER_BAR = 16;
/** 1周（A 8小節＋B 8小節） */
export const LOOP_BARS = 16;

const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** 'C5' → 72、'F#4' → 66 */
export function noteToMidi(name: string): number {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!m) throw new Error(`音名が読めない：${name}`);
  const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  return (Number(m[3]) + 1) * 12 + PC[m[1]] + acc;
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** "E5:2 G5:2 -:4" → 音の列（'-' は休符） */
export function parsePhrase(src: string): { notes: { step: number; len: number; midi: number }[]; steps: number } {
  const notes: { step: number; len: number; midi: number }[] = [];
  let step = 0;
  for (const tok of src.trim().split(/\s+/)) {
    const [name, lenS] = tok.split(':');
    const len = Number(lenS);
    if (!Number.isInteger(len) || len <= 0) throw new Error(`長さが読めない：${tok}`);
    if (name !== '-') notes.push({ step, len, midi: noteToMidi(name) });
    step += len;
  }
  return { notes, steps: step };
}

/** メロディ（オリジナル）。1小節＝16分音符16個 */
export const MELODY_SRC: readonly string[] = [
  'E5:2 G5:2 C6:4 G5:2 E5:2 G5:4', //            C
  'A5:2 C6:2 E6:3 D6:1 C6:2 A5:2 E5:4', //       Am
  'F5:2 A5:2 C6:2 A5:2 D6:3 C6:1 A5:4', //       F
  'B5:2 A5:2 G5:2 F5:2 G5:2 A5:2 B5:2 D6:2', //  G
  'C6:3 A5:1 F5:2 A5:2 C6:2 F6:2 E6:2 C6:2', //  F
  'D6:3 B5:1 G5:2 B5:2 D6:4 -:2 G5:2', //        G
  'E6:2 D6:2 B5:2 G5:2 A5:2 C6:2 E6:4', //       Em Am
  'F6:2 E6:2 D6:2 A5:2 D6:2 B5:2 G5:4', //       Dm G
];
const MELODY = MELODY_SRC.map((s) => parsePhrase(s).notes);

/** コード（半小節ごと）。根音のピッチクラスと短三和音か */
interface Chord {
  root: number;
  minor: boolean;
}
const CH: Record<string, Chord> = {
  C: { root: 0, minor: false },
  Dm: { root: 2, minor: true },
  Em: { root: 4, minor: true },
  F: { root: 5, minor: false },
  G: { root: 7, minor: false },
  Am: { root: 9, minor: true },
};
/** 8小節 × 前半・後半 */
export const PROGRESSION: readonly string[] = ['C', 'C', 'Am', 'Am', 'F', 'F', 'G', 'G', 'F', 'F', 'G', 'G', 'Em', 'Am', 'Dm', 'G'];

function chordAt(bar: number, step: number): Chord {
  return CH[PROGRESSION[(bar % 8) * 2 + (step < 8 ? 0 : 1)]];
}

function chordTones(c: Chord): number[] {
  return [c.root, c.root + (c.minor ? 3 : 4), c.root + 7];
}

export interface BarInfo {
  mode: BgmMode;
  /** この小節の強さ（0〜1） */
  level: number;
  /** この小節の頭で強さが上がった（クラッシュを鳴らす） */
  bumped: boolean;
  layers: BgmConfig['layers'];
}

/** 1小節ぶんの音（純関数。bar は曲の頭からの通し番号） */
export function barNotes(bar: number, info: BarInfo): BgmNote[] {
  const out: BgmNote[] = [];
  const lv = info.level;
  const L = info.layers;
  const inB = Math.floor(bar / 8) % 2 === 1;
  const b8 = bar % 8;
  const title = info.mode === 'title';
  const push = (voice: BgmVoice, step: number, len: number, midi: number, vel: number): void => {
    out.push({ voice, step, len, midi, vel });
  };

  // メロディ
  for (const n of MELODY[b8]) {
    if (title || inB) push('lead2', n.step, n.len, n.midi - 12, title ? 0.8 : 1);
    else push('lead', n.step, n.len, n.midi, 1);
  }

  // ベース・和音（半小節ごと）
  for (const half of [0, 8]) {
    const c = chordAt(bar, half);
    const root = 36 + c.root;
    if (title) {
      push('bass', half, 7, root, 0.8);
      for (const t of chordTones(c)) push('stab', half, 7, 60 + (t % 12), 0.7);
      continue;
    }
    push('bass', half + 0, 2, root, 1);
    push('bass', half + 2, 2, root + 12, 0.8);
    push('bass', half + 4, 2, root, 0.95);
    if (lv >= L.hat16) {
      push('bass', half + 6, 1, root + 12, 0.8);
      push('bass', half + 7, 1, root + 7, 0.75);
    } else push('bass', half + 6, 2, root + 12, 0.8);
    for (const off of [2, 6]) for (const t of chordTones(c)) push('stab', half + off, 1, 60 + (t % 12), 1);
  }

  // アルペジオ（B の区間はいつも、A は強さ arp 以上。弱いときは8分、強いときは16分）
  const arpOn = inB || (!title && lv >= L.arp);
  if (arpOn) {
    const dense = !title && lv >= L.arp;
    for (let s = 0; s < STEPS_PER_BAR; s += dense ? 1 : 2) {
      const tones = chordTones(chordAt(bar, s));
      const seq = [tones[0], tones[1], tones[2], tones[0] + 12];
      const k = dense ? s % 4 : (s / 2) % 4;
      push('arp', s, 1, 72 + (seq[k] % 12) + (k === 3 ? 12 : 0), title ? 0.6 : dense ? 1 : 0.8);
    }
  }

  if (title) return out;

  // 打楽器
  const fill = b8 === 7 && lv >= L.hat16;
  for (const s of lv >= L.fourFloor ? [0, 4, 8, 12] : [0, 8]) push('kick', s, 1, 0, 1);
  push('clap', 4, 1, 0, 1);
  if (fill) [12, 13, 14, 15].forEach((s, i) => push('snare', s, 1, 0, 0.5 + i * 0.17));
  else push('clap', 12, 1, 0, 1);
  const openHat = lv >= L.arp;
  for (let s = 0; s < STEPS_PER_BAR; s++) {
    if (openHat && (s === 6 || s === 14)) {
      push('ohat', s, 2, 0, 1);
      continue;
    }
    if (lv >= L.hat16) push('hat', s, 1, 0, s % 4 === 2 ? 1 : 0.55);
    else if (s % 4 === 2) push('hat', s, 1, 0, 1);
  }
  if (info.bumped || (openHat && bar % 4 === 0)) push('crash', 0, 8, 0, 1);
  return out;
}

// ---------------------------------------------------------------- テンポ・強さ

/** 速度倍率（1 = 最初の速さ）→ 強さ 0〜1 */
export function intensityFromSpeed(speed: number, speedFull: number): number {
  if (!Number.isFinite(speed) || speedFull <= 1) return speed >= speedFull ? 1 : 0;
  return clamp01((speed - 1) / (speedFull - 1));
}

/** 強さ → 目標テンポ */
export function bpmFor(level: number, cfg: Pick<BgmConfig, 'baseBpm' | 'maxBpm' | 'tempoCurve'>): number {
  const lv = clamp01(level);
  return cfg.baseBpm + (cfg.maxBpm - cfg.baseBpm) * Math.pow(lv, cfg.tempoCurve > 0 ? cfg.tempoCurve : 1);
}

/** 小節の頭で今のテンポを目標へ近づける */
export function glideBpm(cur: number, target: number, stepPerBar: number): number {
  if (stepPerBar <= 0) return target;
  const d = target - cur;
  return Math.abs(d) <= stepPerBar ? target : cur + Math.sign(d) * stepPerBar;
}

/** ゲームの速度倍率（levelUp イベントの intervalMs と最初の通過間隔から） */
export function speedRatio(initialIntervalMs: number, intervalMs: number): number {
  return intervalMs > 0 ? initialIntervalMs / intervalMs : 1;
}

function clamp01(x: number): number {
  return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0;
}

// ---------------------------------------------------------------- 合成

/** 白色雑音（決定的。打楽器用に1回だけ作る） */
function makeNoise(ctx: BaseAudioContext): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * 1));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let s = 0x2f6b1d;
  for (let i = 0; i < len; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    d[i] = (s / 0xffffffff) * 2 - 1;
  }
  return buf;
}

interface Chain {
  ctx: AudioContext;
  master: GainNode;
  fade: GainNode;
  duckGain: GainNode;
  duckFilter: BiquadFilterNode;
  leadBus: BiquadFilterNode;
  bassBus: BiquadFilterNode;
  noise: AudioBuffer;
}

function buildChain(ctx: AudioContext, cfg: BgmConfig, muted: boolean): Chain {
  const master = ctx.createGain();
  master.gain.value = muted ? 0 : cfg.volume;
  master.connect(ctx.destination);
  const fade = ctx.createGain();
  fade.gain.value = 0;
  fade.connect(master);
  const duckGain = ctx.createGain();
  duckGain.gain.value = 1;
  duckGain.connect(fade);
  const duckFilter = ctx.createBiquadFilter();
  duckFilter.type = 'lowpass';
  duckFilter.frequency.value = 20000;
  duckFilter.Q.value = 0.7;
  duckFilter.connect(duckGain);
  const leadBus = ctx.createBiquadFilter();
  leadBus.type = 'lowpass';
  leadBus.frequency.value = 3200;
  leadBus.connect(duckFilter);
  const bassBus = ctx.createBiquadFilter();
  bassBus.type = 'lowpass';
  bassBus.frequency.value = 900;
  bassBus.connect(duckFilter);
  return { ctx, master, fade, duckGain, duckFilter, leadBus, bassBus, noise: makeNoise(ctx) };
}

/** 今の値から time 秒かけて value へ（直前の予約は取り消す） */
function rampTo(p: AudioParam, value: number, at: number, sec: number): void {
  p.cancelScheduledValues(at);
  p.setValueAtTime(p.value, at);
  if (sec <= 0) p.setValueAtTime(value, at);
  else p.linearRampToValueAtTime(value, at + sec);
}

function tone(ch: Chain, dest: AudioNode, type: OscillatorType, midi: number, t: number, dur: number, peak: number, sustain: number, release: number): void {
  const { ctx } = ch;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(midiToHz(midi), t);
  const a = 0.005;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + a);
  g.gain.exponentialRampToValueAtTime(Math.max(1e-4, peak * sustain), t + Math.max(a + 0.01, dur));
  g.gain.exponentialRampToValueAtTime(1e-4, t + dur + release);
  o.connect(g);
  g.connect(dest);
  o.start(t);
  o.stop(t + dur + release + 0.02);
}

function noiseHit(ch: Chain, t: number, dur: number, peak: number, type: BiquadFilterType, hz: number, offset: number): void {
  const { ctx } = ch;
  const src = ctx.createBufferSource();
  src.buffer = ch.noise;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = hz;
  const g = ctx.createGain();
  g.gain.setValueAtTime(peak, t);
  g.gain.exponentialRampToValueAtTime(1e-4, t + dur);
  src.connect(f);
  f.connect(g);
  g.connect(ch.duckFilter);
  src.start(t, offset % 0.8);
  src.stop(t + dur + 0.02);
}

function kick(ch: Chain, t: number, peak: number): void {
  const { ctx } = ch;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = 'sine';
  o.frequency.setValueAtTime(150, t);
  o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
  g.gain.setValueAtTime(peak, t);
  g.gain.exponentialRampToValueAtTime(1e-4, t + 0.22);
  o.connect(g);
  g.connect(ch.duckFilter);
  o.start(t);
  o.stop(t + 0.25);
}

function playNote(ch: Chain, n: BgmNote, t: number, stepSec: number, cfg: BgmConfig, transpose: number, salt: number): void {
  const peak = cfg.mix[n.voice] * n.vel;
  if (peak <= 0) return;
  const dur = n.len * stepSec;
  const m = n.midi + transpose;
  switch (n.voice) {
    case 'lead':
      return tone(ch, ch.leadBus, 'square', m, t, dur * 0.85, peak, 0.6, 0.05);
    case 'lead2':
      return tone(ch, ch.leadBus, 'triangle', m, t, dur * 0.9, peak, 0.7, 0.08);
    case 'bass':
      return tone(ch, ch.bassBus, 'square', m, t, dur * 0.8, peak, 0.5, 0.04);
    case 'stab':
      return n.len > 2 ? tone(ch, ch.duckFilter, 'triangle', m, t, dur, peak, 0.4, 0.2) : tone(ch, ch.duckFilter, 'triangle', m, t, Math.min(0.09, dur), peak, 0.3, 0.05);
    case 'arp':
      return tone(ch, ch.duckFilter, 'triangle', m, t, Math.min(0.07, dur), peak, 0.3, 0.03);
    case 'kick':
      return kick(ch, t, peak);
    case 'clap':
      return noiseHit(ch, t, 0.13, peak, 'bandpass', 1600, salt * 0.137);
    case 'snare':
      return noiseHit(ch, t, 0.09, peak, 'bandpass', 2200, salt * 0.173);
    case 'hat':
      return noiseHit(ch, t, 0.035, peak, 'highpass', 7500, salt * 0.071);
    case 'ohat':
      return noiseHit(ch, t, 0.14, peak, 'highpass', 6500, salt * 0.091);
    case 'crash':
      return noiseHit(ch, t, 0.9, peak, 'highpass', 4500, salt * 0.053);
  }
}

// ---------------------------------------------------------------- 本体

export interface BgmStatus {
  state: BgmState;
  mode: BgmMode;
  /** 予約済みの最後の音の小節（曲の頭からの通し番号）と、次に予約する16分の位置 */
  bar: number;
  step: number;
  /** 次に予約する16分の通し番号 */
  pos: number;
  /** 今の小節のテンポ・目標テンポ */
  bpm: number;
  targetBpm: number;
  /** 目標の強さ（0〜1）と今の小節の強さ */
  intensity: number;
  barIntensity: number;
  ducked: boolean;
  muted: boolean;
  volume: number;
}

export interface Bgm {
  /** 頭から鳴らす（プレイは強さ0から）。AudioContext がまだ無ければ false */
  start(mode?: BgmMode): boolean;
  /** 止める（fadeMs > 0 ならフェードアウトしてから） */
  stop(fadeMs?: number): void;
  /** 一時停止（位置を覚えておく） */
  pause(): void;
  /** 一時停止した位置から再開 */
  resume(): void;
  /** ゲームの速度倍率（1 = 最初の速さ）。テンポ・楽器は次の小節の頭から変わる */
  setSpeed(ratio: number): void;
  /** 強さを直接（0〜1） */
  setIntensity(level: number): void;
  /** ミス後の停止中など：こもらせて音量を下げる */
  duck(on: boolean): void;
  setMuted(muted: boolean): void;
  setVolume(volume: number): void;
  status(): BgmStatus;
  /** 予約を1回すすめる（通常はタイマーが呼ぶ。テスト・確認用） */
  pump(): void;
  readonly config: BgmConfig;
}

export type AudioContextSource = AudioContext | null | (() => AudioContext | null | undefined);

/**
 * BGM を作る。ctx は AudioContext か、それを返す関数（効果音側がユーザー操作で作った後に渡せる）。
 * 作っただけでは音は出ない。start() で鳴る。
 */
export function createBgm(ctxSource: AudioContextSource, opts: BgmOptions = {}): Bgm {
  const cfg = bgmConfig(opts);
  const timer: BgmTimer = opts.timer ?? {
    set: (fn, ms) => setInterval(fn, ms),
    clear: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  };

  let chain: Chain | null = null;
  let state: BgmState = 'stopped';
  let mode: BgmMode = 'play';
  let handle: unknown = null;
  let pos = 0; // 次に予約する16分の通し番号
  let nextTime = 0; // その時刻（ctx 秒）
  let bpm = cfg.baseBpm;
  let target = 0; // 目標の強さ
  let barLevel = 0;
  let barList: BgmNote[] = [];
  let listBar = -1; // barList がどの小節のものか
  /** 最近予約した16分（一時停止で、聞こえなかった所まで戻すため） */
  let log: { pos: number; time: number }[] = [];
  /** 一時停止したときの予約の続き（すぐ再開したときはここから続ける） */
  let pausedAt: { pos: number; nextTime: number } | null = null;
  let fadeEnd = 0;
  let ducked = false;
  let muted = false;

  const getCtx = (): AudioContext | null => {
    const c = typeof ctxSource === 'function' ? ctxSource() : ctxSource;
    return c ?? null;
  };

  const ensureChain = (): Chain | null => {
    const ctx = getCtx();
    if (!ctx) return null;
    if (!chain || chain.ctx !== ctx) chain = buildChain(ctx, cfg, muted);
    return chain;
  };

  const stepSec = (): number => 60 / bpm / 4;
  const targetBpm = (): number => (mode === 'title' ? cfg.titleBpm : bpmFor(target, cfg));

  const beginBar = (): void => {
    const bar = Math.floor(pos / STEPS_PER_BAR);
    const lv = mode === 'title' ? 0 : target;
    const bumped = bar > 0 && lv > barLevel + 1e-6;
    barLevel = lv;
    bpm = glideBpm(bpm, targetBpm(), cfg.bpmStepPerBar);
    barList = barNotes(bar, { mode, level: lv, bumped, layers: cfg.layers });
    listBar = bar;
  };

  /** 小節の途中に戻ったとき：テンポ・強さは変えずに、その小節の音だけ作り直す */
  const rebuildBar = (): void => {
    const bar = Math.floor(pos / STEPS_PER_BAR);
    barList = barNotes(bar, { mode, level: barLevel, bumped: false, layers: cfg.layers });
    listBar = bar;
  };

  const setDuck = (ch: Chain, on: boolean, sec: number): void => {
    const now = ch.ctx.currentTime;
    rampTo(ch.duckGain.gain, on ? cfg.duck.gain : 1, now, sec);
    // 周波数は指数的に聞こえるので、setTargetAtTime でなめらかに
    ch.duckFilter.frequency.cancelScheduledValues(now);
    if (sec <= 0) ch.duckFilter.frequency.setValueAtTime(on ? cfg.duck.cutoffHz : 20000, now);
    else ch.duckFilter.frequency.setTargetAtTime(on ? cfg.duck.cutoffHz : 20000, now, Math.max(0.01, sec / 3));
  };

  const startTimer = (): void => {
    if (handle === null) handle = timer.set(() => bgm.pump(), cfg.intervalMs);
  };
  const stopTimer = (): void => {
    if (handle !== null) timer.clear(handle);
    handle = null;
  };

  const finishStop = (): void => {
    stopTimer();
    state = 'stopped';
  };

  const bgm: Bgm = {
    config: cfg,

    start(m: BgmMode = 'play'): boolean {
      const ch = ensureChain();
      if (!ch) return false;
      if (ch.ctx.state === 'suspended') void ch.ctx.resume?.().catch(() => {});
      mode = m;
      pos = 0;
      target = 0;
      barLevel = 0;
      listBar = -1;
      log = [];
      pausedAt = null;
      bpm = targetBpm();
      // 新しい曲はこもらせない
      if (ducked) {
        ducked = false;
        setDuck(ch, false, 0.03);
      }
      const now = ch.ctx.currentTime;
      nextTime = now + 0.05;
      rampTo(ch.fade.gain, 1, now, 0.02);
      state = 'playing';
      startTimer();
      bgm.pump();
      return true;
    },

    stop(fadeMs = 0): void {
      if (state === 'stopped') return;
      const ch = chain;
      if (!ch || state === 'paused') return finishStop();
      const now = ch.ctx.currentTime;
      const sec = Math.max(0, fadeMs) / 1000;
      rampTo(ch.fade.gain, 0, now, sec > 0 ? sec : 0.03);
      if (sec <= 0) return finishStop();
      state = 'fading';
      fadeEnd = now + sec;
    },

    pause(): void {
      if (state === 'fading') return bgm.stop(0);
      if (state !== 'playing' || !chain) return;
      const now = chain.ctx.currentTime;
      const fadeSec = cfg.pauseFadeMs / 1000;
      rampTo(chain.fade.gain, 0, now, fadeSec);
      stopTimer();
      state = 'paused';
      // 先読みで予約したが、フェードで聞こえない所まで位置を戻す（再開でそこから鳴らす）
      pausedAt = { pos, nextTime };
      const first = log.find((e) => e.time >= now + fadeSec);
      if (first) pos = first.pos;
      log = [];
    },

    resume(): void {
      if (state !== 'paused') return;
      const ch = ensureChain();
      if (!ch) return;
      const now = ch.ctx.currentTime;
      const p = pausedAt;
      pausedAt = null;
      if (p && chain === ch && now + 0.01 < p.nextTime) {
        // まだ予約済みの音が鳴り終わっていない（すぐ再開した）：拍をずらさず、その続きから
        pos = p.pos;
        nextTime = p.nextTime;
      } else nextTime = now + 0.05;
      if (Math.floor(pos / STEPS_PER_BAR) !== listBar && pos % STEPS_PER_BAR !== 0) rebuildBar();
      rampTo(ch.fade.gain, 1, now, cfg.resumeFadeMs / 1000);
      state = 'playing';
      startTimer();
      bgm.pump();
    },

    setSpeed(ratio: number): void {
      bgm.setIntensity(intensityFromSpeed(ratio, cfg.speedFull));
    },

    setIntensity(level: number): void {
      target = clamp01(level);
    },

    duck(on: boolean): void {
      if (ducked === on) return;
      ducked = on;
      if (chain) setDuck(chain, on, (on ? cfg.duck.attackMs : cfg.duck.releaseMs) / 1000);
    },

    setMuted(b: boolean): void {
      muted = b;
      if (chain) rampTo(chain.master.gain, b ? 0 : cfg.volume, chain.ctx.currentTime, 0.05);
    },

    setVolume(v: number): void {
      cfg.volume = clamp01(v);
      if (chain && !muted) rampTo(chain.master.gain, cfg.volume, chain.ctx.currentTime, 0.05);
    },

    status(): BgmStatus {
      return {
        state,
        mode,
        bar: pos === 0 ? 0 : Math.floor((pos - 1) / STEPS_PER_BAR),
        step: pos % STEPS_PER_BAR,
        pos,
        bpm,
        targetBpm: targetBpm(),
        intensity: target,
        barIntensity: barLevel,
        ducked,
        muted,
        volume: cfg.volume,
      };
    },

    pump(): void {
      const ch = chain;
      if (!ch || (state !== 'playing' && state !== 'fading')) return;
      const now = ch.ctx.currentTime;
      if (state === 'fading' && now >= fadeEnd) return finishStop();
      // タブが裏に回るなどで遅れたら、過去の音はまとめて鳴らさず、今から続ける
      if (nextTime < now - 0.05) nextTime = now + 0.02;
      const horizon = now + cfg.lookaheadSec;
      let guard = 0;
      while (nextTime < horizon && guard++ < 64) {
        const step = pos % STEPS_PER_BAR;
        if (step === 0) beginBar();
        else if (Math.floor(pos / STEPS_PER_BAR) !== listBar) rebuildBar();
        if (!muted) for (const n of barList) if (n.step === step) playNote(ch, n, nextTime, stepSec(), cfg, cfg.transpose, pos);
        log.push({ pos, time: nextTime });
        if (log.length > 64) log.splice(0, log.length - 32);
        nextTime += stepSec();
        pos++;
      }
    },
  };
  return bgm;
}

/** ブラウザの AudioContext を作る（無ければ null）。ユーザー操作の中で呼ぶ */
export function createAudioContext(): AudioContext | null {
  const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const AC = g.AudioContext ?? g.webkitAudioContext;
  if (!AC) return null;
  try {
    return new AC();
  } catch {
    return null;
  }
}
