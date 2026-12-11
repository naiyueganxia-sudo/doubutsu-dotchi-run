import { describe, expect, it } from 'vitest';
import {
  DATA_VERSION,
  DEFAULT_DATASET,
  HIRAGANA_RE,
  KATAKANA_RE,
  KNOWN_HOMOPHONES,
  RAW_GROUPS,
  TAGS,
  TAG_DIMENSIONS,
  buildDataset,
} from '../src/data/index.ts';

const data = DEFAULT_DATASET;
const ids = data.concepts.map((c) => c.id);
const byId = new Map(data.concepts.map((c) => [c.id, c]));

describe('データの整合性', () => {
  it('データ版がある', () => {
    expect(Number.isInteger(DATA_VERSION) && DATA_VERSION >= 1).toBe(true);
    expect(data.version).toBe(DATA_VERSION);
  });

  it('概念は200〜300件', () => {
    expect(data.concepts.length).toBeGreaterThanOrEqual(200);
    expect(data.concepts.length).toBeLessThanOrEqual(300);
  });

  it('IDに重複がなく、形式が正しい', () => {
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it('同義・関連・手動候補の参照先が存在し、自分自身を指さない', () => {
    for (const c of data.concepts) {
      for (const r of [...c.synonyms, ...c.related, ...c.confusers.map((x) => x.id)]) {
        expect(byId.has(r), `${c.id} → ${r}`).toBe(true);
        expect(r).not.toBe(c.id);
      }
    }
  });

  it('同義は双方向に登録されている', () => {
    for (const c of data.concepts) for (const s of c.synonyms) expect(byId.get(s)!.synonyms, `${c.id}↔${s}`).toContain(c.id);
  });

  it('手動候補は双方向になっている（buildDataset が補完）', () => {
    for (const c of data.concepts) for (const cf of c.confusers) expect(byId.get(cf.id)!.confusers.map((x) => x.id)).toContain(c.id);
  });

  it('手動候補を同義の概念にしない', () => {
    for (const c of data.concepts) for (const cf of c.confusers) expect(c.synonyms).not.toContain(cf.id);
  });

  it('すべての概念に漢字・ひらがな・カタカナがあり、文字種が正しい', () => {
    for (const c of data.concepts) {
      expect(c.reps.kanji?.text, c.id).toBeTruthy();
      expect(c.reps.hira?.text, c.id).toMatch(HIRAGANA_RE);
      expect(c.reps.kata?.text, c.id).toMatch(KATAKANA_RE);
      // 漢字表記はかなを含まない（送りがななしの名詞だけにしている）
      expect(c.reps.kanji!.text, c.id).not.toMatch(/[ぁ-ゖァ-ヶ]/);
    }
  });

  it('難易度は1〜3', () => {
    for (const c of data.concepts) for (const r of Object.values(c.reps)) expect([1, 2, 3]).toContain(r!.diff);
    for (const c of data.concepts) for (const cf of c.confusers) expect([1, 2, 3]).toContain(cf.diff);
  });

  it('漢字表記の重複なし', () => {
    const k = data.concepts.map((c) => c.reps.kanji!.text);
    expect(new Set(k).size).toBe(k.length);
  });

  it('絵文字の重複なし、絵文字らしい文字だけ', () => {
    const e = data.concepts.flatMap((c) => (c.reps.emoji ? [c.reps.emoji.text] : []));
    expect(new Set(e).size).toBe(e.length);
    for (const t of e) expect(t).toMatch(/^\p{Extended_Pictographic}️?$/u);
  });

  it('曖昧な絵文字（🦅🦆🍄）は曖昧フラグ付き', () => {
    for (const t of ['🦅', '🦆', '🍄']) {
      const c = data.concepts.find((x) => x.reps.emoji?.text === t);
      expect(c?.reps.emoji?.ambiguous, t).toBe(true);
    }
  });

  it('よみの重複は、同義か既知の同音（柿／牡蠣）だけ', () => {
    const known = new Set(KNOWN_HOMOPHONES.map(([a, b]) => [a, b].sort().join('|')));
    const seen = new Map<string, string[]>();
    for (const c of data.concepts) seen.set(c.reps.hira!.text, [...(seen.get(c.reps.hira!.text) ?? []), c.id]);
    for (const [, list] of seen) {
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = byId.get(list[i])!;
          const ok = a.synonyms.includes(list[j]) || known.has([list[i], list[j]].sort().join('|'));
          expect(ok, `${list[i]} / ${list[j]}`).toBe(true);
        }
    }
    expect(byId.get('kaki')!.reps.hira!.text).toBe('かき');
    expect(byId.get('kaki_shell')!.reps.hira!.text).toBe('かき');
  });

  it('タグは登録済みのものだけ。大分類・分類はちょうど1つずつ', () => {
    const tagDim = new Map(TAGS.map((t) => [t.id, t.dim]));
    for (const t of TAGS) expect(TAG_DIMENSIONS.map((d) => d.id)).toContain(t.dim);
    for (const c of data.concepts) {
      for (const t of [...c.tags, ...c.notTags]) expect(tagDim.has(t), `${c.id}: ${t}`).toBe(true);
      expect(c.tags.filter((t) => tagDim.get(t) === 'domain').length, c.id).toBe(1);
      expect(c.tags.filter((t) => tagDim.get(t) === 'kind').length, c.id).toBe(1);
      for (const t of c.notTags) expect(c.tags, `${c.id} は ${t} を持つのに notTags にもある`).not.toContain(t);
    }
  });

  it('ジャンルごとに件数がある', () => {
    const count = new Map<string, number>();
    for (const g of RAW_GROUPS) count.set(g.kind, (count.get(g.kind) ?? 0) + g.items.length);
    for (const [k, n] of count) expect(n, k).toBeGreaterThanOrEqual(6);
  });

  it('buildDataset はカタカナを自動生成する', () => {
    const d = buildDataset([{ domain: 'いきもの', kind: '魚類', items: [['x', '鰹', 'かつお', 2], ['y', '鮟鱇', 'あんこう', 3]] }]);
    expect(d.concepts[0].reps.kata?.text).toBe('カツオ');
    expect(d.concepts[1].reps.kata?.text).toBe('アンコウ');
    expect(d.concepts[1].attrs).toEqual({ kanjiLen: 2, kanaLen: 4 });
  });
});
