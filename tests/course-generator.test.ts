import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/core/config.ts';
import { Tempo } from '../src/core/tempo.ts';
import type { GateContent, LevelOfGate } from '../src/core/types.ts';
import {
  COURSE_PRESET_ORDER,
  CourseGenerationError,
  CourseGenerator,
  DataIndex,
  MATCH_RULE,
  checkCourseConfig,
  coursePreset,
  directionProfile,
  pairKey,
  type CourseConfig,
} from '../src/course/index.ts';
import { DEFAULT_DATASET, RAW_GROUPS, buildDataset, type Dataset } from '../src/data/index.ts';
import type { RawGroup } from '../src/data/concepts.ts';

const tempo = new Tempo(defaultConfig('short'));
const levelOf: LevelOfGate = (i) => tempo.stateForGate(i);
const N = 500;

function gen(seed: number, course: CourseConfig, data?: Dataset, lv: LevelOfGate = levelOf): CourseGenerator {
  return new CourseGenerator({ seed, course, levelOf: lv, data });
}
function run(g: CourseGenerator, n = N): GateContent[] {
  const out: GateContent[] = [];
  for (let i = 0; i < n; i++) out.push(g.get(i));
  return out;
}

// ---------------------------------------------------------------------------
// 独立したチェッカー：生成器・DataIndex を使わず、生データ（RAW_GROUPS）から直接判定する
// ---------------------------------------------------------------------------
function makeIndependentChecker(groups: readonly RawGroup[]) {
  const kata = (s: string) => [...s].map((ch) => (ch >= 'ぁ' && ch <= 'ゖ' ? String.fromCharCode(ch.charCodeAt(0) + 96) : ch)).join('');
  const meanings = new Map<string, Set<string>>(); // 表示文字列 → 概念ID
  const syn = new Map<string, string[]>();
  const ambiguous = new Set<string>();
  const add = (t: string, id: string) => meanings.set(t, new Set([...(meanings.get(t) ?? []), id]));
  for (const g of groups)
    for (const [id, kanji, hira, , ex] of g.items) {
      add(kanji, id);
      add(hira, id);
      add(kata(hira), id);
      if (ex?.e) {
        add(ex.e, id);
        if (ex.ea) ambiguous.add(ex.e);
      }
      syn.set(id, [...(ex?.syn ?? [])]);
    }
  const closure = (id: string) => {
    const seen = new Set([id]);
    const st = [id];
    while (st.length) for (const s of syn.get(st.pop()!) ?? []) if (!seen.has(s)) (seen.add(s), st.push(s));
    return seen;
  };
  /** 文字列が指す意味（同義を広げた概念IDの集合の集合） */
  const meaningsOf = (t: string) => [...(meanings.get(t) ?? [])].map(closure);
  const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));
  return (g: GateContent): string | null => {
    if (g.choices[0] === g.choices[1]) return '左右が同じ表示';
    for (const t of [g.question, ...g.choices]) if (ambiguous.has(t)) return `曖昧な表現 ${t}`;
    const qm = meaningsOf(g.question);
    if (qm.length === 0) return '問題が未知の文字列';
    // 問題の文字列が複数の意味を指さない（同義は1つの意味）
    if (qm.some((m) => !sameSet(m, qm[0]))) return `問題が複数の意味を指す ${g.question}`;
    const qIds = qm[0];
    const correct = g.choices.map((ch) => [...(meanings.get(ch) ?? [])].some((id) => qIds.has(id)));
    if (correct.filter(Boolean).length !== 1) return `正解が ${correct.filter(Boolean).length} 個`;
    if (!correct[g.answerLane]) return '正解レーンが違う';
    if (!qIds.has(g.meta.questionId)) return 'meta.questionId が問題と合わない';
    if (qIds.has(g.meta.distractorId)) return '不正解候補が同じ意味';
    if (g.choices[g.answerLane] !== g.meta.answerText) return 'answerText が違う';
    return null;
  };
}

const check = makeIndependentChecker(RAW_GROUPS);
/** 正解方向に関係しない部分（問題の並び） */
const shape = (g: GateContent) => ({
  label: g.label,
  question: g.question,
  answer: g.meta.answerText,
  pair: [...g.choices].sort(),
  meta: { ...g.meta },
});

