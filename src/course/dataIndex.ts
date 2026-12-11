import type { RepKind } from '../core/types.ts';
import type { Concept, Dataset, Rep, TagDimension } from '../data/types.ts';
import { evalTagExpr, formatTagExpr, type TagExpr } from './tagExpr.ts';

const REP_KINDS: readonly RepKind[] = ['kanji', 'hira', 'kata', 'emoji'];

/**
 * データの索引（生成器と検証が使う）。
 * - classOf：同義（synonyms）でつながった概念を同じ「意味のクラス」にまとめる
 * - textIndex：表示文字列 → その文字列を表現に持つ概念（全表現・全概念）
 */
export class DataIndex {
  readonly data: Dataset;
  readonly concepts: readonly Concept[];
  readonly byId: ReadonlyMap<string, Concept>;
  readonly classOf: ReadonlyMap<string, string>;
  readonly textIndex: ReadonlyMap<string, readonly string[]>;
  /** 曖昧フラグ付きの表現の文字列 */
  readonly ambiguousTexts: ReadonlySet<string>;
  private readonly dimOfTag: ReadonlyMap<string, TagDimension | undefined>;
  private readonly selectCache = new Map<string, readonly Concept[]>();

  constructor(data: Dataset) {
    this.data = data;
    this.concepts = data.concepts;
    this.byId = new Map(data.concepts.map((c) => [c.id, c]));

    // 同義クラス（union-find、代表は最小のID）
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      parent.set(x, r);
      return r;
    };
    for (const c of data.concepts) parent.set(c.id, c.id);
    for (const c of data.concepts) {
      for (const s of c.synonyms) {
        if (!parent.has(s)) continue;
        const a = find(c.id);
        const b = find(s);
        if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
      }
    }
    this.classOf = new Map(data.concepts.map((c) => [c.id, find(c.id)]));

    const text = new Map<string, string[]>();
    const amb = new Set<string>();
    for (const c of data.concepts) {
      for (const k of REP_KINDS) {
        const r = c.reps[k];
        if (!r) continue;
        const list = text.get(r.text) ?? [];
        if (!list.includes(c.id)) list.push(c.id);
        text.set(r.text, list);
        if (r.ambiguous) amb.add(r.text);
      }
    }
    this.textIndex = text;
    this.ambiguousTexts = amb;

    const dims = new Map(data.dims.map((d) => [d.id, d]));
    this.dimOfTag = new Map(data.tags.map((t) => [t.id, dims.get(t.dim)]));
  }

  rep(c: Concept, kind: RepKind): Rep | undefined {
    return c.reps[kind];
  }

  /** この文字列が指す意味のクラス */
  classesOfText(text: string): Set<string> {
    const out = new Set<string>();
    for (const id of this.textIndex.get(text) ?? []) out.add(this.classOf.get(id)!);
    return out;
  }

  sameMeaning(a: string, b: string): boolean {
    return this.classOf.get(a) === this.classOf.get(b);
  }

  isKnownTag(tag: string): boolean {
    return this.dimOfTag.has(tag);
  }

  /**
   * 概念がタグを持つか（3値）。
   * 持っている → true／notTags に明示 → false／次元が complete で持っていない → false／それ以外 → null（不明）
   */
  tagTruth(c: Concept, tag: string): boolean | null {
    if (c.tags.includes(tag)) return true;
    if (c.notTags.includes(tag)) return false;
    if (this.dimOfTag.get(tag)?.complete) return false;
    return null;
  }

  matches(e: TagExpr, c: Concept): boolean {
    return evalTagExpr(e, (t) => this.tagTruth(c, t)) === true;
  }

  /** 式に合う概念（データ順）。結果はキャッシュする */
  select(e: TagExpr): readonly Concept[] {
    const key = formatTagExpr(e);
    let hit = this.selectCache.get(key);
    if (!hit) {
      hit = this.concepts.filter((c) => this.matches(e, c));
      this.selectCache.set(key, hit);
    }
    return hit;
  }
}
