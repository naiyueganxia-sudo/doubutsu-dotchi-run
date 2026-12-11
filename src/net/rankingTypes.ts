import type { GhostProfile, GhostRecord } from '../core/ghost.ts';
import { ANIMAL_IDS, type AnimalId } from '../render/animals.ts';
import { RANKING_LIMITS } from './rankingConfig.ts';

/**
 * ランキングの通信の形（はにわ docs/02_design.md 16.8 と同じ考え方）。ブラウザとサーバーで共用する。DOM に依存しない。
 */

/** 版の組（ルール・データ・コース設定）。整理券・送信・応答に入れて、古いページからの登録を断る */
export interface Versions {
  ruleVersion: number;
  dataVersion: number;
  courseConfigVersion: number;
}

export interface RankEntry {
  id: number;
  rank: number;
  /** 登録した人が選んだ動物（名前の代わり。同じ動物が何人いてもよい） */
  animal: AnimalId;
  score: number;
  /** 通過ゲート数・到達レベル（表に出す補足） */
  gates: number;
  level: number;
  /** 登録時刻（ミリ秒） */
  at: number;
}

/** GET /api/run */
export interface RunResponse extends Versions {
  token: string;
  /** そのプレイのシード（32ビット符号なし整数） */
  seed: number;
}

/** GET /api/ranking */
export interface RankingResponse extends Versions {
  entries: RankEntry[];
}

/** POST /api/scores */
export interface SubmitRequest extends Versions {
  token: string;
  /** 動物（12種類の ID のどれか。それ以外は 'animal' で断る） */
  animal: AnimalId;
  /** 操作記録（src/core/replay.ts の encodeLog 形式） */
  log: string;
  /** ブラウザが計算した点数。サーバーの再計算と一致しなければ断る */
  score: number;
  /**
   * ゴーストとしてほかの人の対戦に出してよいか（Q-48。登録欄で本人が選ぶ）。
   * true のときだけ GET /api/ghosts に出る。なし・true 以外は「出さない」として扱う
   */
  ghostOk: boolean;
}

export interface SubmitResponse {
  id: number;
  /** 順位（同点は同じ順位） */
  rank: number;
  /** 上位の表（最大 rankingSize 件） */
  entries: RankEntry[];
}

export type SubmitError =
  | 'origin'
  | 'rate'
  | 'animal'
  | 'version'
  | 'token'
  | 'duplicate'
  | 'invalid'
  | 'toolarge'
  | 'server';

/** 12種類の動物の ID か（サーバーはこれ以外を断る。一覧は画面担当の src/render/animals.ts） */
export function isAnimalId(v: unknown): v is AnimalId {
  return typeof v === 'string' && (ANIMAL_IDS as readonly string[]).includes(v);
}

/**
 * ゴースト（ランキングに載っている人の記録を、オンライン対戦の CPU として再生する試作）。GET /api/ghosts?n=&seed=
 * 形はコア担当の src/core/ghost.ts の GhostRecord：{ id, rank, animal, score, gates, seed, log, ver:{rule,data,course} }。
 * ここでは animal を12種類の ID に絞っただけ（GhostRecord としてそのまま渡せる）。
 * id は表の記録の id、rank は今の表での順位（同点は同じ順位）、seed は整理券のシード、log は encodeLog 形式（'' は操作なし）、
 * ver は記録したときの版（サーバーは今の版の記録だけを返す）。名前はもともとないので、個人を特定する情報は含まない
 */
export type GhostEntry = GhostRecord & {
  animal: AnimalId;
  /**
   * 登録のときにサーバーで作って保存した傾向（コアの GhostProfile。Q-44 の 22・R-49）。
   * 今の GHOST_VERSION の傾向がない（作り直しが間に合わない・再生が合わない）ときは null、傾向を返さない古いサーバーではなし。
   * そのときは受け取った側が今までどおり prepareGhost で作る。今のサーバーはいつもつける
   */
  profile?: GhostProfile | null;
};

/** GET /api/ghosts */
export interface GhostsResponse extends Versions {
  ghosts: GhostEntry[];
}

/** 点数の高い順（同点は先に登録した順）に並んだ行に順位をつける。同点は同じ順位 */
export function withRanks<T extends { score: number }>(rows: readonly T[]): (T & { rank: number })[] {
  let rank = 0;
  return rows.map((r, i) => {
    if (i === 0 || r.score !== rows[i - 1]!.score) rank = i + 1;
    return { ...r, rank };
  });
}

/**
 * この点数で上位の表に入れるか。入れるなら予想順位、入れないなら null。
 * 同点は先に登録した方が上なので、表が埋まっていて最下位と同点なら入れない（はにわ R2）
 */
export function qualifyRank(entries: readonly { score: number }[], score: number, size: number = RANKING_LIMITS.rankingSize): number | null {
  if (score <= 0) return null;
  if (entries.length >= size && score <= entries[size - 1]!.score) return null;
  return entries.filter((e) => e.score > score).length + 1;
}