describe('決定性', () => {
  it('同じシード・設定・データ版なら同じ500ゲート（問い合わせ順にもよらない）', () => {
    for (const id of COURSE_PRESET_ORDER) {
      const a = run(gen(777, coursePreset(id)));
      const g2 = gen(777, coursePreset(id));
      g2.get(N - 1); // 先に後ろを取る
      const b = Array.from({ length: N }, (_, i) => g2.get(N - 1 - i)).reverse();
      expect(JSON.stringify(b), id).toBe(JSON.stringify(a));
      expect(gen(777, coursePreset(id)).signature()).toBe(g2.signature());
    }
  });

  it('一度作ったゲートは変わらない（同じオブジェクト）', () => {
    const g = gen(5, coursePreset('mix'));
    const first = g.get(10);
    g.get(300);
    expect(g.get(10)).toBe(first);
  });

  it('シードが違えば違うコース', () => {
    const a = run(gen(1, coursePreset('ikimonoYomi')), 100).map((g) => g.question);
    const b = run(gen(2, coursePreset('ikimonoYomi')), 100).map((g) => g.question);
    expect(a).not.toEqual(b);
  });
});

describe('乱数の独立性', () => {
  it('正解方向の設定を変えても問題の並びは変わらない', () => {
    for (const id of COURSE_PRESET_ORDER) {
      const base = run(gen(4242, coursePreset(id))).map(shape);
      const variants: CourseConfig[] = [];
      for (const p of ['leftLean', 'rightLean', 'switchy', 'sticky'] as const) {
        const c = coursePreset(id);
        c.direction = { ...c.direction, mode: 'fixed', profile: directionProfile(p) };
        variants.push(c);
      }
      const pers = coursePreset(id);
      pers.direction = { ...pers.direction, mode: 'personality' };
      variants.push(pers);
      for (const v of variants) {
        const gates = run(gen(4242, v));
        expect(gates.map(shape), `${id} ${v.direction.mode} ${v.direction.profile.label}`).toEqual(base);
      }
    }
  });

  it('正解方向の割合が設定どおり（仮設定の確認）', () => {
    const lanes = (p: Parameters<typeof directionProfile>[0]) => {
      const c = coursePreset('ikimonoYomi');
      c.direction = { ...c.direction, mode: 'fixed', profile: directionProfile(p) };
      return run(gen(99, c), 2000).map((g) => g.answerLane);
    };
    const leftRate = (l: number[]) => l.filter((x) => x === 0).length / l.length;
    const switchRate = (l: number[]) => l.slice(1).filter((x, i) => x !== l[i]).length / (l.length - 1);
    expect(leftRate(lanes('even'))).toBeCloseTo(0.5, 1);
    expect(leftRate(lanes('leftLean'))).toBeCloseTo(0.62, 1);
    expect(leftRate(lanes('rightLean'))).toBeCloseTo(0.38, 1);
    expect(switchRate(lanes('switchy'))).toBeCloseTo(0.68, 1);
    expect(switchRate(lanes('sticky'))).toBeCloseTo(0.32, 1);
  });

  it('personality はシードによって違う個性になる', () => {
    const c = coursePreset('omakase');
    const labels = new Set(Array.from({ length: 40 }, (_, s) => gen(s, c).directionProfile.label));
    expect(labels.size).toBeGreaterThanOrEqual(3);
  });
});

describe('正解が必ず1つ（独立したチェッカーで全ゲートを検証）', () => {
  it('全プリセット × 複数シード × 500ゲート', () => {
    for (const id of COURSE_PRESET_ORDER)
      for (const seed of [1, 2, 3, 20261128]) {
        const gates = run(gen(seed, coursePreset(id)));
        for (const g of gates) expect(check(g), `${id} seed=${seed} #${g.index} ${g.question} ${g.choices.join('/')}`).toBeNull();
      }
  });

  it('チェッカー自体が不正なゲートを見つけられる', () => {
    const ok = gen(1, coursePreset('ikimonoYomi')).get(0);
    expect(check(ok)).toBeNull();
    const bad = (q: string, c: [string, string], lane: 0 | 1 = 0) =>
      check({ ...ok, question: q, choices: c, answerLane: lane, meta: { ...ok.meta, questionId: 'kaki', distractorId: 'maguro', answerText: c[lane] } });
    expect(bad('柿', ['かき', 'かき'])).not.toBeNull();
    expect(bad('かき', ['柿', '牡蠣'])).not.toBeNull();
    expect(bad('たこ', ['蛸', '章魚'])).not.toBeNull();
    expect(bad('柿', ['まぐろ', 'かき'], 0)).not.toBeNull();
    expect(bad('🦆', ['鴨', '鮪'])).not.toBeNull();
    expect(bad('柿', ['かき', 'まぐろ'], 0)).toBeNull();
  });

  it('全プリセットの設定点検にエラーがない', () => {
    for (const id of COURSE_PRESET_ORDER) expect(checkCourseConfig(coursePreset(id)).filter((x) => x.level === 'error'), id).toEqual([]);
  });

  it('meta の内容が正しい', () => {
    const gates = run(gen(31, coursePreset('mix')));
    for (const g of gates) {
      expect(g.meta.rule).toBe('match');
      expect([1, 2, 3]).toContain(g.meta.qDiff);
      expect([1, 2, 3]).toContain(g.meta.cDiff);
      expect(g.meta.pairKey).toBe(pairKey('match', g.meta.questionId, g.meta.distractorId));
      expect(g.label.length).toBeGreaterThan(0);
    }
  });
});

