import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unstable_readConfig } from 'wrangler';
import { defaultOnlineConfig, TURNSTILE_TEST_SITE_KEY, turnstileSiteKeyFrom } from '../src/online/config.ts';
import { guardLimits, originAllowed, rankedBlocked } from '../server-online/src/index.ts';

/**
 * 公開の準備（docs/online-design.md 20章。ユーザー決定 2026-12-11）。
 * 本番の設定（server-online/wrangler.jsonc の env.production）を wrangler と同じ読み方で読み、
 * 開発者画面の値が本番で使えないこと・手元の仮の秘密の値が本番に入らないことを確かめる。
 */

const CONFIG = 'server-online/wrangler.jsonc';
const read = (env?: string) => unstable_readConfig({ config: CONFIG, env }, { hideWarnings: true });
type Vars = Record<string, unknown>;

describe('本番の設定（env.production）', () => {
  const prod = read('production');
  const vars = prod.vars as Vars;

  it("ALLOW_DEV_PREFS は '1' にならない（O-21）", () => {
    expect(vars.ALLOW_DEV_PREFS).not.toBe('1');
    expect(vars.ALLOW_DEV_PREFS ?? '').toBe('');
  });

  it('手元の仮の秘密の値は本番の vars に入らない（SIGN_SECRET・TURNSTILE_SECRET は wrangler secret で）', () => {
    expect(vars).not.toHaveProperty('SIGN_SECRET');
    expect(vars).not.toHaveProperty('TURNSTILE_SECRET');
    expect(vars.REQUIRE_SECRETS).toBe('1');
  });

  it('公開先・ランキング・workers.dev・名前', () => {
    expect(prod.name).toBe('kanji-run-online');
    expect(prod.workers_dev).toBe(true);
    expect(vars.ALLOWED_ORIGINS).toBe('https://naiyueganxia-sudo.github.io');
    expect(vars.RANKING_API).toBe('https://kanji-run-ranking.haniwa-dogu-sort.workers.dev');
    expect(prod.compatibility_flags).toContain('global_fetch_strictly_public');
  });

  it('Durable Object と移行（migrations）は手元と同じ（SQLite。無料プランで使える形）', () => {
    const dev = read();
    expect(prod.durable_objects.bindings).toEqual(dev.durable_objects.bindings);
    expect(prod.migrations).toEqual(dev.migrations);
    for (const m of prod.migrations) {
      expect(m.new_classes ?? []).toEqual([]);
      expect(m.new_sqlite_classes?.length).toBe(1);
    }
  });

  it('本番の vars のとき：開発者画面の値（回数制限）は使わず、ほかのページからは断る', () => {
    const u = new URL('http://x/?dev=' + encodeURIComponent(JSON.stringify({ ipCreatePerMin: 999 })));
    const d = defaultOnlineConfig();
    expect(guardLimits(u, { ...(vars as Record<string, string>), ROOMS: null as never }).ipCreatePerMin).toBe(d.ipCreatePerMin);
    const allowed = String(vars.ALLOWED_ORIGINS).split(',').map((s) => s.trim()).filter(Boolean);
    expect(originAllowed('https://naiyueganxia-sudo.github.io', allowed)).toBe(true);
    expect(originAllowed('https://naiyueganxia-sudo.github.io.evil.example', allowed)).toBe(false);
    expect(originAllowed('https://example.github.io', allowed)).toBe(false);
    expect(originAllowed(null, allowed)).toBe(false);
  });
});

