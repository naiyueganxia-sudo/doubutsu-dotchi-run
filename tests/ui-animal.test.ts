import { describe, expect, it } from 'vitest';
import { makeRecord, makeSpec, prepareRun, respec } from '../src/app/run.ts';
import { defaultSettings, normalizeSettings } from '../src/app/settings.ts';
import { drawAnimal } from '../src/render/animal.ts';
import { ANIMALS, ANIMAL_CHOICES, ANIMAL_IDS, resolveAnimal } from '../src/render/animals.ts';

/** 呼び出しを受け流すだけの Canvas（描画が例外なく最後まで通るかを見る） */
function fakeCtx(): CanvasRenderingContext2D {
  const calls = { n: 0 };
  const target: Record<string, unknown> = {
    createRadialGradient: () => ({ addColorStop: () => undefined }),
  };
  return new Proxy(target, {
    get(t, k) {
      if (k === '__calls') return calls.n;
      if (k in t) return t[k as string];
      return () => {
        calls.n += 1;
      };
    },
    set(t, k, v) {
      t[k as string] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

describe('動物の種類', () => {
  it('12種類、id と名前が重ならない', () => {
    expect(ANIMALS.length).toBe(12);
    expect(new Set(ANIMAL_IDS).size).toBe(12);
    expect(new Set(ANIMALS.map((a) => a.name)).size).toBe(12);
    expect(ANIMAL_CHOICES[0]).toBe('omakase');
    for (const a of ANIMALS) for (const c of [a.fur, a.dark, a.light, a.outline]) expect(c, a.id).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('すべての動物を後ろ姿・正面・走り・バリア付きで描ける', () => {
    for (const id of ANIMAL_IDS) {
      for (const facing of ['back', 'front'] as const) {
        const ctx = fakeCtx();
        drawAnimal(ctx, 100, 200, 30, 1234, { lean: 0.5, barrier: 3, barrierMax: 3, hurt: 0.5, joy: 0.4, still: false, facing }, id);
        expect((ctx as unknown as { __calls: number }).__calls, `${id} ${facing}`).toBeGreaterThan(20);
      }
    }
  });

  it('希望があればそれ、おまかせは見た目用の乱数で12種類のどれか', () => {
    expect(resolveAnimal('panda', () => 0.99)).toBe('panda');
    const seen = new Set(Array.from({ length: 12 }, (_, i) => resolveAnimal('omakase', () => (i + 0.5) / 12)));
    expect(seen.size).toBe(12);
    expect(resolveAnimal('omakase', () => 0)).toBe(ANIMAL_IDS[0]);
    expect(resolveAnimal('omakase', () => 1)).toBe(ANIMAL_IDS[11]); // 1 ちょうどでも範囲外にしない
  });

  it('希望は保存値から読み込み、既定はおまかせ', () => {
    expect(defaultSettings().animal).toBe('omakase');
    expect(normalizeSettings({ animal: 'fox' }).animal).toBe('fox');
    expect(normalizeSettings({ animal: 'dragon' }).animal).toBe('omakase');
  });
});

describe('動物は見た目だけ（出題・設定ハッシュ・自己ベストの区分に入らない）', () => {
  it('どの動物でも、同じシードの条件・自己ベストのキー・出題は同じ', () => {
    for (const dev of [false, true]) {
      const base = defaultSettings();
      base.dev.enabled = dev;
      base.animal = 'shiba';
      const a = makeSpec(base, 42);
      const pa = prepareRun(a);
      if (!pa.ok) throw new Error(pa.title);
      for (const choice of ANIMAL_CHOICES) {
        for (const r of [0, 0.5, 0.99]) {
          const s = defaultSettings();
          s.dev.enabled = dev;
          s.animal = choice;
          const b = makeSpec(s, 42, () => r);
          expect(b.bestKey).toBe(a.bestKey);
          expect(b.cfg).toEqual(a.cfg);
          expect(b.courseCfg).toEqual(a.courseCfg);
          expect(b.seed).toBe(42);
          const pb = prepareRun(b);
          if (!pb.ok) throw new Error(pb.title);
          expect(pb.course.signature()).toBe(pa.course.signature());
          for (let i = 0; i < 20; i++) expect(pb.course.get(i).question).toBe(pa.course.get(i).question);
        }
      }
    }
  });

  it('おまかせは見た目用の乱数で決まり、プレイの記録に入る。同じコースの再挑戦では同じ動物', () => {
    const s = defaultSettings();
    const spec = makeSpec(s, 9, () => 0.5);
    expect(spec.animal).toBe(ANIMAL_IDS[6]);
    expect(spec.animalOmakase).toBe(true);
    expect(respec(spec).animal).toBe(spec.animal);
    const prep = prepareRun(spec);
    if (!prep.ok) throw new Error(prep.title);
    const rec = makeRecord(spec, prep.game, prep.course, { endReason: 'quit', pauses: [], presses: 0, day: '2026-11-29' });
    expect(rec.animal).toBe(spec.animal);
    s.animal = 'frog';
    const fixed = makeSpec(s, 9, () => 0.5);
    expect(fixed.animal).toBe('frog');
    expect(fixed.animalOmakase).toBe(false);
  });
});

describe('初期コース', () => {
  it('初期はミックス。保存済みの選択はそちらを優先。テンポ・試遊パターンの初期値は変えない', () => {
    const d = defaultSettings();
    expect(d.coursePreset).toBe('mix');
    expect(d.tempo).toBe('standard');
    expect(d.playtest).toBe('default');
    expect(normalizeSettings({}).coursePreset).toBe('mix');
    expect(normalizeSettings({ coursePreset: 'ikimonoYomi' }).coursePreset).toBe('ikimonoYomi');
    expect(normalizeSettings({ coursePreset: 'tabemono' }).coursePreset).toBe('tabemono');
    expect(makeSpec(d).coursePresetId).toBe('mix');
  });
});
