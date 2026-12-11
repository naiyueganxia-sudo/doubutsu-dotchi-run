import { describe, expect, it } from 'vitest';
import { defaultConfig, type GameConfig, type Lane } from '../src/core/config.ts';
import { Game, type RewardEvent } from '../src/core/game.ts';
import { RewardGauge, requiredFor } from '../src/core/reward.ts';
import { FixedCourse } from '../src/core/stubCourse.ts';
import { Tempo } from '../src/core/tempo.ts';

/** 通過間隔 1000ms 一定、T[i] = 1000 + 1000i。プレイヤーは動かない（左のまま） */
function mk(answers: Lane[], mod?: (c: GameConfig) => void): Game {
  const c = defaultConfig('standard');
  c.tempo = { initialIntervalMs: 1000, minIntervalMs: 500, levelStepGates: 100000 };
  c.leadInGates = 1;
  c.recovery = { pauseMs: 0 }; // ミス後の停止なし（時刻を固定するため）
  mod?.(c);
  return new Game(c, new FixedCourse(answers), new Tempo(c));
}

const rewards = (g: Game) => g.drainEvents().filter((e): e is RewardEvent => e.type === 'reward');

describe('報酬ゲージ', () => {
  it('必要数は 10, 15, 25, 40, 60, 85', () => {
    const cfg = defaultConfig().reward;
    expect([0, 1, 2, 3, 4, 5].map((n) => requiredFor(n, cfg))).toEqual([10, 15, 25, 40, 60, 85]);
  });

  it('ゲーム中の獲得は累積正解 10, 25, 50, 90, 150 個目', () => {
    const g = mk([0]);
    g.advanceTo(1000 + 1000 * 149);
    const r = rewards(g);
    expect(r.map((e) => e.index + 1)).toEqual([10, 25, 50, 90, 150]);
    expect(r.map((e) => e.nth)).toEqual([1, 2, 3, 4, 5]);
    expect(r.map((e) => e.nextRequired)).toEqual([15, 25, 40, 60, 85]);
  });

  it('不正解でもゲージ（正解数・区間合計）は維持される', () => {
    const g = mk([0, 0, 0, 1, 0]);
    g.advanceTo(4000);
    expect(g.gauge.count).toBe(3);
    expect(g.gauge.sum).toBe(300);
    g.advanceTo(5000);
    expect(g.gauge.count).toBe(4);
    expect(g.gauge.sum).toBe(400);
  });

  it('満タン時だけボーナス（区間合計×50%）、空きがあれば回復', () => {
    // 満タン：10問正解 → ボーナス floor(1000 × 0.5)
    const full = mk([0]);
    full.advanceTo(10000);
    expect(rewards(full)).toMatchObject([{ kind: 'bonus', bonus: 500, barrier: 3 }]);
    expect(full.score).toBe(1500);
    expect(full.bonusScore).toBe(500);

    // 1回ミス（バリア2）→ 10問正解で回復、ボーナスなし
    const dmg = mk([1, 0]);
    dmg.advanceTo(11000);
    expect(rewards(dmg)).toMatchObject([{ kind: 'recover', bonus: 0, barrier: 3, index: 10 }]);
    expect(dmg.barrier).toBe(3);
    expect(dmg.score).toBe(1000);
  });

  it('ボーナスはゲージに再加算しない', () => {
    const g = mk([0]);
    g.advanceTo(10000);
    expect(g.gauge.count).toBe(0);
    expect(g.gauge.sum).toBe(0);
    g.advanceTo(25000);
    // 2回目：区間15問 × 100 = 1500 → 750（1回目のボーナス500は入らない）
    expect(rewards(g)).toMatchObject([{ bonus: 500 }, { bonus: 750 }]);
  });

  it('回復とボーナスの両方で共通の獲得回数が増える', () => {
    const g = mk([1, 0]); // ゲート0でミス → 10問目で回復（満タンに）→ 次の15問でボーナス
    g.advanceTo(1000 + 1000 * 25);
    const r = rewards(g);
    expect(r.map((e) => e.kind)).toEqual(['recover', 'bonus']);
    expect(g.gauge.got).toBe(2);
    expect(g.gauge.recovered).toBe(1);
    expect(g.gauge.bonusTimes).toBe(1);
    expect(r[1].bonus).toBe(750);
    expect(r[1].index).toBe(25);
  });

  it('蓄積区間中に速度倍率が変わっても、区間合計は実際の得点の合計', () => {
    for (const mode of ['effective', 'step'] as const) {
      const g = mk([0], (c) => {
        c.tempo = { initialIntervalMs: 1000, minIntervalMs: 100, levelStepGates: 3 };
        c.levelUpPattern = ['speed'];
        c.score.speedMultMode = mode;
      });
      g.advanceTo(g.gateTime(9));
      // レベル0〜3の間隔 1000, 833, 714, 625 → 倍率 100, 120, 140, 160（両方式で同じ）
      expect(g.stats.map((s) => s.points)).toEqual([100, 100, 100, 120, 120, 120, 140, 140, 140, 160]);
      expect(rewards(g)).toMatchObject([{ kind: 'bonus', bonus: 620 }]); // floor(1240 × 0.5)
    }
  });

  it('レベル上昇やミスでは必要数が変わらない', () => {
    const g = mk([0, 1, 1, 0], (c) => (c.tempo.levelStepGates = 2));
    g.advanceTo(g.gateTime(11)); // 0:正 1,2:誤（バリア1）3..11:正 → 正解10問目はゲート11
    const r = rewards(g);
    expect(r).toMatchObject([{ index: 11, kind: 'recover', nth: 1 }]);
  });

  it('終了時に未獲得ゲージは消滅し、通常点と取得済みボーナスは残る', () => {
    const g = mk([...Array(10).fill(0), ...Array(5).fill(0), 1, 1, 1]);
    g.advanceTo(100000);
    const ev = g.drainEvents();
    const over = ev.find((e) => e.type === 'over');
    expect(over).toMatchObject({ index: 17, unclaimed: { count: 5, sum: 500 }, score: 2000 });
    expect(g.normalScore).toBe(1500);
    expect(g.bonusScore).toBe(500);
    expect(g.score).toBe(2000);
    expect(g.summary().unclaimed).toEqual({ count: 5, sum: 500 });
  });

  it('RewardGauge 単体：換算率は100倍の整数で切り捨て', () => {
    const cfg = { initialRequired: 2, step: 1, bonusRate: 0.33 };
    const gauge = new RewardGauge(cfg);
    expect(gauge.addCorrect(101, true)).toBeNull();
    expect(gauge.addCorrect(100, true)).toEqual({ kind: 'bonus', bonus: 66, nth: 1 }); // floor(201×33/100)
    expect(gauge.required).toBe(3);
  });
});