describe('手元の開発（npm run online:dev）はそのまま', () => {
  it('上の段は手元用（ALLOW_DEV_PREFS 1・手元のランキング・workers.dev なし）。仮の秘密の値は .dev.vars（見本 .dev.vars.example は git に載る。.dev.vars は載らないので CI では読まない）', () => {
    const dev = read();
    const vars = dev.vars as Vars;
    expect(vars.ALLOW_DEV_PREFS).toBe('1');
    expect(vars.RANKING_API).toBe('http://127.0.0.1:8789');
    expect(dev.workers_dev).toBe(false);
    const dv = readFileSync('server-online/.dev.vars.example', 'utf8').replace(/\r\n/g, '\n');
    expect(dv).toMatch(/^SIGN_SECRET=local-dev-only-not-a-secret$/m);
    expect(dv).toMatch(/^TURNSTILE_SECRET=1x0{31}AA$/m);
    // 見本は手元用の値だけ（本番で使うとランクマッチが開かない値）
    expect(rankedBlocked({ REQUIRE_SECRETS: '1', SIGN_SECRET: dv.match(/^SIGN_SECRET=(.*)$/m)![1]!, TURNSTILE_SECRET: dv.match(/^TURNSTILE_SECRET=(.*)$/m)![1]! })).not.toBeNull();
  });
});

describe('ランクマッチを開く条件（rankedBlocked）', () => {
  const real = { SIGN_SECRET: 'a'.repeat(48), TURNSTILE_SECRET: '0x4AAAAAAAreal-secret-value' };
  it('手元（REQUIRE_SECRETS なし）は今までどおり：SIGN_SECRET があれば開く', () => {
    expect(rankedBlocked({ SIGN_SECRET: 'local-dev-only-not-a-secret', TURNSTILE_SECRET: '1x0000000000000000000000000000000AA' })).toBeNull();
    expect(rankedBlocked({})).not.toBeNull();
  });
  it('本番（REQUIRE_SECRETS 1）は、本物の秘密の値がそろうまで開かない', () => {
    const R = { REQUIRE_SECRETS: '1' };
    expect(rankedBlocked({ ...R, ...real })).toBeNull();
    expect(rankedBlocked({ ...R, TURNSTILE_SECRET: real.TURNSTILE_SECRET })).toMatch(/SIGN_SECRET/);
    expect(rankedBlocked({ ...R, ...real, SIGN_SECRET: 'local-dev-only-not-a-secret' })).toMatch(/SIGN_SECRET/);
    expect(rankedBlocked({ ...R, ...real, SIGN_SECRET: 'short' })).toMatch(/SIGN_SECRET/);
    expect(rankedBlocked({ ...R, SIGN_SECRET: real.SIGN_SECRET })).toMatch(/TURNSTILE_SECRET/);
    for (const t of ['1x0000000000000000000000000000000AA', '2x0000000000000000000000000000000AA', '3x0000000000000000000000000000000AA'])
      expect(rankedBlocked({ ...R, ...real, TURNSTILE_SECRET: t })).toMatch(/テスト用/);
  });
});

describe('Turnstile のサイトキー', () => {
  it('ビルド時の VITE_TURNSTILE_SITE_KEY があればそれ、なければテスト用キー', () => {
    expect(turnstileSiteKeyFrom({ VITE_TURNSTILE_SITE_KEY: '0x4AAAAAAAexample' })).toBe('0x4AAAAAAAexample');
    expect(turnstileSiteKeyFrom({ VITE_TURNSTILE_SITE_KEY: '  0x4AAAAAAAexample \n' })).toBe('0x4AAAAAAAexample');
    expect(turnstileSiteKeyFrom({ VITE_TURNSTILE_SITE_KEY: '' })).toBe(TURNSTILE_TEST_SITE_KEY);
    expect(turnstileSiteKeyFrom({})).toBe(TURNSTILE_TEST_SITE_KEY);
    expect(turnstileSiteKeyFrom(undefined)).toBe(TURNSTILE_TEST_SITE_KEY);
    // 既定は、このテストが動いている環境の import.meta.env から決まる（CI・.env に VITE_TURNSTILE_SITE_KEY があってもなくても通る）
    expect(defaultOnlineConfig().turnstileSiteKey).toBe(turnstileSiteKeyFrom(import.meta.env as Record<string, unknown>));
  });
});
