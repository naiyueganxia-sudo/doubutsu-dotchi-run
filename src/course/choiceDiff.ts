import type { RepKind } from '../core/types.ts';
import type { Concept } from '../data/types.ts';
import type { AutoChoiceDiff } from './config.ts';

/**
 * 不正解候補の難易度（選択肢難易度）。
 * 手動登録があればその値。なければ自動の手がかり（字形の共通文字・部首・よみ・関連）の最大。
 * 手がかりは「画面に出る表現」で効くものだけを使う（漢字が出ないなら字形は効かない）。
 */
export function choiceDiff(
  correct: Concept,
  distractor: Concept,
  qRep: RepKind,
  aRep: RepKind,
  auto: AutoChoiceDiff,
  useManual: boolean,
): { diff: number; manual: boolean } {
  if (useManual) {
    const m = correct.confusers.find((x) => x.id === distractor.id);
    if (m) return { diff: m.diff, manual: true };
  }
  return { diff: autoChoiceDiff(correct, distractor, qRep, aRep, auto), manual: false };
}

export function autoChoiceDiff(a: Concept, b: Concept, qRep: RepKind, aRep: RepKind, auto: AutoChoiceDiff): number {
  let d = auto.base;
  const kanjiShown = qRep === 'kanji' || aRep === 'kanji';
  const kanaShown = qRep === 'hira' || qRep === 'kata' || aRep === 'hira' || aRep === 'kata';
  if (kanjiShown) {
    const ka = a.reps.kanji?.text;
    const kb = b.reps.kanji?.text;
    if (ka && kb && sharesChar(ka, kb)) d = Math.max(d, auto.sharedChar);
    if (a.tags.some((t) => t.startsWith('部首:') && b.tags.includes(t))) d = Math.max(d, auto.sameRadical);
  }
  if (kanaShown) {
    const ha = a.reps.hira?.text;
    const hb = b.reps.hira?.text;
    if (ha && hb && similarReading(ha, hb)) d = Math.max(d, auto.similarReading);
  }
  if (a.related.includes(b.id) || b.related.includes(a.id)) d = Math.max(d, auto.related);
  return d;
}

export function sharesChar(a: string, b: string): boolean {
  const s = new Set(a);
  for (const ch of b) if (s.has(ch)) return true;
  return false;
}

/** 同じ長さで1文字違い、または先頭2文字が同じ（同一は似ているに含めない） */
export function similarReading(a: string, b: string): boolean {
  if (a === b) return false;
  const x = [...a];
  const y = [...b];
  if (x.length >= 2 && y.length >= 2 && x[0] === y[0] && x[1] === y[1]) return true;
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) diff++;
  return diff === 1;
}
