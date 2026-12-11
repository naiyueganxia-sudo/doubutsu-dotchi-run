/**
 * 開発者画面への入口（Q-30。ユーザー決定 2026-12-11、R-49「全部推奨」）。DOM 非依存。
 * - 開発中（npm run dev。import.meta.env.DEV）：今までどおり、タイトルに「開発者画面」を出す
 * - 公開用のビルド（npm run build。import.meta.env.PROD）：タイトルには出さない。
 *   ただし URL に ?dev=1 を付けて開いたときは、開発者画面がすぐ開き（前から）、タイトルにも入口を出す（URL を知っている人だけ。戻ったあとに入り直せるように）
 * - 開発者設定 ON（settings.dev.enabled）だけでは、公開用のビルドでは出さない（前は出していた）
 *
 * サーバーの ALLOW_DEV_PREFS（server-online/wrangler.jsonc）とは別のしくみ：
 * 入口を隠しても、?dev=1 で開けば開発者画面の値は通信で送られる。効くかどうかはサーバーの ALLOW_DEV_PREFS（公開するときは空）で決まる
 */
export function devQuery(search: string): boolean {
  try {
    return new URLSearchParams(search).get('dev') === '1';
  } catch {
    return false;
  }
}

export function showDevEntry(o: { prod: boolean; search: string }): boolean {
  return o.prod ? devQuery(o.search) : true;
}
