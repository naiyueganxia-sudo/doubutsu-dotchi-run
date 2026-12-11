import { describe, expect, it } from 'vitest';
import { DataIndex } from '../src/course/dataIndex.ts';
import { TagExprError, evalTagExpr, formatTagExpr, parseTagExpr } from '../src/course/tagExpr.ts';
import { DEFAULT_DATASET } from '../src/data/index.ts';

const idx = new DataIndex(DEFAULT_DATASET);
const sel = (s: string) => idx.select(parseTagExpr(s)).map((c) => c.id);

describe('タグ条件の式', () => {
  it('優先順位 NOT > AND > OR とかっこ', () => {
    expect(formatTagExpr(parseTagExpr('a OR b AND NOT c'))).toBe('a OR b AND NOT c');
    expect(parseTagExpr('a OR b AND NOT c')).toEqual({
      op: 'or',
      args: [{ op: 'tag', tag: 'a' }, { op: 'and', args: [{ op: 'tag', tag: 'b' }, { op: 'not', arg: { op: 'tag', tag: 'c' } }] }],
    });
    expect(formatTagExpr(parseTagExpr('(a | b) & !c'))).toBe('(a OR b) AND NOT c');
    expect(parseTagExpr('*')).toEqual({ op: 'all' });
    expect(parseTagExpr('部首:魚 and は虫類・両生類')).toEqual({
      op: 'and',
      args: [{ op: 'tag', tag: '部首:魚' }, { op: 'tag', tag: 'は虫類・両生類' }],
    });
  });

  it('書き間違いはエラー', () => {
    for (const s of ['', 'a AND', '(a OR b', 'a b', 'OR a', ')']) expect(() => parseTagExpr(s), s).toThrow(TagExprError);
  });

  it('3値論理：不明を含む AND/OR/NOT', () => {
    const t = (v: Record<string, boolean | null>) => (k: string) => (k in v ? v[k] : null);
    expect(evalTagExpr(parseTagExpr('a AND b'), t({ a: true }))).toBe(null);
    expect(evalTagExpr(parseTagExpr('a AND b'), t({ a: false }))).toBe(false);
    expect(evalTagExpr(parseTagExpr('a OR b'), t({ a: true }))).toBe(true);
    expect(evalTagExpr(parseTagExpr('a OR b'), t({ a: false }))).toBe(null);
    expect(evalTagExpr(parseTagExpr('NOT a'), t({}))).toBe(null);
  });

  it('実データ：AND / OR / NOT', () => {
    expect(sel('魚類 AND 川')).toEqual(expect.arrayContaining(['unagi', 'koi', 'ayu']));
    expect(sel('魚類 AND 川')).not.toContain('maguro');
    const fv = sel('果物 OR 野菜');
    expect(fv).toContain('kaki');
    expect(fv).toContain('gobou');
    expect(fv).not.toContain('kaki_shell');
    // 分類（kind）は complete なので NOT が効く
    expect(sel('いきもの AND NOT 魚類')).toContain('iruka');
    expect(sel('いきもの AND NOT 魚類')).not.toContain('maguro');
  });

  it('タグ未登録を「属性なし」とみなさない（complete でない次元の NOT）', () => {
    const notFood = sel('魚類 AND NOT 食材');
    // 金魚は「食材でない」と明示しているので入る
    expect(notFood).toContain('kingyo');
    // 鯉・鮫は食材タグが付いていないが、明示もしていない → 不明なので入らない
    expect(notFood).not.toContain('koi');
    expect(notFood).not.toContain('same');
    // 食材タグがあるものは当然入らない
    expect(notFood).not.toContain('maguro');
  });

  it('未登録のタグは何にも合わない（NOT でも）', () => {
    expect(sel('存在しないタグ')).toEqual([]);
    expect(sel('NOT 存在しないタグ')).toEqual([]);
  });
});
