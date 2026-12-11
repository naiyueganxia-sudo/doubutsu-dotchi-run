import { describe, expect, it } from 'vitest';
import { encodeLog } from '../src/core/replay.ts';
import { makeSpec, OFFICIAL, OFFICIAL_BEST_KEY, respec } from '../src/app/run.ts';
import { defaultSettings } from '../src/app/settings.ts';
import { isOfficialSpec, RANKING_BEST_KEY, rankingEligibility, rankingSetup } from '../src/net/rankingTarget.ts';
import { isAnimalId, qualifyRank, withRanks } from '../src/net/rankingTypes.ts';
import { GHOST_OPT_IN_DEFAULT } from '../src/net/rankingConfig.ts';
import { ANIMAL_IDS } from '../src/render/animals.ts';
import { verifyRun } from '../server/src/verify.ts';
import { playOfficial } from './ranking-helpers.ts';

describe('ランキングの対象（1つだけ。R-10）', () => {
  it('対象は一般向けの設定 OFFICIAL', () => {
    expect(OFFICIAL).toEqual({ tempo: 'standard', coursePreset: 'mix', playtest: 'default', interval: 'ramp' });
  });

  it('サーバーが組み立てる設定は画面の makeSpec（通常プレイ）と完全に一致する（再計算が画面と同じになる）', () => {
    const spec = makeSpec(defaultSettings(), null, () => 0);
    const { cfg, courseCfg } = rankingSetup();
    expect(cfg).toEqual(spec.cfg);
    expect(courseCfg).toEqual(spec.courseCfg);
    expect(isOfficialSpec(spec)).toBe(true);
  });

  it('見た目の設定（扉の距離・動物など）を変えても対象のまま・同じ設定', () => {
    const s = defaultSettings();
    s.gateSpacing = 1.0;
    s.animal = 'cat';
    const spec = makeSpec(s, null, () => 0.5);
    expect(isOfficialSpec(spec)).toBe(true);
    expect(spec.cfg).toEqual(rankingSetup().cfg);
  });

  it('端末内の自己ベストのキーと同じキーを使う（重複させない）', () => {
    expect(RANKING_BEST_KEY).toBe(OFFICIAL_BEST_KEY);
    expect(makeSpec(defaultSettings()).bestKey).toBe(RANKING_BEST_KEY);
  });

  it('開発者設定・同じシードの再挑戦・途中でやめた・0点・整理券なしは対象外', () => {
    const spec = makeSpec(defaultSettings());
    expect(rankingEligibility(spec, 'barrier', 100, spec.seed)).toEqual({ ok: true });
    expect(rankingEligibility(spec, 'quit', 100, spec.seed)).toEqual({ ok: false, reason: 'quit' });
    expect(rankingEligibility(spec, 'error', 100, spec.seed)).toEqual({ ok: false, reason: 'quit' });
    expect(rankingEligibility(spec, 'barrier', 0, spec.seed)).toEqual({ ok: false, reason: 'zero' });
    expect(rankingEligibility(spec, 'barrier', 100, null)).toEqual({ ok: false, reason: 'noTicket' });
    expect(rankingEligibility(spec, 'barrier', 100, spec.seed + 1)).toEqual({ ok: false, reason: 'noTicket' });
    expect(rankingEligibility(respec(spec), 'barrier', 100, spec.seed)).toEqual({ ok: false, reason: 'sameSeed' });
    const dev = defaultSettings();
    dev.dev.enabled = true;
    const devSpec = makeSpec(dev);
    expect(rankingEligibility(devSpec, 'barrier', 100, devSpec.seed)).toEqual({ ok: false, reason: 'dev' });
    expect(rankingEligibility({ ...spec, coursePresetId: 'tabemono' }, 'barrier', 100, spec.seed)).toEqual({ ok: false, reason: 'setting' });
  });
});

describe('順位と動物', () => {
  it('同点は同じ順位、30位と同点では表に入れない', () => {
    expect(withRanks([{ score: 9 }, { score: 9 }, { score: 5 }]).map((r) => r.rank)).toEqual([1, 1, 3]);
    const full = Array.from({ length: 30 }, (_, i) => ({ score: 300 - i * 10 }));
    expect(qualifyRank(full, 10)).toBeNull();
    expect(qualifyRank(full, 11)).toBe(30);
    expect(qualifyRank(full, 1000)).toBe(1);
    expect(qualifyRank([], 1)).toBe(1);
    expect(qualifyRank([], 0)).toBeNull();
  });

  it('「ゴーストに出してよい」の初期値は ON（仮値。Q-48 ユーザー決定）', () => {
    expect(GHOST_OPT_IN_DEFAULT).toBe(true);
  });

  it('名前の代わりの動物：画面の12種類の ID だけを受け付ける', () => {
    expect(ANIMAL_IDS).toHaveLength(12);
    for (const id of ANIMAL_IDS) expect(isAnimalId(id)).toBe(true);
    for (const bad of ['omakase', '', 'Shiba', 'しばいぬ', 'toString', 'constructor', 1, null, undefined, {}]) expect(isAnimalId(bad)).toBe(false);
  });
});

describe('サーバーの再計算の重さ（Workers の CPU 時間の目安。このPC・Node の値で、Cloudflare 上の値ではない）', () => {
  it('長いプレイでも再計算できる（時間は表示だけ）', () => {
    const rows: string[] = [];
    for (const acc of [0.85, 0.97, 0.995]) {
      const g = playOfficial(1234, { accuracy: acc, maxMs: 60 * 60 * 1000 });
      const log = encodeLog(g.inputs)!;
      const t0 = performance.now();
      const v = verifyRun(1234, log, g.score);
      const ms = performance.now() - t0;
      if (g.status === 'over') expect(v.ok).toBe(true);
      rows.push(`正解率${acc}：ゲート ${g.nextGate}・プレイ ${(g.now / 1000).toFixed(0)}秒・記録 ${log.length}文字・再計算 ${ms.toFixed(1)}ms`);
    }
    console.log(rows.join('\n'));
  });
});
