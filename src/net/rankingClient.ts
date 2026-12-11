import { RULE_VERSION } from '../core/config.ts';
import { GHOST_VERSION, isGhostRecord, type GhostProfile } from '../core/ghost.ts';
import { COURSE_CONFIG_VERSION } from '../course/index.ts';
import { DATA_VERSION } from '../data/index.ts';
import { RANKING_LIMITS } from './rankingConfig.ts';
import {
  isAnimalId,
  type GhostEntry,
  type GhostsResponse,
  type RankEntry,
  type RankingResponse,
  type RunResponse,
  type SubmitError,
  type SubmitRequest,
  type SubmitResponse,
  type Versions,
} from './rankingTypes.ts';

/**
 * ランキングのサーバーとの通信（はにわ src/net/ranking.ts と同じ考え方）。
 * - 1回の通信は5秒（仮値）で打ち切る。失敗してもゲームの進行には影響させない
 * - **プレイ中は通信しない**。次のプレイ用の整理券はタイトル・結果画面・一時停止画面で先に取っておく（prefetchRun）
 * - 通信先はビルド時の設定 VITE_RANKING_API。空ならランキング（みんな）の機能を出さない（enabled = false）
 */

export const LOCAL_VERSIONS: Versions = { ruleVersion: RULE_VERSION, dataVersion: DATA_VERSION, courseConfigVersion: COURSE_CONFIG_VERSION };

export type SubmitResult = { ok: true; res: SubmitResponse } | { ok: false; error: SubmitError | 'network' };

/** 整理券（そのプレイのシード） */
export interface Run {
  token: string;
  seed: number;
  /** 受け取った時刻（端末の時計、ms） */
  gotAt: number;
}

export interface RankingClientOptions {
  /** 通信先（例 http://127.0.0.1:8789）。省略時は VITE_RANKING_API */
  base?: string;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

/** ビルド時の通信先（未設定なら空文字） */
export function envRankingBase(): string {
  const env = (import.meta as unknown as { env?: Record<string, unknown> }).env;
  const v = env?.VITE_RANKING_API;
  return typeof v === 'string' ? v : '';
}

const sameVersions = (v: Partial<Versions> | null | undefined) =>
  !!v && v.ruleVersion === RULE_VERSION && v.dataVersion === DATA_VERSION && v.courseConfigVersion === COURSE_CONFIG_VERSION;

/**
 * 受け取ったゴーストを渡すか：コアの GhostRecord の形（isGhostRecord）で、動物が12種類のどれか。
 * 版の違い・読めない操作記録は**ここでは除かない**（コアの prepareGhost が見て、ふつうの CPU などに切り替える）
 */
export function isUsableGhost(v: unknown): v is GhostEntry {
  return isGhostRecord(v) && isAnimalId(v.animal);
}

/**
 * サーバーが保存した傾向（Q-44 の 22）を使えるか：今の GHOST_VERSION のもので、おおまかな形が合うもの。
 * 使えなければ null（受け取った側が今までどおり prepareGhost で作る）。中身はサーバーがコアの extractProfile で作ったもの
 */
export function usableProfile(v: unknown): GhostProfile | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const acc = o.acc as Record<string, unknown> | undefined;
  const ok =
    o.version === GHOST_VERSION &&
    typeof o.gates === 'number' &&
    Array.isArray(o.latency) &&
    Array.isArray(o.stay) &&
    Array.isArray(o.waver) &&
    !!acc &&
    typeof acc === 'object' &&
    Array.isArray(acc.all);
  return ok ? (v as GhostProfile) : null;
}

export class RankingClient {
  readonly enabled: boolean;
  private readonly base: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private run: Run | null = null;
  private runLoading: Promise<void> | null = null;
  private cached: RankEntry[] | null = null;
  /** サーバーの版が手元と違った（ページが古い）。登録はできない */
  outdated = false;

  constructor(opts: RankingClientOptions = {}) {
    this.base = (opts.base ?? envRankingBase()).replace(/\/+$/, '');
    this.enabled = this.base !== '';
    this.fetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
    this.now = opts.now ?? (() => Date.now());
    this.timeoutMs = opts.timeoutMs ?? RANKING_LIMITS.clientTimeoutMs;
  }

