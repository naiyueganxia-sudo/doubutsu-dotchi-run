import { RULE_VERSION } from '../../src/core/config.ts';
import { GHOST_VERSION, type GhostProfile } from '../../src/core/ghost.ts';
import { MAX_LOG_LENGTH } from '../../src/core/replay.ts';
import { COURSE_CONFIG_VERSION } from '../../src/course/index.ts';
import { DATA_VERSION } from '../../src/data/index.ts';
import { RANKING_VERSION } from '../../src/net/rankingTarget.ts';
import { RANKING_LIMITS, SPLIT_BY_VERSION } from '../../src/net/rankingConfig.ts';
import {
  isAnimalId,
  withRanks,
  type GhostEntry,
  type GhostsResponse,
  type RankEntry,
  type RankingResponse,
  type RunResponse,
  type SubmitError,
  type SubmitRequest,
  type SubmitResponse,
  type Versions,
} from '../../src/net/rankingTypes.ts';
import type { GhostRow, Scope, ScoreRow, Store } from './store.ts';
import { hashIp, randomId, randomSeed32, signTicket, verifyTicket } from './token.ts';
import { profileOf, rebuildProfile, verifyRun } from './verify.ts';

/**
 * ランキングの API（はにわ server/src/handler.ts と同じ流れ）。
 * - GET  /api/run              整理券とシード（サーバーで決める）
 * - GET  /api/ranking          上位30件（ランキングは1つ。R-10）
 * - POST /api/scores           動物・整理券・操作記録 → サーバーで再計算して登録（名前は使わない）
 * - GET  /api/ghosts?n=&seed=   ゴーストの試作：表に載っている記録のうち、操作記録つき・本人がゴーストに出してよいと選んだものを n 件（シードが同じ記録を優先）
 *
 * ゴーストの傾向（Q-44 の 22・R-49）：登録のとき（ghostOk のときだけ）に検証の再生からコアの extractProfile で作って保存し、
 * /api/ghosts ではそれを profile として返す。保存した傾向の版が今の GHOST_VERSION と違う（または傾向がない）記録は、
 * 選ばれたときに保存した操作記録から作り直して書き戻す（1回の取得で ghostProfileRebuildMax 件まで。残りは profile: null）。
 */

export const LIMITS = {
  ...RANKING_LIMITS,
  maxBodyBytes: MAX_LOG_LENGTH + RANKING_LIMITS.bodySlackBytes,
};

export const VERSIONS: Versions = { ruleVersion: RULE_VERSION, dataVersion: DATA_VERSION, courseConfigVersion: COURSE_CONFIG_VERSION };

export interface HandlerDeps {
  store: Store;
  secret: string;
  now?: () => number;
  /** 受け付ける呼び出し元（公開URLのオリジン）。localhost は常に可 */
  allowedOrigins: readonly string[];
  /** 再計算の上限（テスト用。既定は replay の2時間） */
  replayLimitMs?: number;
  /** ゴーストを選ぶ乱数（テスト用。既定は Math.random） */
  rand?: () => number;
}

/**
 * 保存期間（Q-48）：上位（版ごとに retainTopPerVersion 件）以外で、登録から retentionMs を過ぎた記録を消す（cron から呼ぶ）。
 * ゴーストの候補は表の上位30件から選ぶので、ゴーストに出る記録は消えない。消した記録の操作記録・傾向も一緒に消える
 */
export function purgeExpired(store: Store, now: number): Promise<number> {
  return store.purgeOld(now - LIMITS.retentionMs, LIMITS.retainTopPerVersion, LIMITS.purgeBatchMax);
}

/** ゴーストの候補（返す形 ＋ 保存した傾向の JSON と版。傾向はキャッシュの中で書き直す） */
type GhostCand = Omit<GhostEntry, 'profile'> & { profileJson: string | null; profileVersion: number | null };

/** 保存した傾向の JSON を読む（サーバーが作ったものなので形は確かめず、版だけ見る） */
function parseProfile(json: string | null): GhostProfile | null {
  if (json === null) return null;
  try {
    const p = JSON.parse(json) as GhostProfile | null;
    return p && typeof p === 'object' && p.version === GHOST_VERSION ? p : null;
  } catch {
    return null;
  }
}

/**
 * ゴーストを n 件選ぶ（candidates は順位の順）。
 * 1. シードが seed と同じ記録を順位の順に優先（同じコースを走った人のゴースト）
 * 2. 残りは順位がばらけるように：残りの候補を順位の順に n' 個の区間に分け、各区間から乱数で1件ずつ
 * 返す順は「シードが同じもの → 残り」、それぞれ順位の順
 */
