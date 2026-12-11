import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unstable_readConfig } from 'wrangler';

/**
 * ランキングのサーバーの設定（server/wrangler.jsonc）を wrangler と同じ読み方で読んで確かめる。
 * 本番（env.production）は公開の準備（ユーザー決定 2026-12-11）、上（env なし）は手元の server:dev。
 */
const CONFIG = 'server/wrangler.jsonc';
const read = (env?: string) => unstable_readConfig({ config: CONFIG, env }, { hideWarnings: true });
const ORIGIN = 'https://naiyueganxia-sudo.github.io';

describe('ランキングのサーバーの設定', () => {
  it('本番：名前はゲームの VITE_RANKING_API と合う kanji-run-ranking、workers.dev、公開先のオリジン、1日1回の cron', () => {
    const prod = read('production');
    expect(prod.name).toBe('kanji-run-ranking');
    expect(prod.workers_dev).toBe(true);
    expect((prod.vars as Record<string, unknown>).ALLOWED_ORIGINS).toBe(ORIGIN);
    expect(prod.triggers.crons).toHaveLength(1);
    expect(prod.d1_databases).toHaveLength(1);
    expect(prod.d1_databases[0]).toMatchObject({ binding: 'DB', database_name: 'kanji-run-ranking', migrations_dir: 'migrations' });
    const env = readFileSync(new URL('../.env.production', import.meta.url), 'utf8');
    expect(env).toMatch(/^VITE_RANKING_API=https:\/\/kanji-run-ranking\.[a-z0-9-]+\.workers\.dev\s*$/m);
  });

  it('手元：workers.dev なし・オリジンは空（localhost だけ）・手元用のゼロの database_id・cron なし', () => {
    const dev = read();
    expect(dev.name).toBe('kanji-run-ranking');
    expect(dev.workers_dev).toBe(false);
    expect((dev.vars as Record<string, unknown>).ALLOWED_ORIGINS).toBe('');
    expect(dev.d1_databases[0]!.database_id).toBe('00000000-0000-0000-0000-000000000000');
    expect(dev.triggers.crons ?? []).toEqual([]);
  });

  it('本番の scripts は env.production を使い、手元の scripts は使わない', () => {
    const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts as Record<string, string>;
    for (const k of ['server:deploy', 'server:deploy:check', 'server:db:remote']) expect(scripts[k]).toContain('--env production');
    expect(scripts['server:deploy:check']).toContain('--dry-run');
    expect(scripts['server:db:remote']).toContain('--remote');
    for (const k of ['server:dev', 'server:db:local']) expect(scripts[k]).not.toContain('--env');
  });
});
