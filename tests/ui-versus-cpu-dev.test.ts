import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultVersusConfig } from '../src/core/config.ts';
import { prepareRun, makeSpec } from '../src/app/run.ts';
import { CPU_TUNABLES, defaultSettings, normalizeCpuOverrides, normalizeSettings } from '../src/app/settings.ts';
import { buildVersus, versusRuleConfig } from '../src/app/versusPlay.ts';

/** CPU の迷い（Q-44 の 24、VERSUS_RULE_VERSION 5）の値を開発者画面から変える（2026-12-11）。今は開発者画面の CPU 対戦だけに効く */

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('設定', () => {
  it('既定は何も変えない（cpuStyle null・cpu 空 → コアの既定そのまま）', () => {
    const s = defaultSettings();
    expect(s.versusRule).toEqual({ rankTie: null, survivor: null, cpuStyle: null, cpu: {} });
    expect(versusRuleConfig(s.versusRule)).toEqual(defaultVersusConfig());
    expect(versusRuleConfig({ rankTie: null, survivor: null })).toEqual(defaultVersusConfig());
  });

  it('動き方と、強さごとの値（書いた項目だけ置きかえる）', () => {
    const c = versusRuleConfig({ rankTie: null, survivor: null, cpuStyle: 'plain', cpu: { weak: { decideMedianMs: 800, waver: 0.2 }, strong: { baseAcc: 0.95 } } });
    const d = defaultVersusConfig();
    expect(c.cpuStyle).toBe('plain');
    expect(c.cpu.weak).toEqual({ ...d.cpu.weak, decideMedianMs: 800, waver: 0.2 });
    expect(c.cpu.normal).toEqual(d.cpu.normal);
    expect(c.cpu.strong).toEqual({ ...d.cpu.strong, baseAcc: 0.95 });
    // 既定の設定は書きかえない
    expect(defaultVersusConfig().cpu.weak.decideMedianMs).toBe(650);
  });

  it('保存した値の点検：範囲外・知らない項目・知らない強さは捨てる。整数の項目は丸める', () => {
    expect(normalizeCpuOverrides({ weak: { decideMedianMs: 700.4, waver: 1.5, readMedianMs: 1 }, normal: { decideSigma: -1 }, hard: { waver: 0.1 } })).toEqual({ weak: { decideMedianMs: 700 } });
    expect(normalizeSettings({ versusRule: { cpuStyle: 'robot', cpu: 'x' } }).versusRule).toEqual({ rankTie: null, survivor: null, cpuStyle: null, cpu: {} });
    expect(normalizeSettings({ versusRule: { cpuStyle: 'human', cpu: { strong: { accDropQ: 0.04 } } } }).versusRule.cpu).toEqual({ strong: { accDropQ: 0.04 } });
    expect(CPU_TUNABLES.map((t) => t.key)).toEqual(['decideMedianMs', 'decideSigma', 'decideSpeedExp', 'waver', 'baseAcc', 'accDropQ', 'accDropC']);
  });

  it('CPU 対戦に効く：同じシードでも、plain と human で CPU の入力の計画が変わる', () => {
    const spec = makeSpec(defaultSettings(), 777);
    const plan = (style: 'human' | 'plain') => {
      const prep = prepareRun(makeSpec(defaultSettings(), 777));
      if (!prep.ok) throw new Error('prep');
      const v = buildVersus(spec, prep.course, 4, null, [], versusRuleConfig({ rankTie: null, survivor: null, cpuStyle: style }));
      v.advanceTo(30_000);
      // CPU の席（自分＝0 以外）の入力の時刻と数
      return JSON.stringify(v.players.map((_, i) => (i === 0 ? [] : v.seatInputs(i).map((x) => x.t))));
    };
    expect(plan('human')).not.toBe(plan('plain'));
  });
});

describe('開発者画面・app', () => {
  it('CPU 対戦の欄に、動き方のチップと強さ × 7項目の表。空欄の薄い数字はコアの既定', () => {
    const dev = read('src/ui/dev.ts');
    expect(dev).toContain("id: 'f-vrule-cpuStyle'");
    expect(dev).toContain('id: `f-vcpu-${lv}-${t.key}`');
    expect(dev).toContain('placeholder: String(vdef.cpu[lv][t.key]),');
  });
  it('app は versusRuleConfig(this.settings.versusRule) で CPU 対戦を作る（部屋には渡さない）', () => {
    const app = read('src/app/app.ts');
    expect(app).toContain('versusRuleConfig(this.settings.versusRule)');
    const od = app.slice(app.indexOf('private onlineClientDev('), app.indexOf('private botReveal('));
    expect(od).not.toMatch(/cpuStyle|\.cpu\b/);
  });
});
