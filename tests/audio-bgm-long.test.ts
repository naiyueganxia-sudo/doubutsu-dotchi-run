import { describe, expect, it } from 'vitest';
import { BGM_DEFAULTS, createBgm, type BgmOptions, type BgmTimer } from '../src/audio/bgm.ts';

/**
 * BGM が途中で途切れないか（長時間・ループの境目・テンポ変化・タイマーの遅れ・時刻の飛び・duck / pause の戻り）。
 * 偽の AudioContext と偽のタイマーで、予約された音の開始時刻の「すき間」を調べる。
 */

class P {
  value: number;
  constructor(v: number) {
    this.value = v;
  }
  setValueAtTime(v: number) {
    this.value = v;
    return this;
  }
  linearRampToValueAtTime(v: number) {
    this.value = v;
    return this;
  }
  exponentialRampToValueAtTime(v: number) {
    this.value = v;
    return this;
  }
  setTargetAtTime(v: number) {
    this.value = v;
    return this;
  }
  cancelScheduledValues() {
    return this;
  }
}
class N {
  connect(n: unknown) {
    return n;
  }
  disconnect() {}
}
interface Started {
  kind: string;
  t: number;
  hz: number;
}
class Ctx {
  currentTime = 0;
  sampleRate = 4000;
  state: 'running' | 'suspended' = 'running';
  destination = new N();
  started: Started[] = [];
  gains: { gain: P }[] = [];
  filters: { frequency: P }[] = [];
  createOscillator() {
    const ctx = this;
    const o = Object.assign(new N(), {
      type: 'sine',
      frequency: new P(0),
      start(t: number) {
        ctx.started.push({ kind: o.type, t, hz: o.frequency.value });
      },
      stop() {},
    });
    return o;
  }
  createGain() {
    const g = Object.assign(new N(), { gain: new P(1) });
    this.gains.push(g);
    return g;
  }
  createBiquadFilter() {
    const f = Object.assign(new N(), { type: 'lowpass', frequency: new P(350), Q: new P(1) });
    this.filters.push(f);
    return f;
  }
  createBuffer(_c: number, len: number) {
    const d = new Float32Array(len);
    return { getChannelData: () => d };
  }
  createBufferSource() {
    const ctx = this;
    return Object.assign(new N(), {
      buffer: null as unknown,
      start(t: number) {
        ctx.started.push({ kind: 'noise', t, hz: 0 });
      },
      stop() {},
    });
  }
  resume() {
    this.state = 'running';
    return Promise.resolve();
  }
}

class Timer implements BgmTimer {
  fn: (() => void) | null = null;
  set(fn: () => void) {
    this.fn = fn;
    return 1;
  }
  clear() {
    this.fn = null;
  }
}

function setup(opts: BgmOptions = {}) {
  const ctx = new Ctx();
  const timer = new Timer();
  const bgm = createBgm(ctx as unknown as AudioContext, { timer, ...opts });
  /** sec 秒進める。タイマーは tickMs ごと。stall(i) が正なら、その回だけタイマーがその秒数遅れる（メインスレッドの詰まり） */
  const run = (sec: number, tickMs = 25, stall?: (i: number) => number) => {
    const end = ctx.currentTime + sec;
    let i = 0;
    while (ctx.currentTime < end - 1e-9) {
      ctx.currentTime = Math.min(end, ctx.currentTime + tickMs / 1000 + (stall?.(i++) ?? 0));
      timer.fn?.();
    }
  };
  /** 時刻 [from, to) に始まる音の、となりどうしの最大のすき間（秒） */
  const maxGap = (from: number, to: number) => {
    const ts = ctx.started
      .map((s) => s.t)
      .filter((t) => t >= from && t < to)
      .sort((a, b) => a - b);
    let g = ts.length ? ts[0] - from : to - from;
    for (let k = 1; k < ts.length; k++) g = Math.max(g, ts[k] - ts[k - 1]);
    return g;
  };
  // 作られた順：master, fade, duckGain
  const fade = () => ctx.gains[1].gain.value;
  const duckGain = () => ctx.gains[2].gain.value;
  const master = () => ctx.gains[0].gain.value;
  return { ctx, timer, bgm, run, maxGap, fade, duckGain, master };
}

/** 16分2つぶん（プレイ曲はベース・ハイハットが8分で鳴り続ける）＋少しの余裕 */
const GAP_OK = (60 / BGM_DEFAULTS.baseBpm / 4) * 2 + 0.01;