describe('柿／牡蠣（同音・同表記）', () => {
  const idx = new DataIndex(DEFAULT_DATASET);
  const opts = { rejectAmbiguousQuestion: true };

  it('ルールの検証が同音・同表記・同義・曖昧を弾く', () => {
    expect(MATCH_RULE.check(idx, '柿', ['かき', 'かき'], 0, opts)).toContain('same-display');
    expect(MATCH_RULE.check(idx, 'かき', ['柿', '牡蠣'], 0, opts)).toContain('multiple-correct');
    expect(MATCH_RULE.check(idx, 'かき', ['柿', '鮪'], 0, opts)).toContain('question-multi');
    expect(MATCH_RULE.check(idx, 'かき', ['柿', '鮪'], 0, { rejectAmbiguousQuestion: false })).toEqual([]);
    expect(MATCH_RULE.check(idx, '柿', ['かき', 'まぐろ'], 0, opts)).toEqual([]);
    expect(MATCH_RULE.check(idx, '柿', ['まぐろ', 'かき'], 0, opts)).toContain('wrong-lane');
    // 同義（蛸／章魚）
    expect(MATCH_RULE.check(idx, 'たこ', ['蛸', '章魚'], 0, opts)).toContain('multiple-correct');
    expect(MATCH_RULE.check(idx, 'たこ', ['蛸', '烏賊'], 0, opts)).toEqual([]);
    // 曖昧な絵文字
    expect(MATCH_RULE.check(idx, '🦅', ['鷲', '鳩'], 0, opts).some((x) => x.startsWith('ambiguous-rep'))).toBe(true);
  });

  it('柿と牡蠣だけが候補になるデータでも、2つが同じゲートに並ばない', () => {
    const data = buildDataset([
      { domain: 'たべもの', kind: '果物', items: [['kaki', '柿', 'かき', 1], ['momo', '桃', 'もも', 1], ['kuri', '栗', 'くり', 1]] },
      { domain: 'いきもの', kind: '海の生き物', items: [['kaki_shell', '牡蠣', 'かき', 3, { t: ['食材'] }]] },
    ]);
    for (const reps of [
      { q: 'kanji', a: 'hira' },
      { q: 'hira', a: 'kanji' },
      { q: 'kata', a: 'kanji' },
    ] as const) {
      const c = coursePreset('tabemono');
      c.genres = { options: [{ id: 'all', label: 'all', answer: '*', distractor: '*', relax: [] }], policy: { mode: 'fixed' } };
      c.reps = { options: [{ ...reps }], policy: { mode: 'fixed' } };
      const gates = run(gen(3, c, data), 300);
      const chk = makeIndependentChecker([
        { domain: '', kind: '', items: [['kaki', '柿', 'かき', 1], ['momo', '桃', 'もも', 1], ['kuri', '栗', 'くり', 1], ['kaki_shell', '牡蠣', 'かき', 3]] },
      ]);
      for (const g of gates) {
        expect(chk(g), `${reps.q}>${reps.a} ${g.question} ${g.choices}`).toBeNull();
        expect([g.meta.questionId, g.meta.distractorId].sort().join()).not.toBe('kaki,kaki_shell');
        if (reps.q !== 'kanji') expect(['かき', 'カキ']).not.toContain(g.question);
      }
    }
  });
});

