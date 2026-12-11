import { D1Store, type D1Database } from './d1.ts';
import { createHandler, purgeExpired } from './handler.ts';

/**
 * Cloudflare Workers の入口。
 * - fetch：ランキングの API（handler.ts）
 * - scheduled：1日1回の cron（本番の設定 env.production の triggers）で、上位以外の古い記録を消す（Q-48：90日。purgeExpired）
 * 手元では `npm run server:dev`。本番公開（`npm run server:deploy`）はユーザーが行う（server/README.md の手順）。
 */
export interface Env {
  DB: D1Database;
  /** 整理券の署名と接続元のハッシュに使う秘密の鍵（手元では server/.dev.vars、本番は wrangler secret put） */
  TOKEN_SECRET: string;
  /** 受け付ける呼び出し元（カンマ区切り。localhost は常に可） */
  ALLOWED_ORIGINS: string;
}

let handler: ((req: Request) => Promise<Response>) | null = null;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    // 秘密の鍵がない（本番で secret を入れ忘れた）ときは、整理券を作らずに止める（空の鍵で署名しない）
    if (!env.TOKEN_SECRET) {
      console.error('TOKEN_SECRET が設定されていません（wrangler secret put TOKEN_SECRET）');
      return new Response(JSON.stringify({ error: 'server' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
    handler ??= createHandler({
      store: new D1Store(env.DB),
      secret: env.TOKEN_SECRET,
      allowedOrigins: (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    });
    return handler(req);
  },

  /** cron：上位以外の、保存期間を過ぎた記録を消す（基準の時刻は cron の予定時刻） */
  async scheduled(controller: { scheduledTime: number; cron?: string }, env: Env): Promise<void> {
    const n = await purgeExpired(new D1Store(env.DB), controller.scheduledTime);
    console.log(`purge: ${n} 件を消した（${new Date(controller.scheduledTime).toISOString()}）`);
  },
};
