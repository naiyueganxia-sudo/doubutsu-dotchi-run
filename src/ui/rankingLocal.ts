import type { GameSummary } from '../core/game.ts';
import { countsForBest, type RunRecord, type RunSpec } from '../app/run.ts';
import { RANKING_LIMITS } from '../net/rankingConfig.ts';
import { isAnimalId } from '../net/rankingTypes.ts';
import type { AnimalId } from '../render/animals.ts';

/**
 * 端末内のランキング（この端末の上位の記録）。localStorage に保存する（送信しない）。名前は使わない（動物を表示する）。
 *
 * 自己ベストは今までどおり src/app の records.best（キー spec.bestKey）が正。ここは同じキーで「上位10件（仮値）の一覧」を
 * 持つだけで、自己ベストの値は二重に持たない（画面には records.best の値を出す）。
 * 数える条件も自己ベストと同じ（countsForBest：同じシードの再挑戦・途中でやめたプレイは数えない）。
 * 開発者設定のプレイは一覧に入れない（キーが設定ごとに増えるため。開発者設定の自己ベストは records.devBest のまま）。
 */

export interface LocalEntry {
  score: number;
  gates: number;
  level: number;
  /** 終わった時刻（端末の時計、ms） */
  at: number;
  /** そのプレイの動物。みんなのランキングに登録したら、登録で選んだ動物に置き換える（古い保存データにはない） */
  animal?: AnimalId;
  /** みんなのランキングに登録した */
  submitted?: boolean;
}

interface Saved {
  v: 1;
  tops: Record<string, LocalEntry[]>;
}

const STORAGE_KEY = 'kanji-run/ranking/v1';
/** 一覧を持つキーの数の上限（版が上がるたびにキーが増えるので、古いものから捨てる） */
const MAX_KEYS = 20;

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function isEntry(v: unknown): v is LocalEntry {
  const e = v as LocalEntry;
  return (
    !!e && typeof e === 'object' &&
    [e.score, e.gates, e.level, e.at].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0) &&
    (e.animal === undefined || isAnimalId(e.animal))
  );
}

/** 保存する形に整える（以前の版の name・lastName などは捨てる） */
function clean(e: LocalEntry): LocalEntry {
  const out: LocalEntry = { score: e.score, gates: e.gates, level: e.level, at: e.at };
  if (e.animal) out.animal = e.animal;
  if (e.submitted === true) out.submitted = true;
  return out;
}

export class LocalRanking {
  private kv: KV | null;
  private data: Saved;
  readonly size: number;

  constructor(kv: KV | null = (globalThis.localStorage as KV | undefined) ?? null, size: number = RANKING_LIMITS.localTopSize) {
    this.kv = kv;
    this.size = size;
    this.data = this.load();
  }

  private load(): Saved {
    const out: Saved = { v: 1, tops: {} };
    try {
      const raw = this.kv?.getItem(STORAGE_KEY);
      const o = raw ? (JSON.parse(raw) as Partial<Saved>) : null;
      if (o && typeof o === 'object') {
        if (o.tops && typeof o.tops === 'object') {
          for (const [k, list] of Object.entries(o.tops)) if (Array.isArray(list)) out.tops[k] = list.filter(isEntry).slice(0, this.size).map(clean);
        }
      }
    } catch {
      /* 壊れていたら空から */
    }
    return out;
  }

  private save(): void {
    try {
      this.kv?.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      /* 保存できない環境では何もしない */
    }
  }

  /** そのキーの上位の記録（点数の高い順、同点は先の記録が上） */
  top(key: string): readonly LocalEntry[] {
    return this.data.tops[key] ?? [];
  }

  /**
   * 終わったプレイを一覧に入れる。入ったら順位（1始まり）、数えないプレイ・圏外なら null。
   * 画面の finish() で、自己ベストの更新と同じところで呼ぶ
   */
  addPlay(spec: Pick<RunSpec, 'category' | 'sameSeed' | 'bestKey'> & Partial<Pick<RunSpec, 'animal'>>, endReason: RunRecord['endReason'], sum: Pick<GameSummary, 'score' | 'gates' | 'level'>, at: number): number | null {
    if (spec.category !== 'normal' || !countsForBest(spec as RunSpec, endReason) || sum.score <= 0) return null;
    const list = [...this.top(spec.bestKey)];
    const entry: LocalEntry = { score: sum.score, gates: sum.gates, level: sum.level, at };
    if (spec.animal) entry.animal = spec.animal;
    let i = list.findIndex((e) => e.score < entry.score);
    if (i < 0) i = list.length;
    if (i >= this.size) return null;
    list.splice(i, 0, entry);
    // 新しく入れたキーを最後にして、古いキーから捨てる
    delete this.data.tops[spec.bestKey];
    this.data.tops[spec.bestKey] = list.slice(0, this.size);
    const keys = Object.keys(this.data.tops);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_KEYS))) delete this.data.tops[k];
    this.save();
    return i + 1;
  }

  /** みんなのランキングに登録できたら、端末の一覧のその記録に「登録済み」と、登録で選んだ動物を付ける */
  markSubmitted(key: string, at: number, animal: AnimalId): void {
    const e = this.data.tops[key]?.find((x) => x.at === at);
    if (!e) return;
    e.animal = animal;
    e.submitted = true;
    this.save();
  }

  /** 端末の一覧を消す（自己ベストの全消去と一緒に呼ぶ） */
  clear(): void {
    this.data = { v: 1, tops: {} };
    try {
      this.kv?.removeItem(STORAGE_KEY);
    } catch {
      /* 何もしない */
    }
  }
}
