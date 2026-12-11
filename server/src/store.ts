import type { AnimalId } from '../../src/render/animals.ts';

/**
 * ランキングの保存先。本番は D1（index.ts）、テストはメモリ上の模造品（MemoryStore）。
 * ランキングは1つ（R-10）。版で分ける（ver を渡さなければ版をまたぐ。rankingConfig の SPLIT_BY_VERSION）。
 */

export interface ScoreRow {
  id: number;
  animal: AnimalId;
  score: number;
  gates: number;
  level: number;
  /** 登録時刻（ミリ秒） */
  createdAt: number;
}

export interface NewScore {
  runId: string;
  /** 版（'r2-d3-c3' の形） */
  ver: string;
  /** 動物の ID（名前の代わり） */
  animal: AnimalId;
  score: number;
  gates: number;
  level: number;
  correct: number;
  maxCombo: number;
  /** ゲーム内のプレイ時間（ミス後の停止を含む） */
  playMs: number;
  seed: number;
  createdAt: number;
  /** 操作記録（検証した送信の log をそのまま。ゴースト用） */
  log: string;
  /** ゴーストとして出してよい（本人が選んだもの） */
  ghostOk: boolean;
  ruleVersion: number;
  dataVersion: number;
  courseConfigVersion: number;
  /** ゴーストの傾向（コアの GhostProfile の JSON。ghostOk のときだけ作る。なければ null） */
  profile: string | null;
  /** 傾向を作ったときの GHOST_VERSION（傾向がなければ null） */
  profileVersion: number | null;
}

/** ゴーストの候補（上位の行に、シード・操作記録・版をつけたもの。古い行は log・版が null） */
export interface GhostRow extends ScoreRow {
  seed: number;
  log: string | null;
  ruleVersion: number | null;
  dataVersion: number | null;
  courseConfigVersion: number | null;
  /** ゴーストとして出してよい（D1 では 0/1。列ができる前の行は 0） */
  ghostOk: boolean | number;
  /** 保存した傾向（JSON）と、作ったときの GHOST_VERSION。列ができる前の行は null */
  profile: string | null;
  profileVersion: number | null;
}

export interface Scope {
  /** null なら版をまたぐ */
  ver: string | null;
}

export interface Store {
  /** 点数の高い順（同点は先に登録した順）に n 件 */
  top(scope: Scope, n: number): Promise<ScoreRow[]>;
  /** 点数が score より高い記録の件数 */
  countAbove(scope: Scope, score: number): Promise<number>;
  /** top と同じ並びの n 件に、シード・操作記録・版をつけて返す（ゴーストの候補） */
  topForGhosts(scope: Scope, n: number): Promise<GhostRow[]>;
  hasRun(runId: string): Promise<boolean>;
  /** 登録して id を返す。run_id が重複していたら null */
  insert(s: NewScore): Promise<number | null>;
  /** 傾向を書き直す（版が違う・なかった傾向を作り直したとき。作れなかったときは profile を null にして版だけ今のものにする） */
  saveProfile(id: number, profile: string | null, profileVersion: number): Promise<void>;
  /**
   * 保存期間（Q-48）：版ごとに表と同じ順で上から keepTop 件より下で、created_at が before より前の行を、古い順に max 件まで消す。消した件数を返す
   */
  purgeOld(before: number, keepTop: number, max: number): Promise<number>;
  /** ip_hash の since 以降の登録回数を数え、今回の分を記録する（purgeBefore より古い記録は消す） */
  hitRate(ipHash: string, now: number, since: number, purgeBefore: number): Promise<number>;
}

/** テスト用：メモリ上の保存先 */
export class MemoryStore implements Store {
  rows: (Omit<NewScore, 'log' | 'ruleVersion' | 'dataVersion' | 'courseConfigVersion' | 'ghostOk' | 'profile' | 'profileVersion'> & {
    ghostOk: boolean;
    id: number;
    log: string | null;
    ruleVersion: number | null;
    dataVersion: number | null;
    courseConfigVersion: number | null;
    profile: string | null;
    profileVersion: number | null;
  })[] = [];
  rate: { ipHash: string; at: number }[] = [];
  private nextId = 1;

  private inScope(r: { ver: string }, s: Scope): boolean {
    return s.ver === null || r.ver === s.ver;
  }
  private sorted(scope: Scope, n: number) {
    return this.rows
      .filter((r) => this.inScope(r, scope))
      .sort((a, b) => b.score - a.score || a.createdAt - b.createdAt || a.id - b.id)
      .slice(0, n);
  }
  async top(scope: Scope, n: number): Promise<ScoreRow[]> {
    return this.sorted(scope, n).map((r) => ({ id: r.id, animal: r.animal, score: r.score, gates: r.gates, level: r.level, createdAt: r.createdAt }));
  }
  async topForGhosts(scope: Scope, n: number): Promise<GhostRow[]> {
    return this.sorted(scope, n).map((r) => ({
      id: r.id,
      animal: r.animal,
      score: r.score,
      gates: r.gates,
      level: r.level,
      createdAt: r.createdAt,
      seed: r.seed,
      log: r.log,
      ruleVersion: r.ruleVersion,
      dataVersion: r.dataVersion,
      courseConfigVersion: r.courseConfigVersion,
      ghostOk: r.ghostOk,
      profile: r.profile,
      profileVersion: r.profileVersion,
    }));
  }
  /** テスト用：ゴーストの列を足す前の古い行（log・版なし）を入れる */
  insertLegacy(s: Omit<NewScore, 'log' | 'ruleVersion' | 'dataVersion' | 'courseConfigVersion' | 'ghostOk' | 'profile' | 'profileVersion'>): number {
    const id = this.nextId++;
    this.rows.push({ ...s, id, log: null, ruleVersion: null, dataVersion: null, courseConfigVersion: null, ghostOk: false, profile: null, profileVersion: null });
    return id;
  }
  async countAbove(scope: Scope, score: number): Promise<number> {
    return this.rows.filter((r) => this.inScope(r, scope) && r.score > score).length;
  }
  async hasRun(runId: string): Promise<boolean> {
    return this.rows.some((r) => r.runId === runId);
  }
  async insert(s: NewScore): Promise<number | null> {
    if (await this.hasRun(s.runId)) return null;
    const id = this.nextId++;
    this.rows.push({ ...s, id });
    return id;
  }
  async purgeOld(before: number, keepTop: number, max: number): Promise<number> {
    const keep = new Set<number>();
    for (const ver of new Set(this.rows.map((r) => r.ver))) for (const r of this.sorted({ ver }, keepTop)) keep.add(r.id);
    const gone = new Set(
      this.rows
        .filter((r) => !keep.has(r.id) && r.createdAt < before)
        .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)
        .slice(0, max)
        .map((r) => r.id),
    );
    this.rows = this.rows.filter((r) => !gone.has(r.id));
    return gone.size;
  }
  saveCalls = 0;
  async saveProfile(id: number, profile: string | null, profileVersion: number): Promise<void> {
    this.saveCalls += 1;
    const r = this.rows.find((x) => x.id === id);
    if (r) {
      r.profile = profile;
      r.profileVersion = profileVersion;
    }
  }
  async hitRate(ipHash: string, now: number, since: number, purgeBefore: number): Promise<number> {
    this.rate = this.rate.filter((r) => r.at >= purgeBefore);
    const n = this.rate.filter((r) => r.ipHash === ipHash && r.at >= since).length;
    this.rate.push({ ipHash, at: now });
    return n;
  }
}