  private async call<T>(path: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; status: number; data: unknown }> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(this.base + path, { ...init, signal: ac.signal, cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as unknown;
      return res.ok ? { ok: true, data: data as T } : { ok: false, status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  /** 手元に使える整理券があるか */
  hasRun(): boolean {
    return !!this.run && this.now() - this.run.gotAt < RANKING_LIMITS.clientRunMaxAgeMs;
  }

  /**
   * 次のプレイ用の整理券を先に取っておく（タイトル・結果画面・一時停止画面を出したとき）。
   * すでに持っていれば何もしない。終わるのを待ちたいときは戻り値の Promise を待つ
   */
  prefetchRun(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    if (this.hasRun()) return Promise.resolve();
    if (this.runLoading) return this.runLoading;
    this.runLoading = this.call<RunResponse>('/api/run')
      .then((r) => {
        if (!r.ok) return;
        if (!sameVersions(r.data)) {
          this.outdated = true;
          return;
        }
        if (typeof r.data.token === 'string' && Number.isInteger(r.data.seed)) {
          this.run = { token: r.data.token, seed: r.data.seed >>> 0, gotAt: this.now() };
        }
      })
      .catch(() => undefined)
      .finally(() => (this.runLoading = null));
    return this.runLoading;
  }

  /** プレイを始めるときに整理券を受け取る（1回きり）。手元になければ null（そのプレイは登録できない） */
  takeRun(): Run | null {
    const r = this.run;
    this.run = null;
    if (!r || this.now() - r.gotAt >= RANKING_LIMITS.clientRunMaxAgeMs) return null;
    return r;
  }

  cachedRanking(): RankEntry[] | null {
    return this.cached;
  }

  /**
   * ゴースト（試作）：ランキングに載っている人の記録を n 件（既定3・最大10、仮値）。seed を渡すと、そのシードの記録を優先する。
   * 形の合わない記録・12種類にない動物は除く（版の違い・読めない操作記録はコアの prepareGhost が扱う）。
   * profile（サーバーが登録時に作った傾向）は、版が違う・形が合わなければ null にする（応答に profile がなければ、つけない）。
   * 通信できない・機能なしなら null。**プレイ中には呼ばない**（対戦の準備の画面で取る）
   */
  async fetchGhosts(opts: { n?: number; seed?: number | null } = {}): Promise<GhostEntry[] | null> {
    if (!this.enabled) return null;
    const q = new URLSearchParams();
    if (opts.n !== undefined) q.set('n', String(Math.max(1, Math.min(RANKING_LIMITS.ghostMax, Math.floor(opts.n)))));
    if (opts.seed !== undefined && opts.seed !== null) q.set('seed', String(opts.seed >>> 0));
    try {
      const qs = q.toString();
      const r = await this.call<GhostsResponse>(`/api/ghosts${qs ? `?${qs}` : ''}`);
      if (!r.ok || !r.data || !Array.isArray(r.data.ghosts)) return null;
      if (!sameVersions(r.data)) {
        this.outdated = true;
        return [];
      }
      return r.data.ghosts.filter(isUsableGhost).map((g) => ('profile' in g ? { ...g, profile: usableProfile(g.profile) } : g));
    } catch {
      return null;
    }
  }

  /** 上位の表（最大30件）。通信できなければ null */
  async fetchRanking(): Promise<RankEntry[] | null> {
    if (!this.enabled) return null;
    try {
      const r = await this.call<RankingResponse>('/api/ranking');
      if (!r.ok || !Array.isArray(r.data.entries)) return null;
      if (!sameVersions(r.data)) this.outdated = true;
      this.cached = r.data.entries;
      return r.data.entries;
    } catch {
      return null;
    }
  }

  async submit(req: Omit<SubmitRequest, keyof Versions>): Promise<SubmitResult> {
    if (!this.enabled) return { ok: false, error: 'network' };
    try {
      const body: SubmitRequest = { ...req, ...LOCAL_VERSIONS };
      // text/plain にして事前確認（preflight）の往復を省く
      const r = await this.call<SubmitResponse>('/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(body),
      });
      if (r.ok) {
        this.cached = r.data.entries;
        return { ok: true, res: r.data };
      }
      const err = (r.data as { error?: SubmitError } | null)?.error;
      return { ok: false, error: err ?? 'server' };
    } catch {
      return { ok: false, error: 'network' };
    }
  }
}