describe('フォールバック', () => {
  const small = buildDataset([
    { domain: 'いきもの', kind: '魚類', items: [['a', '鮪', 'まぐろ', 3], ['b', '鰹', 'かつお', 3]] },
    { domain: 'たべもの', kind: '果物', items: [['c', '桃', 'もも', 1], ['d', '栗', 'くり', 1]] },
  ]);
  const one = (answer: string, distractor: string, relax: string[]): CourseConfig => {
    const c = coursePreset('ikimonoYomi');
    c.genres = { options: [{ id: 'g', label: 'g', answer, distractor, relax }], policy: { mode: 'fixed' } };
    return c;
  };

  it('難易度を下げる・タグ条件を緩める・記録が残る', () => {
    const hi: LevelOfGate = () => ({ q: 3, c: 3 });
    // 不正解候補の条件「は虫類・両生類」は0件 → 緩めた「果物」で見つかる
    const gates = run(gen(1, one('魚類', 'は虫類・両生類', ['果物', '*']), small, hi), 50);
    for (const g of gates) {
      expect(['c', 'd']).toContain(g.meta.distractorId);
      expect(g.meta.fallback).toContain('relax:tag:1:果物');
    }
    // 果物の問題（難易度1しかない）をレベル3で出す → 難易度を下げた記録
    const fr = run(gen(1, one('果物', '果物', []), small, hi), 50);
    expect(fr.some((g) => g.meta.fallback.some((f) => f.startsWith('adjust:qDiff:3→1') || f.startsWith('adjust:qDiff:2→1')))).toBe(true);
    for (const g of fr) expect(g.meta.qDiff).toBe(1);
  });

  it('候補がまったくないと、有限回で CourseGenerationError', () => {
    const c = one('魚類', '野菜', []);
    c.fallback.maxQuestionRedraws = 5;
    let err: unknown = null;
    try {
      gen(1, c, small).get(0);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CourseGenerationError);
    const e = err as CourseGenerationError;
    expect(e.index).toBe(0);
    // 問題は2つしかないので、2つ試したところで終わる（無限ループしない）
    expect(e.trail).toEqual(expect.arrayContaining(['redraw:a', 'redraw:b']));
    expect(e.trail.length).toBeLessThanOrEqual(6);
  });

  it('柿と牡蠣しかない（唯一の候補が検証で弾かれる）と、例外で止まる', () => {
    const d = buildDataset([
      { domain: 'たべもの', kind: '果物', items: [['kaki', '柿', 'かき', 1]] },
      { domain: 'いきもの', kind: '海の生き物', items: [['kaki_shell', '牡蠣', 'かき', 3]] },
    ]);
    const c = one('*', '*', []);
    expect(() => gen(1, c, d).get(0)).toThrow(CourseGenerationError);
  });

  it('問題の候補が0件のジャンルも例外（設定点検でもエラー）', () => {
    const c = one('存在しないタグ', '*', []);
    expect(() => gen(1, c, small).get(0)).toThrow(CourseGenerationError);
    expect(checkCourseConfig(c, small).some((x) => x.level === 'error')).toBe(true);
  });
});

describe('再出題の抑制', () => {
  const fish = buildDataset([
    {
      domain: 'いきもの',
      kind: '魚類',
      items: [['a', '鮪', 'まぐろ', 1], ['b', '鰹', 'かつお', 1], ['c', '鯖', 'さば', 1], ['d', '鯛', 'たい', 1]],
    },
  ]);
  const cfgWith = (minFactor: number) => {
    const c = coursePreset('ikimonoYomi');
    c.genres = { options: [{ id: 'f', label: 'f', answer: '*', distractor: '*', relax: [] }], policy: { mode: 'fixed' } };
    c.history.question = { window: 3, minFactor };
    // 履歴の重みだけを見るため、直近の除外は切る
    c.history.avoidRecentQuestions = 0;
    c.history.recentConceptFactor = 1;
    return c;
  };
  const repeats = (c: CourseConfig) => {
    const q = run(gen(8, c, fish), 3000).map((g) => g.meta.questionId);
    return q.slice(1).filter((x, i) => x === q[i]).length;
  };

  it('直前と同じ問題は減るが、0にはならない（禁止しない）', () => {
    const off = repeats(cfgWith(1)); // 抑制なし ≈ 1/4
    const on = repeats(cfgWith(0.1));
    expect(off).toBeGreaterThan(500);
    expect(on).toBeGreaterThan(0);
    expect(on).toBeLessThan(off / 4);
  });

  it('候補が1つしかなくても出せる（重みは0にならない）', () => {
    const one = buildDataset([{ domain: 'いきもの', kind: '魚類', items: [['a', '鮪', 'まぐろ', 1], ['b', '鰹', 'かつお', 1]] }]);
    const c = cfgWith(0.01);
    c.genres.options[0].answer = '魚類 AND NOT 存在しないタグ OR 魚類';
    const gates = run(gen(2, c, one), 20);
    expect(gates.length).toBe(20);
  });
});

