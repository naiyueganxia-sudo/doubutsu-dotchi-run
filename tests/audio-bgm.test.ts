import { describe, expect, it } from 'vitest';
import {
  BGM_DEFAULTS,
  MELODY_SRC,
  PROGRESSION,
  barNotes,
  bgmConfig,
  bpmFor,
  createBgm,
  glideBpm,
  intensityFromSpeed,
  midiToHz,
  noteToMidi,
  parsePhrase,
  speedRatio,
  type BarInfo,
  type BgmTimer,
} from '../src/audio/bgm.ts';

// ---------------------------------------------------------------- 偽の AudioContext

type Call = [string, ...number[]];

class FakeParam {
  value: number;
  calls: Call[] = [];
  constructor(v: number) {
    this.value = v;
  }
  private rec(name: string, v: number, t: number, extra?: number): this {
    this.calls.push(extra === undefined ? [name, v, t] : [name, v, t, extra]);
    this.value = v;
    return this;
  }
  setValueAtTime(v: number, t: number) {
    return this.rec('set', v, t);
  }
  linearRampToValueAtTime(v: number, t: number) {
    return this.rec('lin', v, t);
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    return this.rec('exp', v, t);
  }
  setTargetAtTime(v: number, t: number, k: number) {
    return this.rec('target', v, t, k);
  }
  cancelScheduledValues(t: number) {
    this.calls.push(['cancel', t]);
    return this;
  }
  /** 最後に予約した値 */
  last(): number {
    return this.value;
  }
}

class FakeNode {
  out: FakeNode[] = [];
  connect(n: FakeNode) {
    this.out.push(n);
    return n;
  }
  disconnect() {}
}

class FakeOsc extends FakeNode {
  type = 'sine';
  frequency = new FakeParam(440);
  startAt = -1;
  stopAt = -1;
  start(t: number) {
    this.startAt = t;
  }
  stop(t: number) {
    this.stopAt = t;
  }
}

class FakeSrc extends FakeNode {
  buffer: unknown = null;
  startAt = -1;
  start(t: number) {
    this.startAt = t;
  }
  stop() {}
}

class FakeCtx {
  currentTime = 0;
  sampleRate = 8000;
  state = 'running';
  destination = new FakeNode();
  oscs: FakeOsc[] = [];
  srcs: FakeSrc[] = [];
  gains: { gain: FakeParam }[] = [];
  filters: { type: string; frequency: FakeParam; Q: FakeParam }[] = [];
  createOscillator() {
    const o = new FakeOsc();
    this.oscs.push(o);
    return o;
  }
  createGain() {
    const g = Object.assign(new FakeNode(), { gain: new FakeParam(1) });
    this.gains.push(g);
    return g;
  }
  createBiquadFilter() {
    const f = Object.assign(new FakeNode(), { type: 'lowpass', frequency: new FakeParam(350), Q: new FakeParam(1) });
    this.filters.push(f);
    return f;
  }
  createBuffer(_ch: number, len: number) {
    const d = new Float32Array(len);
    return { getChannelData: () => d };
  }
  createBufferSource() {
    const s = new FakeSrc();
    this.srcs.push(s);
    return s;
  }
  resume() {
    this.state = 'running';
    return Promise.resolve();
  }
  /** 鳴った（予約された）音の開始時刻すべて */
  starts(): number[] {
    return [...this.oscs.map((o) => o.startAt), ...this.srcs.map((s) => s.startAt)];
  }
}

class FakeTimer implements BgmTimer {
  fn: (() => void) | null = null;
  sets = 0;
  clears = 0;
  set(fn: () => void) {
    this.fn = fn;
    this.sets++;
    return this.sets;
  }
  clear() {
    this.fn = null;
    this.clears++;
  }
  get running() {
    return this.fn !== null;
  }
}