describe('BGM が途切れない', () => {
  it('5分鳴らし続けても止まらず、すき間がない（30秒ごとに速くなる）', () => {
    const { ctx, bgm, run, maxGap, timer } = setup();
    bgm.start('play');
    for (let k = 0; k < 10; k++) {
      bgm.setSpeed(1 + k * 0.4);
      run(30);
    }
    expect(ctx.currentTime).toBeCloseTo(300, 3);
    expect(bgm.status().state).toBe('playing');
    expect(timer.fn).not.toBeNull();
    expect(maxGap(0.1, 299.5)).toBeLessThan(GAP_OK);
    // 5分で 16小節のループを何周もしている
    expect(bgm.status().bar).toBeGreaterThan(16 * 5);
    // 最後の1秒にも音がある
    expect(ctx.started.some((s) => s.t > 299)).toBe(true);
  });

  it('ループの境目（16小節目・32小節目）とテンポが変わる小節の頭ですき間がない', () => {
    const { bgm, run, maxGap } = setup({ bpmStepPerBar: 0 }); // 一気にテンポを変える（いちばん厳しい）
    bgm.start('play');
    run(20);
    bgm.setSpeed(BGM_DEFAULTS.speedFull);
    run(60);
    expect(maxGap(0.1, 79.5)).toBeLessThan(GAP_OK);
  });

  it('タイトル曲も5分止まらない', () => {
    const { ctx, bgm, run, maxGap } = setup();
    bgm.start('title');
    run(300);
    expect(bgm.status().state).toBe('playing');
    // タイトルは8分のアルペジオ・メロディ・和音。半小節（16分8つ）以上は空かない
    expect(maxGap(0.1, 299.5)).toBeLessThan((60 / BGM_DEFAULTS.titleBpm / 4) * 8 + 0.01);
    expect(ctx.started.some((s) => s.t > 299)).toBe(true);
  });

  it('タイマーがときどき 0.2 秒遅れても（重いフレーム）すき間ができない', () => {
    const { bgm, run, maxGap } = setup();
    bgm.start('play');
    // 40回に1回、0.2秒詰まる
    run(120, 25, (i) => (i % 40 === 39 ? 0.2 : 0));
    expect(maxGap(0.1, 119.5)).toBeLessThan(GAP_OK);
  });

  it('タイマーが毎回 100ms おき（裏のタブ・省電力）でも途切れない', () => {
    const { bgm, run, maxGap } = setup();
    bgm.start('play');
    run(60, 100);
    expect(maxGap(0.2, 59.5)).toBeLessThan(GAP_OK);
  });

  it('時刻が大きく飛んでも、そのあと鳴り続ける', () => {
    const { ctx, bgm, run, maxGap } = setup();
    bgm.start('play');
    run(5);
    ctx.currentTime += 30; // タブが裏に回っていた
    run(20);
    expect(bgm.status().state).toBe('playing');
    expect(maxGap(35.2, 54.5)).toBeLessThan(GAP_OK);
  });

  it('ctx が一時停止（suspended・時刻が止まる）してから戻っても鳴り続ける', () => {
    const { ctx, bgm, run, timer, maxGap } = setup();
    bgm.start('play');
    run(3);
    ctx.state = 'suspended';
    for (let k = 0; k < 200; k++) timer.fn?.(); // 時刻は進まない
    ctx.state = 'running';
    run(10);
    expect(maxGap(3.5, 12.5)).toBeLessThan(GAP_OK);
  });

  it('duck(true) → duck(false) で音量とフィルタが戻る（何度くり返しても）', () => {
    const { ctx, bgm, run, duckGain, maxGap } = setup();
    bgm.start('play');
    for (let k = 0; k < 20; k++) {
      run(1);
      bgm.duck(true);
      run(3);
      bgm.duck(false);
    }
    run(1);
    expect(duckGain()).toBe(1);
    expect(ctx.filters[0].frequency.value).toBe(20000);
    expect(maxGap(0.1, 80.5)).toBeLessThan(GAP_OK);
  });

  it('pause → resume で音量が戻り、続きが鳴る（すぐ再開・長く止める・duck 中・何度でも）', () => {
    const { bgm, run, fade, duckGain, maxGap, ctx } = setup();
    bgm.start('play');
    run(2);
    // すぐ再開（同じ時刻）
    bgm.pause();
    bgm.resume();
    expect(fade()).toBe(1);
    run(2);
    // duck 中に止めて、長く止めてから再開
    bgm.duck(true);
    run(0.5);
    bgm.pause();
    expect(fade()).toBe(0);
    run(10);
    bgm.resume();
    expect(fade()).toBe(1);
    expect(duckGain()).toBe(BGM_DEFAULTS.duck.gain); // duck は保たれる
    bgm.duck(false);
    expect(duckGain()).toBe(1);
    const t0 = ctx.currentTime;
    for (let k = 0; k < 10; k++) {
      run(1.3);
      bgm.pause();
      run(0.7);
      bgm.resume();
    }
    run(2);
    expect(bgm.status().state).toBe('playing');
    expect(fade()).toBe(1);
    expect(maxGap(t0 + 20 + 0.1, ctx.currentTime - 0.5)).toBeLessThan(GAP_OK);
  });

  it('すぐ再開しても、同じ拍を二重に鳴らさない（キックの間隔が崩れない）', () => {
    const { bgm, run, ctx } = setup();
    bgm.start('play');
    run(1.03);
    bgm.pause();
    bgm.resume();
    run(3);
    const kicks = ctx.started.filter((s) => s.kind === 'sine').map((s) => s.t);
    const half = (60 / BGM_DEFAULTS.baseBpm / 4) * 8;
    for (let k = 1; k < kicks.length; k++) expect(kicks[k] - kicks[k - 1]).toBeCloseTo(half, 6);
  });

  it('長く止めて再開すると、聞こえなかった所から続ける（先読みぶんを飛ばさない）', () => {
    const { bgm, run } = setup();
    bgm.start('play');
    run(1.5);
    const before = bgm.status().pos;
    bgm.pause();
    const rewound = bgm.status().pos;
    // 先読みで予約したが、フェードで聞こえなかった所まで戻る
    expect(rewound).toBeLessThan(before);
    expect(before - rewound).toBeLessThanOrEqual(Math.ceil(BGM_DEFAULTS.lookaheadSec / (60 / BGM_DEFAULTS.baseBpm / 4)) + 1);
    run(5);
    bgm.resume();
    expect(bgm.status().pos).toBeGreaterThan(rewound);
  });

  it('ゲームオーバーのフェード中に start し直すと、フェードを取り消して鳴り続ける', () => {
    const { bgm, run, fade, maxGap, ctx } = setup();
    bgm.start('play');
    run(5);
    bgm.stop(1500);
    run(0.5);
    bgm.start('play');
    run(5); // 元のフェードの終わり（1.5秒後）を過ぎても止まらない
    expect(bgm.status().state).toBe('playing');
    expect(fade()).toBe(1);
    expect(maxGap(5.6, ctx.currentTime - 0.5)).toBeLessThan(GAP_OK);
  });

  it('画面の流れどおり：プレイ → ミス停止 → ゲームオーバー → 結果 → タイトル曲 → もう一度プレイ', () => {
    const { bgm, run, fade, duckGain, master } = setup();
    bgm.start('title');
    run(3);
    bgm.duck(false);
    bgm.start('play');
    run(10);
    bgm.setSpeed(2);
    bgm.duck(true);
    run(3);
    bgm.duck(false);
    run(5);
    // 3回目のミス：stopStart → over（同じフレーム）
    bgm.duck(true);
    bgm.duck(false);
    bgm.stop(1500);
    run(1.7);
    expect(bgm.status().state).toBe('stopped');
    bgm.stop(300); // finish() 側の呼び出し（何もしない）
    run(2);
    bgm.start('title');
    expect(bgm.status().state).toBe('playing');
    run(3);
    bgm.duck(false);
    bgm.start('play');
    run(10);
    expect(bgm.status().state).toBe('playing');
    expect(bgm.status().intensity).toBe(0);
    expect(fade()).toBe(1);
    expect(duckGain()).toBe(1);
    expect(master()).toBe(BGM_DEFAULTS.volume);
  });

  it('start は duck を解除する（こもったまま新しい曲が始まらない）', () => {
    const { bgm, run, duckGain } = setup();
    bgm.start('play');
    bgm.duck(true);
    run(1);
    bgm.stop(0);
    bgm.start('play');
    expect(bgm.status().ducked).toBe(false);
    expect(duckGain()).toBe(1);
  });
});