describe('直近の同じ問題を出さない（avoidRecentQuestions）', () => {
  /** 直近 n ゲート以内に同じ問題IDが出たゲートの数 */
  const recentRepeats = (gates: readonly GateContent[], n: number) =>
    gates.filter((g, i) => gates.slice(Math.max(0, i - n), i).some((h) => h.meta.questionId === g.meta.questionId)).length;

  it('全プリセット × 全テンポ × 複数シードで、直近 N ゲート以内の再出題がほぼ0', () => {
    let total = 0;
    let rep = 0;
    for (const tp of ['short', 'standard', 'long'] as const) {
      const t = new Tempo(defaultConfig(tp));
      for (const id of COURSE_PRESET_ORDER) {
        for (let s = 1; s <= 12; s++) {
          const c = coursePreset(id);
          const n = c.history.avoidRecentQuestions;
          expect(n).toBeGreaterThanOrEqual(defaultConfig(tp).view.gatesAhead + 1);
          const gates = run(gen(s * 131, c, undefined, (i) => t.stateForGate(i)), 150);
          const r = recentRepeats(gates, n);
          // 再出題が起きたゲートは必ず meta.fallback に記録されている
          expect(r, `${tp}/${id}/seed${s}`).toBe(gates.filter((g) => g.meta.fallback.some((f) => f.startsWith('relax:recentRepeat:'))).length);
          total += gates.length;
          rep += r;
        }
      }
    }
    expect(rep / total).toBeLessThanOrEqual(0.001);
  });

  it('狙った難易度の候補が直近に出たものだけなら、別の難易度を使い adjust:recentAvoid を記録', () => {
    const d = buildDataset([
      {
        domain: 'いきもの',
        kind: '魚類',
        items: [['a', '鮪', 'まぐろ', 1], ['b', '鰹', 'かつお', 2], ['c', '鯖', 'さば', 2], ['e', '鯛', 'たい', 2], ['f', '鯉', 'こい', 3]],
      },
    ]);
    const c = coursePreset('ikimonoYomi');
    c.genres = { options: [{ id: 'f', label: 'f', answer: '*', distractor: '*', relax: [] }], policy: { mode: 'fixed' } };
    c.history.avoidRecentQuestions = 3;
    c.difficulty.question = [[1, 0, 0]]; // いつも難易度1を狙う（候補は鮪だけ）
    const gates = run(gen(3, c, d), 200);
    expect(recentRepeats(gates, 3)).toBe(0);
    const avoided = gates.filter((g) => g.meta.fallback.includes('adjust:recentAvoid'));
    expect(avoided.length).toBeGreaterThan(100);
    for (const g of avoided) expect(g.meta.qDiff).not.toBe(1);
    expect(gates.some((g) => g.meta.fallback.includes('adjust:qDiff:1→2'))).toBe(true);
  });

  it('候補が N 個以下なら再出題を許し（禁止しない）、relax:recentRepeat を記録', () => {
    const d = buildDataset([
      { domain: 'いきもの', kind: '魚類', items: [['a', '鮪', 'まぐろ', 1], ['b', '鰹', 'かつお', 1], ['c', '鯖', 'さば', 1]] },
    ]);
    const c = coursePreset('ikimonoYomi');
    c.genres = { options: [{ id: 'f', label: 'f', answer: '*', distractor: '*', relax: [] }], policy: { mode: 'fixed' } };
    c.history.avoidRecentQuestions = 5;
    const gates = run(gen(5, c, d), 60);
    expect(gates.length).toBe(60);
    // 直近2つ以外の1つが必ず選ばれる＝3つを順に回す。直近3以内は再出題なし
    expect(recentRepeats(gates, 2)).toBe(0);
    const rep = gates.filter((g) => g.meta.fallback.some((f) => f.startsWith('relax:recentRepeat:')));
    expect(rep.length).toBe(recentRepeats(gates, 5));
    expect(rep.length).toBeGreaterThan(0);
    expect(checkCourseConfig(c, d).some((x) => x.level === 'warn' && x.msg.includes('直近5問'))).toBe(true);
  });

  it('0 で無効（従来どおり履歴の重みだけ）', () => {
    const d = buildDataset([
      { domain: 'いきもの', kind: '魚類', items: [['a', '鮪', 'まぐろ', 1], ['b', '鰹', 'かつお', 1], ['c', '鯖', 'さば', 1]] },
    ]);
    const c = coursePreset('ikimonoYomi');
    c.genres = { options: [{ id: 'f', label: 'f', answer: '*', distractor: '*', relax: [] }], policy: { mode: 'fixed' } };
    c.history.avoidRecentQuestions = 0;
    c.history.question = { window: 0, minFactor: 1 };
    const gates = run(gen(5, c, d), 300);
    expect(recentRepeats(gates, 1)).toBeGreaterThan(30);
    expect(gates.every((g) => !g.meta.fallback.some((f) => /recent/i.test(f)))).toBe(true);
  });

  it('直近に出た概念は別ゲートの選択肢にも出にくい（recentConceptFactor）', () => {
    const seen = (c: CourseConfig) => {
      let k = 0;
      const gates = run(gen(9, c), 400);
      gates.forEach((g, i) => {
        const prev = gates.slice(Math.max(0, i - 3), i).flatMap((h) => [h.meta.questionId, h.meta.distractorId]);
        if (prev.includes(g.meta.distractorId) || prev.includes(g.meta.questionId)) k++;
      });
      return k;
    };
    const on = coursePreset('mix');
    const off = coursePreset('mix');
    off.history.recentConceptFactor = 1;
    expect(seen(on)).toBeLessThan(seen(off) / 2);
  });
});