function setup(opts: Parameters<typeof createBgm>[1] = {}) {
  const ctx = new FakeCtx();
  const timer = new FakeTimer();
  const bgm = createBgm(ctx as unknown as AudioContext, { timer, ...opts });
  /** ctx の時刻を sec 秒進めながら、タイマーを 25ms ごとに回す */
  const run = (sec: number) => {
    const end = ctx.currentTime + sec;
    while (ctx.currentTime < end - 1e-9) {
      ctx.currentTime = Math.min(end, ctx.currentTime + 0.025);
      timer.fn?.();
    }
  };
  return { ctx, timer, bgm, run };
}

const info = (over: Partial<BarInfo> = {}): BarInfo => ({ mode: 'play', level: 0, bumped: false, layers: BGM_DEFAULTS.layers, ...over });
const stepsOf = (notes: ReturnType<typeof barNotes>, voice: string) =>
  notes
    .filter((n) => n.voice === voice)
    .map((n) => n.step)
    .sort((a, b) => a - b);

// ---------------------------------------------------------------- 曲データ

describe('BGM の曲データ', () => {
  it('音名と周波数', () => {
    expect(noteToMidi('C5')).toBe(72);
    expect(noteToMidi('A4')).toBe(69);
    expect(noteToMidi('F#4')).toBe(66);
    expect(midiToHz(69)).toBeCloseTo(440);
    expect(() => noteToMidi('H2')).toThrow();
  });

  it('メロディは8小節で、どの小節もちょうど16分音符16個', () => {
    expect(MELODY_SRC).toHaveLength(8);
    for (const s of MELODY_SRC) expect(parsePhrase(s).steps).toBe(16);
    expect(PROGRESSION).toHaveLength(16);
  });

  it('どの小節・強さでも、音は小節の中に収まり、音量は正', () => {
    for (let bar = 0; bar < 16; bar++)
      for (const lv of [0, 0.3, 0.6, 1])
        for (const mode of ['title', 'play'] as const)
          for (const n of barNotes(bar, info({ level: lv, mode }))) {
            expect(n.step).toBeGreaterThanOrEqual(0);
            expect(n.step).toBeLessThan(16);
            expect(n.len).toBeGreaterThan(0);
            expect(n.vel).toBeGreaterThan(0);
          }
  });

  it('強さで打楽器が増える（2つ打ち → 4つ打ち → 16分ハイハット → オープンハイハット・アルペジオ）', () => {
    const L = BGM_DEFAULTS.layers;
    const lv0 = barNotes(1, info({ level: 0 }));
    expect(stepsOf(lv0, 'kick')).toEqual([0, 8]);
    expect(stepsOf(lv0, 'hat')).toEqual([2, 6, 10, 14]);
    expect(stepsOf(lv0, 'arp')).toEqual([]);
    expect(stepsOf(lv0, 'clap')).toEqual([4, 12]);

    const lv1 = barNotes(1, info({ level: L.fourFloor }));
    expect(stepsOf(lv1, 'kick')).toEqual([0, 4, 8, 12]);

    const lv2 = barNotes(1, info({ level: L.hat16 }));
    expect(stepsOf(lv2, 'hat')).toHaveLength(16);

    const lv3 = barNotes(1, info({ level: L.arp }));
    expect(stepsOf(lv3, 'ohat')).toEqual([6, 14]);
    expect(stepsOf(lv3, 'arp')).toHaveLength(16);
    // 強くなるほど音の数が増える
    expect(lv3.length).toBeGreaterThan(lv2.length);
    expect(lv2.length).toBeGreaterThan(lv0.length);
  });

  it('8小節目は強いときだけスネアのフィル', () => {
    expect(stepsOf(barNotes(7, info({ level: 0 })), 'snare')).toEqual([]);
    expect(stepsOf(barNotes(7, info({ level: 0.5 })), 'snare')).toEqual([12, 13, 14, 15]);
  });

  it('強さが上がった小節の頭でクラッシュ', () => {
    expect(stepsOf(barNotes(1, info({ level: 0.3 })), 'crash')).toEqual([]);
    expect(stepsOf(barNotes(1, info({ level: 0.3, bumped: true })), 'crash')).toEqual([0]);
  });

  it('タイトルは打楽器なし・やわらかいメロディ', () => {
    const t = barNotes(0, info({ mode: 'title', level: 1 }));
    for (const v of ['kick', 'clap', 'snare', 'hat', 'ohat', 'crash', 'lead']) expect(stepsOf(t, v)).toEqual([]);
    expect(stepsOf(t, 'lead2').length).toBeGreaterThan(0);
  });

  it('後半8小節（B）はメロディを1オクターブ下でやわらかく＋アルペジオ', () => {
    const a = barNotes(0, info()).filter((n) => n.voice === 'lead');
    const b = barNotes(8, info()).filter((n) => n.voice === 'lead2');
    expect(b.map((n) => n.midi)).toEqual(a.map((n) => n.midi - 12));
    expect(stepsOf(barNotes(8, info()), 'arp').length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------- テンポ

describe('BGM のテンポ計算', () => {
  it('速度倍率 → 強さ（1で0、speedFull 以上で1）', () => {
    expect(intensityFromSpeed(1, 3)).toBe(0);
    expect(intensityFromSpeed(2, 3)).toBeCloseTo(0.5);
    expect(intensityFromSpeed(5, 3)).toBe(1);
    expect(intensityFromSpeed(0.5, 3)).toBe(0);
    expect(intensityFromSpeed(Number.NaN, 3)).toBe(0);
  });

  it('強さ → テンポ（base〜max、単調）', () => {
    const c = bgmConfig();
    expect(bpmFor(0, c)).toBe(c.baseBpm);
    expect(bpmFor(1, c)).toBe(c.maxBpm);
    expect(bpmFor(2, c)).toBe(c.maxBpm);
    let prev = 0;
    for (let i = 0; i <= 10; i++) {
      const b = bpmFor(i / 10, c);
      expect(b).toBeGreaterThanOrEqual(prev);
      prev = b;
    }
  });

  it('テンポは1小節に bpmStepPerBar までしか動かない', () => {
    expect(glideBpm(128, 160, 8)).toBe(136);
    expect(glideBpm(156, 160, 8)).toBe(160);
    expect(glideBpm(160, 128, 8)).toBe(152);
    expect(glideBpm(128, 160, 0)).toBe(160);
  });

  it('levelUp の通過間隔から速度倍率', () => {
    expect(speedRatio(2000, 1000)).toBe(2);
    expect(speedRatio(2000, 0)).toBe(1);
  });

  it('設定の部分上書き', () => {
    const c = bgmConfig({ baseBpm: 100, layers: { arp: 0.9 }, mix: { kick: 0 } });
    expect(c.baseBpm).toBe(100);
    expect(c.layers.arp).toBe(0.9);
    expect(c.layers.fourFloor).toBe(BGM_DEFAULTS.layers.fourFloor);
    expect(c.mix.kick).toBe(0);
    expect(c.mix.lead).toBe(BGM_DEFAULTS.mix.lead);
    // 既定値は書き換わらない
    expect(BGM_DEFAULTS.baseBpm).toBe(128);
  });
});

// ---------------------------------------------------------------- スケジューラ・状態

describe('BGM のスケジューラと状態', () => {
  it('AudioContext がまだ無ければ start は false（あとで関数から渡せる）', () => {
    let ctx: FakeCtx | null = null;
    const timer = new FakeTimer();
    const bgm = createBgm(() => ctx as unknown as AudioContext | null, { timer });
    expect(bgm.start()).toBe(false);
    expect(bgm.status().state).toBe('stopped');
    expect(timer.running).toBe(false);
    ctx = new FakeCtx();
    expect(bgm.start()).toBe(true);
    expect(bgm.status().state).toBe('playing');
    expect(ctx.oscs.length).toBeGreaterThan(0);
  });

  it('16分音符の間隔は 60/bpm/4 秒、予約は先読みの範囲だけ', () => {
    const { ctx, bgm, run } = setup();
    bgm.start('play');
    run(4);
    const step = 60 / BGM_DEFAULTS.baseBpm / 4;
    const kicks = ctx.oscs.filter((o) => o.type === 'sine').map((o) => o.startAt);
    // 強さ0のキックは 0 と 8 ステップ目 → 半小節（8ステップ）間隔
    for (let i = 1; i < kicks.length; i++) expect(kicks[i] - kicks[i - 1]).toBeCloseTo(step * 8, 6);
    const latest = Math.max(...ctx.starts());
    expect(latest).toBeLessThan(ctx.currentTime + BGM_DEFAULTS.lookaheadSec + 1e-9);
    // 過去の時刻に予約しない
    expect(Math.min(...ctx.starts())).toBeGreaterThan(0);
  });

  it('setSpeed はその小節の途中では変えず、次の小節の頭から少しずつテンポを上げる', () => {
    const { bgm, run } = setup();
    bgm.start('play');
    run(0.5);
    const barBefore = bgm.status().bar;
    bgm.setSpeed(4); // 強さ1
    expect(bgm.status().bpm).toBe(128);
    expect(bgm.status().targetBpm).toBe(160);
    // 小節が変わるまで進める
    while (bgm.status().bar === barBefore) run(0.025);
    expect(bgm.status().bpm).toBe(136);
    expect(bgm.status().barIntensity).toBe(1);
    // 4小節後には最高テンポ
    const b = bgm.status().bar;
    while (bgm.status().bar < b + 4) run(0.05);
    expect(bgm.status().bpm).toBe(160);
  });

  it('強さが上がった小節の頭でクラッシュが鳴る（ノイズ音源の数が増える）', () => {
    const { ctx, bgm, run } = setup({ layers: { arp: 2 } }); // 4小節ごとのクラッシュは出さない
    bgm.start('play');
    run(0.3);
    const bar = bgm.status().bar;
    bgm.setIntensity(0.3);
    while (bgm.status().bar === bar) run(0.025);
    const crashFilters = ctx.filters.filter((f) => f.type === 'highpass' && f.frequency.value === 4500);
    expect(crashFilters).toHaveLength(1);
  });

  it('一時停止で予約が止まり、再開すると続きの位置から鳴る', () => {
    const { ctx, timer, bgm, run } = setup();
    bgm.start('play');
    run(1.3);
    bgm.pause();
    expect(bgm.status().state).toBe('paused');
    expect(timer.running).toBe(false);
    const pos = bgm.status().pos;
    const n = ctx.oscs.length + ctx.srcs.length;
    run(5);
    expect(ctx.oscs.length + ctx.srcs.length).toBe(n);
    bgm.resume();
    expect(bgm.status().state).toBe('playing');
    expect(timer.running).toBe(true);
    // 位置は頭に戻っていない
    expect(bgm.status().pos).toBeGreaterThan(pos);
    // 再開後の音は今より後
    const after = [...ctx.oscs.slice(0), ...ctx.srcs].map((x) => x.startAt).filter((t) => t > 6);
    expect(after.length).toBeGreaterThan(0);
    for (const t of after) expect(t).toBeGreaterThanOrEqual(ctx.currentTime);
  });

  it('stop(fadeMs) はフェード中は鳴り続け、終わったら止まる', () => {
    const { timer, bgm, run } = setup();
    bgm.start('play');
    run(1);
    bgm.stop(1500);
    expect(bgm.status().state).toBe('fading');
    run(1);
    expect(bgm.status().state).toBe('fading');
    run(0.6);
    expect(bgm.status().state).toBe('stopped');
    expect(timer.running).toBe(false);
  });

  it('stop() はすぐ止まる。start は頭から（強さ0）', () => {
    const { bgm, run } = setup();
    bgm.start('play');
    bgm.setIntensity(1);
    run(3);
    bgm.stop();
    expect(bgm.status().state).toBe('stopped');
    bgm.start('play');
    const s = bgm.status();
    expect(s.intensity).toBe(0);
    expect(s.bpm).toBe(128);
    expect(s.bar).toBe(0);
  });

  it('一時停止中に stop しても止まる。止まっているときの pause/resume は何もしない', () => {
    const { bgm } = setup();
    bgm.pause();
    bgm.resume();
    expect(bgm.status().state).toBe('stopped');
    bgm.start();
    bgm.pause();
    bgm.stop(1000);
    expect(bgm.status().state).toBe('stopped');
  });

  it('ミュート中は音を作らないが、位置は進む。音量は master に反映', () => {
    const { ctx, bgm, run } = setup();
    bgm.setMuted(true);
    bgm.start('play');
    run(2);
    expect(ctx.oscs).toHaveLength(0);
    expect(bgm.status().bar).toBeGreaterThan(0);
    const master = ctx.gains[0].gain;
    expect(master.value).toBe(0);
    bgm.setMuted(false);
    expect(master.last()).toBe(BGM_DEFAULTS.volume);
    bgm.setVolume(0.2);
    expect(master.last()).toBe(0.2);
    bgm.setVolume(5);
    expect(bgm.status().volume).toBe(1);
    run(1);
    expect(ctx.oscs.length).toBeGreaterThan(0);
  });

  it('duck でローパスと音量を下げ、戻すと元に戻る', () => {
    const { ctx, bgm, run } = setup();
    bgm.start('play');
    run(0.2);
    // 作られた順：master, fade, duckGain / duckFilter, leadBus, bassBus
    const duckGain = ctx.gains[2].gain;
    const duckFilter = ctx.filters[0].frequency;
    bgm.duck(true);
    expect(bgm.status().ducked).toBe(true);
    expect(duckGain.last()).toBe(BGM_DEFAULTS.duck.gain);
    expect(duckFilter.last()).toBe(BGM_DEFAULTS.duck.cutoffHz);
    // duck 中も鳴り続ける
    const n = ctx.oscs.length;
    run(1);
    expect(ctx.oscs.length).toBeGreaterThan(n);
    bgm.duck(false);
    expect(duckGain.last()).toBe(1);
    expect(duckFilter.last()).toBe(20000);
  });

  it('タブが裏に回って時刻が飛んでも、過去の音をまとめて鳴らさない', () => {
    const { ctx, timer, bgm } = setup();
    bgm.start('play');
    timer.fn?.();
    const no = ctx.oscs.length;
    const ns = ctx.srcs.length;
    ctx.currentTime += 10;
    timer.fn?.();
    const added = [...ctx.oscs.slice(no), ...ctx.srcs.slice(ns)];
    for (const x of added) expect(x.startAt).toBeGreaterThanOrEqual(10);
    // 先読みの範囲（0.35 秒＝16分 3〜4 個）ぶんしか作らない
    expect(added.length).toBeLessThan(60);
    for (const x of added) expect(x.startAt).toBeLessThan(10 + BGM_DEFAULTS.lookaheadSec + 0.05);
  });

  it('タイトルは titleBpm で、強さを上げても変わらない', () => {
    const { bgm, run } = setup();
    bgm.start('title');
    bgm.setSpeed(4);
    run(6);
    expect(bgm.status().bpm).toBe(BGM_DEFAULTS.titleBpm);
    expect(bgm.status().barIntensity).toBe(0);
  });

  it('同じ操作なら同じ予約（決定的）', () => {
    const go = () => {
      const { ctx, bgm, run } = setup();
      bgm.start('play');
      run(2);
      bgm.setSpeed(2.2);
      run(4);
      bgm.duck(true);
      run(1);
      return ctx.oscs.map((o) => [o.type, o.startAt.toFixed(6), o.frequency.calls[0]?.[1]]);
    };
    expect(go()).toEqual(go());
  });
});