export function pickGhosts<T extends { seed: number }>(candidates: readonly T[], n: number, seed: number | null, rand: () => number): T[] {
  const same = seed === null ? [] : candidates.filter((c) => c.seed === seed).slice(0, n);
  const rest = candidates.filter((c) => !same.includes(c));
  const k = n - same.length;
  if (k <= 0) return same;
  if (rest.length <= k) return [...same, ...rest];
  const picked: T[] = [];
  for (let j = 0; j < k; j++) {
    const from = Math.floor((j * rest.length) / k);
    const to = Math.floor(((j + 1) * rest.length) / k);
    const i = from + Math.min(to - from - 1, Math.floor(rand() * (to - from)));
    picked.push(rest[i]!);
  }
  return [...same, ...picked];
}

/** クエリの n（1〜ghostMax。なし・不正は既定値）と seed（32ビット符号なし整数。なし・不正は null） */
export function parseGhostQuery(q: URLSearchParams): { n: number; seed: number | null } {
  const nRaw = q.get('n');
  const nNum = nRaw !== null && /^\d{1,4}$/.test(nRaw) ? Number(nRaw) : RANKING_LIMITS.ghostDefault;
  const n = Math.min(RANKING_LIMITS.ghostMax, Math.max(1, nNum));
  const sRaw = q.get('seed');
  const sNum = sRaw !== null && /^\d{1,10}$/.test(sRaw) ? Number(sRaw) : NaN;
  const seed = Number.isInteger(sNum) && sNum <= 0xffffffff ? sNum : null;
  return { n, seed };
}

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function createHandler(deps: HandlerDeps): (req: Request) => Promise<Response> {
  const now = deps.now ?? (() => Date.now());
  const rand = deps.rand ?? Math.random;
  let cache: { at: number; rows: ScoreRow[] } | null = null;
  let ghostCache: { at: number; list: GhostCand[] } | null = null;

  const originOk = (o: string | null) => !!o && (deps.allowedOrigins.includes(o) || LOCAL_ORIGIN.test(o));

  const cors = (req: Request): Record<string, string> => {
    const o = req.headers.get('Origin');
    if (!originOk(o)) return {};
    return {
      'Access-Control-Allow-Origin': o!,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
  };

  const json = (req: Request, body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(req) },
    });

  const fail = (req: Request, error: SubmitError, status = 400) => json(req, { error }, status);

  const scope: Scope = { ver: SPLIT_BY_VERSION ? RANKING_VERSION : null };

  const topRows = async (): Promise<ScoreRow[]> => {
    const t = now();
    if (cache && t - cache.at < LIMITS.rankingCacheMs) return cache.rows;
    const rows = await deps.store.top(scope, LIMITS.rankingSize);
    cache = { at: t, rows };
    return rows;
  };

  /** ゴーストの候補：表に載っている上位のうち、操作記録つき・今の版・本人がゴーストに出してよいと選んだ記録（順位は表と同じ数え方） */
  const ghostCandidates = async (): Promise<GhostCand[]> => {
    const t = now();
    if (ghostCache && t - ghostCache.at < LIMITS.rankingCacheMs) return ghostCache.list;
    const rows = withRanks(await deps.store.topForGhosts(scope, LIMITS.rankingSize));
    const list = rows
      .filter((r): r is GhostRow & { rank: number; log: string } => typeof r.log === 'string' && !!r.ghostOk && r.ruleVersion === RULE_VERSION && r.dataVersion === DATA_VERSION && r.courseConfigVersion === COURSE_CONFIG_VERSION)
      .map((r) => ({
        id: r.id,
        rank: r.rank,
        animal: r.animal,
        score: r.score,
        gates: r.gates,
        seed: r.seed,
        log: r.log,
        ver: { rule: RULE_VERSION, data: DATA_VERSION, course: COURSE_CONFIG_VERSION },
        profileJson: r.profile,
        profileVersion: r.profileVersion,
      }));
    ghostCache = { at: t, list };
    return list;
  };

  /** 選んだゴーストに傾向をつける。保存した傾向の版が違う・ないものは作り直して書き戻す（上限つき） */
  const withProfiles = async (picked: readonly GhostCand[]): Promise<GhostEntry[]> => {
    let rebuilds = 0;
    const out: GhostEntry[] = [];
    for (const c of picked) {
      if (c.profileVersion !== GHOST_VERSION && rebuilds < LIMITS.ghostProfileRebuildMax) {
        rebuilds += 1;
        const p = rebuildProfile(c);
        c.profileJson = p ? JSON.stringify(p) : null;
        c.profileVersion = GHOST_VERSION; // 作れなかったときも版を今のものにして、取得のたびに作り直さない
        await deps.store.saveProfile(c.id, c.profileJson, GHOST_VERSION);
      }
      const { profileJson, profileVersion, ...rec } = c;
      out.push({ ...rec, profile: profileVersion === GHOST_VERSION ? parseProfile(profileJson) : null });
    }
    return out;
  };

  const toEntries = (rows: readonly ScoreRow[]): RankEntry[] =>
    withRanks(rows).map((r) => ({ id: r.id, rank: r.rank, animal: r.animal, score: r.score, gates: r.gates, level: r.level, at: r.createdAt }));

  const versionsMatch = (v: Partial<Versions>) =>
    v.ruleVersion === RULE_VERSION && v.dataVersion === DATA_VERSION && v.courseConfigVersion === COURSE_CONFIG_VERSION;

  async function submit(req: Request): Promise<Response> {
    // 1. 呼び出し元
    if (!originOk(req.headers.get('Origin'))) return fail(req, 'origin', 403);
    // 2. 連続投稿の制限（接続元は鍵と混ぜたハッシュで、1時間で消す）
    const t = now();
    const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
    const ipHash = await hashIp(ip, deps.secret);
    const recent = await deps.store.hitRate(ipHash, t, t - LIMITS.rateWindowMs, t - LIMITS.ratePurgeMs);
    if (recent >= LIMITS.rateMax) return fail(req, 'rate', 429);

    const text = await req.text();
    if (text.length > LIMITS.maxBodyBytes) return fail(req, 'toolarge', 413);
    let body: Partial<SubmitRequest>;
    try {
      body = JSON.parse(text) as Partial<SubmitRequest>;
    } catch {
      return fail(req, 'invalid');
    }
    if (!body || typeof body !== 'object') return fail(req, 'invalid');

    // 3. 動物（12種類の ID だけ）
    if (!isAnimalId(body.animal)) return fail(req, 'animal');

    // 4. 版と整理券（署名・期限・発行時の版）
    if (!versionsMatch(body)) return fail(req, 'version', 409);
    const ticket = await verifyTicket(body.token, deps.secret);
    if (!ticket) return fail(req, 'token');
    if (ticket.v !== RULE_VERSION || ticket.d !== DATA_VERSION || ticket.c !== COURSE_CONFIG_VERSION) return fail(req, 'version', 409);
    if (t - ticket.t > LIMITS.ticketTtlMs || ticket.t > t + 60_000) return fail(req, 'token');

    // 5. 使い回し
    if (await deps.store.hasRun(ticket.r)) return fail(req, 'duplicate', 409);

    // 6. 再計算：整理券のシード × 一般向けの設定（OFFICIAL）× 操作記録 → 終了していること・点数が一致すること
    if (typeof body.log !== 'string') return fail(req, 'invalid');
    const v = verifyRun(ticket.s, body.log, body.score, deps.replayLimitMs);
    if (!v.ok) return fail(req, 'invalid');

    // 7. 発行からの実際の経過時間 ≧ ゲーム内のプレイ時間 − 余白
    if (t - ticket.t < v.playMs - LIMITS.wallSlackMs) return fail(req, 'invalid');

    // 本人が選んだもの。なし・true 以外は出さない（Q-48）
    const ghostOk = body.ghostOk === true;
    const id = await deps.store.insert({
      runId: ticket.r,
      ver: RANKING_VERSION,
      animal: body.animal,
      score: v.score,
      gates: v.gates,
      level: v.level,
      correct: v.correct,
      maxCombo: v.maxCombo,
      playMs: v.playMs,
      seed: ticket.s,
      createdAt: t,
      log: body.log,
      ruleVersion: RULE_VERSION,
      dataVersion: DATA_VERSION,
      courseConfigVersion: COURSE_CONFIG_VERSION,
      ghostOk,
      // ゴーストの傾向：検証の再生からそのまま作る（再生をやり直さない）。ゴーストに出さない記録には作らない
      profile: ghostOk ? JSON.stringify(profileOf(v)) : null,
      profileVersion: ghostOk ? GHOST_VERSION : null,
    });
    if (id === null) return fail(req, 'duplicate', 409);
    cache = null;
    ghostCache = null;
    const rank = (await deps.store.countAbove(scope, v.score)) + 1;
    const res: SubmitResponse = { id, rank, entries: toEntries(await topRows()) };
    return json(req, res);
  }

  return async (req: Request): Promise<Response> => {
    try {
      const url = new URL(req.url);
      const path = url.pathname.replace(/\/+$/, '');
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
      if (req.method === 'GET' && path === '/api/run') {
        const seed = randomSeed32();
        const token = await signTicket(
          { r: randomId(), s: seed, t: now(), v: RULE_VERSION, d: DATA_VERSION, c: COURSE_CONFIG_VERSION },
          deps.secret,
        );
        const res: RunResponse = { token, seed, ...VERSIONS };
        return json(req, res);
      }
      if (req.method === 'GET' && path === '/api/ranking') {
        const res: RankingResponse = { entries: toEntries(await topRows()), ...VERSIONS };
        return json(req, res);
      }
      if (req.method === 'GET' && path === '/api/ghosts') {
        const q = parseGhostQuery(url.searchParams);
        const res: GhostsResponse = { ghosts: await withProfiles(pickGhosts(await ghostCandidates(), q.n, q.seed, rand)), ...VERSIONS };
        return json(req, res);
      }
      if (req.method === 'POST' && path === '/api/scores') return await submit(req);
      return json(req, { error: 'notfound' }, 404);
    } catch (e) {
      console.error(e);
      return fail(req, 'server', 500);
    }
  };
}