describe('左右反転は同じ組み合わせ', () => {
  it('pairKey は順序によらない', () => {
    expect(pairKey('match', 'tai', 'saba')).toBe(pairKey('match', 'saba', 'tai'));
  });

  it('同じ組み合わせが左右逆に出ても同じ pairKey、組み合わせの履歴も共通', () => {
    const tiny = buildDataset([{ domain: 'いきもの', kind: '魚類', items: [['a', '鮪', 'まぐろ', 1], ['b', '鰹', 'かつお', 1]] }]);
    const c = coursePreset('ikimonoYomi');
    c.genres = { options: [{ id: 'f', label: 'f', answer: '*', distractor: '*', relax: [] }], policy: { mode: 'fixed' } };
    const gates = run(gen(1, c, tiny), 40);
    const keys = new Set(gates.map((g) => g.meta.pairKey));
    expect(keys.size).toBe(1);
    expect(new Set(gates.map((g) => g.answerLane)).size).toBe(2);
    expect(new Set(gates.map((g) => g.choices.join('/'))).size).toBeGreaterThanOrEqual(2);
  });

  it('組み合わせの履歴：左右が違っても直近の同じ組み合わせは出にくい', () => {
    const data = buildDataset([
      { domain: 'いきもの', kind: '魚類', items: [['a', '鮪', 'まぐろ', 1], ['b', '鰹', 'かつお', 1], ['c', '鯖', 'さば', 1]] },
    ]);
    const mk = (minFactor: number) => {
      const c = coursePreset('ikimonoYomi');
      c.genres = { options: [{ id: 'f', label: 'f', answer: '*', distractor: '*', relax: [] }], policy: { mode: 'fixed' } };
      c.history.question = { window: 0, minFactor: 1 };
      c.history.distractor = { window: 0, minFactor: 1 };
      c.history.pair = { window: 3, minFactor };
      const k = run(gen(4, c, data), 3000).map((g) => g.meta.pairKey);
      return k.slice(1).filter((x, i) => x === k[i]).length;
    };
    expect(mk(0.05)).toBeLessThan(mk(1) / 4);
    expect(mk(0.05)).toBeGreaterThan(0);
  });
});

describe('難易度', () => {
  it('レベルが高いほど実際の難易度が上がる', () => {
    const mean = (lv: number, key: 'qDiff' | 'cDiff') => {
      const g = run(gen(10, coursePreset('ikimonoYomi'), undefined, () => ({ q: lv, c: lv })), 400);
      return g.reduce((s, x) => s + x.meta[key], 0) / g.length;
    };
    expect(mean(3, 'qDiff')).toBeGreaterThan(mean(1, 'qDiff') + 0.4);
    expect(mean(3, 'cDiff')).toBeGreaterThan(mean(1, 'cDiff') + 0.2);
  });
});
