import { describe, expect, it } from 'vitest';
import { defaultVersusConfig, VERSUS_RULE_VERSION } from '../src/core/config.ts';
import { defaultOnlineConfig, parseDevPrefs } from '../src/online/config.ts';
import { MatchRunner } from '../server-online/src/match.ts';
import { TestEnv } from './online-harness.ts';

/**
 * 対戦の順位の決め方（core の VERSUS_RULE_VERSION 3 から：通過ゲート数 → スコア、同点は同順位、最後の1人は前の人を越えるまで走る）。
 * サーバーの判定（MatchRunner）と照合（verify）が core の既定で動くこと、開発者画面の値で部屋ごとに比べられること。
 */
describe('対戦の順位の決め方（core の版3）', () => {
  it('既定は core の既定と同じ（rankTie same・survivor lead）', () => {
    expect(VERSUS_RULE_VERSION).toBeGreaterThanOrEqual(3); // 3：survivor lead が既定（4 は Q-41 で CPU を予定の難易度に。順位の決め方は同じ）
    const cfg = defaultOnlineConfig();
    expect(cfg.rankTie).toBe(defaultVersusConfig().rankTie);
    expect(cfg.survivor).toBe(defaultVersusConfig().survivor);
    expect(cfg.survivor).toBe('lead');
    const m = new MatchRunner(cfg, 3, [{ kind: 'human', animal: null }, { kind: 'cpu', level: 'strong' }], 10_000);
    expect(m.v.vcfg.survivor).toBe('lead');
    expect(m.v.vcfg.rankTie).toBe('same');
  });

  it('判定と照合（verify）は同じ決め方を使う：lead でも wins でも、終わったあとの再計算と一致する', () => {
    for (const survivor of ['lead', 'wins'] as const) {
      for (const rankTie of ['same', 'time'] as const) {
        const m = new MatchRunner({ ...defaultOnlineConfig(), survivor, rankTie }, 3, [{ kind: 'human', animal: null }, { kind: 'cpu', level: 'weak' }, { kind: 'cpu', level: 'strong' }], 10_000);
        expect(m.v.vcfg.survivor).toBe(survivor);
        expect(m.v.vcfg.rankTie).toBe(rankTie);
        for (let t = 0; t < 600_000 && !m.isOver(); t += 50) m.tick(10_000 + t);
        expect(m.isOver()).toBe(true);
        expect(m.verified).toBe(true);
      }
    }
  });

  it('開発者画面の値の点検：決まった値だけ通す', () => {
    expect(parseDevPrefs({ rankTie: 'time', survivor: 'wins' })).toEqual({ rankTie: 'time', survivor: 'wins' });
    expect(parseDevPrefs({ rankTie: 'x', survivor: 1 })).toEqual({});
  });

  async function privateMatch(allowDev: boolean, hostDev: object | undefined, guestDev?: object) {
    const env = new TestEnv('4545', 9, {}, { allowDev });
    const host = env.client(10_000, 30, hostDev);
    await host.c.createRoom(null);
    env.sim.runUntil(env.sim.now + 300);
    const guest = env.client(20_000, 30, guestDev);
    guest.c.joinRoom('4545', null);
    env.sim.runUntil(env.sim.now + 500);
    host.c.start();
    env.sim.runUntil(env.sim.now + 300);
    return env.room.match!.v.vcfg;
  }

  it('プライベートルーム：ホストの開発者画面の値を使う（ALLOW_DEV_PREFS のときだけ。ほかの人の値は使わない）', async () => {
    expect(await privateMatch(true, { survivor: 'wins', rankTie: 'time' })).toMatchObject({ survivor: 'wins', rankTie: 'time' });
    expect(await privateMatch(true, undefined, { survivor: 'wins', rankTie: 'time' })).toMatchObject({ survivor: 'lead', rankTie: 'same' });
    expect(await privateMatch(false, { survivor: 'wins', rankTie: 'time' })).toMatchObject({ survivor: 'lead', rankTie: 'same' });
  });

  it('ランクマッチ：その部屋の最初の人の値を使う', async () => {
    const env = new TestEnv('0000', 5, {}, { ranked: true, allowDev: true });
    const a = env.client(50_000, 30, { rankedWaitMs: 5000, survivor: 'wins' });
    a.c.joinRanked(null);
    await env.advance(1000);
    await env.advance(5000);
    const room = env.lobby!.list()[0]!;
    expect(room.match!.v.vcfg.survivor).toBe('wins');
    expect(room.match!.v.vcfg.rankTie).toBe('same');
  });
});
