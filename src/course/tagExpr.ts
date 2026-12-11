/**
 * タグ条件の式（AND / OR / NOT とかっこ）。
 *
 * 書き方（開発者画面で入力できる）：
 *   魚類 AND 海
 *   (果物 OR 野菜) AND NOT 部首:木
 *   魚類 & !食材        記号でも書ける（& = AND、| = OR、! = NOT）
 *   *                    すべて
 * 優先順位は NOT > AND > OR。タグ名は空白・かっこ・& | ! 以外の文字の並び。
 *
 * 評価は3値（true / false / null=不明）。タグ未登録を「属性なし」とみなさないため、
 * 「NOT 食材」は「食材でない」と分かっている概念だけが true になる（tagTruth 参照）。
 */
export type TagExpr =
  | { op: 'all' }
  | { op: 'tag'; tag: string }
  | { op: 'not'; arg: TagExpr }
  | { op: 'and'; args: TagExpr[] }
  | { op: 'or'; args: TagExpr[] };

/** 設定に書くときは文字列でも式でもよい */
export type TagExprSrc = string | TagExpr;

export class TagExprError extends Error {}

type Tok = { k: '(' | ')' | 'and' | 'or' | 'not' | 'all' } | { k: 'word'; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
    } else if (ch === '(' || ch === ')') {
      out.push({ k: ch });
      i++;
    } else if (ch === '&') {
      out.push({ k: 'and' });
      i++;
    } else if (ch === '|') {
      out.push({ k: 'or' });
      i++;
    } else if (ch === '!') {
      out.push({ k: 'not' });
      i++;
    } else {
      let j = i;
      while (j < src.length && !/[\s()&|!]/.test(src[j])) j++;
      const w = src.slice(i, j);
      const up = w.toUpperCase();
      if (up === 'AND') out.push({ k: 'and' });
      else if (up === 'OR') out.push({ k: 'or' });
      else if (up === 'NOT') out.push({ k: 'not' });
      else if (w === '*') out.push({ k: 'all' });
      else out.push({ k: 'word', v: w });
      i = j;
    }
  }
  return out;
}

export function parseTagExpr(src: string): TagExpr {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const fail = (msg: string): never => {
    throw new TagExprError(`タグ条件「${src}」: ${msg}`);
  };
  const parseOr = (): TagExpr => {
    const args = [parseAnd()];
    while (peek()?.k === 'or') {
      p++;
      args.push(parseAnd());
    }
    return args.length === 1 ? args[0] : { op: 'or', args };
  };
  const parseAnd = (): TagExpr => {
    const args = [parseUnary()];
    while (peek()?.k === 'and') {
      p++;
      args.push(parseUnary());
    }
    return args.length === 1 ? args[0] : { op: 'and', args };
  };
  const parseUnary = (): TagExpr => {
    const t = peek();
    if (!t) return fail('式が途中で終わっています');
    if (t.k === 'not') {
      p++;
      return { op: 'not', arg: parseUnary() };
    }
    if (t.k === '(') {
      p++;
      const e = parseOr();
      if (peek()?.k !== ')') fail('かっこが閉じていません');
      p++;
      return e;
    }
    if (t.k === 'all') {
      p++;
      return { op: 'all' };
    }
    if (t.k === 'word') {
      p++;
      return { op: 'tag', tag: t.v };
    }
    return fail(`「${t.k}」の位置が正しくありません`);
  };
  if (toks.length === 0) fail('空です');
  const e = parseOr();
  if (p !== toks.length) fail('余分な語があります（AND / OR でつないでください）');
  return e;
}

export function toTagExpr(src: TagExprSrc): TagExpr {
  return typeof src === 'string' ? parseTagExpr(src) : src;
}

/** 式を文字列に戻す（キャッシュのキー・表示用） */
export function formatTagExpr(e: TagExpr): string {
  switch (e.op) {
    case 'all':
      return '*';
    case 'tag':
      return e.tag;
    case 'not':
      return `NOT ${e.arg.op === 'and' || e.arg.op === 'or' ? `(${formatTagExpr(e.arg)})` : formatTagExpr(e.arg)}`;
    case 'and':
      return e.args.map((a) => (a.op === 'or' ? `(${formatTagExpr(a)})` : formatTagExpr(a))).join(' AND ');
    case 'or':
      return e.args.map(formatTagExpr).join(' OR ');
  }
}

/** 式に出てくるタグ名 */
export function tagsInExpr(e: TagExpr, out: Set<string> = new Set()): Set<string> {
  if (e.op === 'tag') out.add(e.tag);
  else if (e.op === 'not') tagsInExpr(e.arg, out);
  else if (e.op === 'and' || e.op === 'or') for (const a of e.args) tagsInExpr(a, out);
  return out;
}

/** 1つのタグについての真偽（null = 不明） */
export type TagTruth = (tag: string) => boolean | null;

/** 3値で評価する。true のものだけを「条件に合う」とする */
export function evalTagExpr(e: TagExpr, truth: TagTruth): boolean | null {
  switch (e.op) {
    case 'all':
      return true;
    case 'tag':
      return truth(e.tag);
    case 'not': {
      const v = evalTagExpr(e.arg, truth);
      return v === null ? null : !v;
    }
    case 'and': {
      let unknown = false;
      for (const a of e.args) {
        const v = evalTagExpr(a, truth);
        if (v === false) return false;
        if (v === null) unknown = true;
      }
      return unknown ? null : true;
    }
    case 'or': {
      let unknown = false;
      for (const a of e.args) {
        const v = evalTagExpr(a, truth);
        if (v === true) return true;
        if (v === null) unknown = true;
      }
      return unknown ? null : false;
    }
  }
}
