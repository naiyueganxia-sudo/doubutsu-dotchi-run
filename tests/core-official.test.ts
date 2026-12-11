import { describe, expect, it } from 'vitest';
import { OFFICIAL_COURSE_PRESET, OFFICIAL_TEMPO_PRESET, TEMPO_PRESETS, defaultConfig, officialConfig } from '../src/core/config.ts';
import { makeSpec } from '../src/app/run.ts';
import { defaultSettings } from '../src/app/settings.ts';
import { applyInterval } from '../src/app/spacing.ts';
import { coursePreset } from '../src/course/index.ts';

/** U-29（ユーザー決定 2026-12-10）：一般向けの設定は core の officialConfig() 1か所。画面の通常プレイと同じ値・同じハッシュ */
describe('一般向けの設定（officialConfig）', () => {
  it('標準テンポ＋最初広め加速強め：2500→500ms・10問ごと・増分0.3。ほかは既定のまま', () => {
    const c = officialConfig();
    expect(c.tempo).toEqual({ initialIntervalMs: 2500, minIntervalMs: 500, levelStepGates: 10 });
    expect(c.speedMultStep).toBe(0.3);
    const d = defaultConfig('standard');
    expect({ ...c, tempo: d.tempo, speedMultStep: d.speedMultStep }).toEqual(d);
    // TEMPO_PRESETS の値は変えていない
    expect(TEMPO_PRESETS.standard.initialIntervalMs).toBe(2000);
    expect(OFFICIAL_TEMPO_PRESET).toBe('standard');
    expect(OFFICIAL_COURSE_PRESET).toBe('mix');
  });

  it('画面の通常プレイの設定と、項目の順まで同じ（設定のハッシュが変わらない）', () => {
    expect(JSON.stringify(officialConfig())).toBe(JSON.stringify(applyInterval('ramp', defaultConfig('standard'))));
    const spec = makeSpec(defaultSettings());
    expect(JSON.stringify(spec.cfg)).toBe(JSON.stringify(officialConfig()));
    expect(JSON.stringify(spec.courseCfg)).toBe(JSON.stringify(coursePreset(OFFICIAL_COURSE_PRESET)));
  });

  it('呼ぶたびに別のオブジェクト（書き換えても次に影響しない）', () => {
    const a = officialConfig();
    a.barrier.initial = 9;
    expect(officialConfig().barrier.initial).toBe(3);
  });
});
