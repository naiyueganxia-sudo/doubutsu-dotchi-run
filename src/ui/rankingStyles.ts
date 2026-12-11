/**
 * ランキングの部品の見た目。styles.css（画面担当）を変えずに済むよう、最初に使うときに <style> を1つ足す。
 * 色・文字は styles.css の変数（--ink・--accent・--gold など）を使う。ボタンは styles.css の .btn を使う。
 */
const CSS = `
.rk { display: flex; flex-direction: column; gap: 10px; }
.rk-best { display: flex; justify-content: center; align-items: baseline; gap: 8px; font-size: 15px; color: var(--ink-soft, #5c5078); }
.rk-best b { font-size: 24px; color: var(--ink, #2b2140); }
.rk-tabs { display: flex; gap: 6px; justify-content: center; }
.rk-tab { flex: 1; max-width: 180px; padding: 8px 6px; border-radius: 999px; border: 2px solid var(--accent, #7b6cff); background: #fff; color: var(--accent-dark, #5a4bd8); font: inherit; font-weight: 700; cursor: pointer; }
.rk-tab.on { background: var(--accent, #7b6cff); color: #fff; }
.rk-cond { text-align: center; font-size: 12px; color: var(--ink-soft, #5c5078); }
.rk-wrap { max-height: min(52vh, 460px); overflow-y: auto; overscroll-behavior: contain; border-radius: 12px; background: rgba(255,255,255,0.7); }
.rk-list { list-style: none; margin: 0; padding: 4px 0; }
.rk-row { display: grid; grid-template-columns: 2.4em 1fr auto 3.6em; align-items: center; gap: 6px; padding: 6px 10px; font-size: 15px; border-bottom: 1px solid rgba(43,33,64,0.08); }
.rk-row:last-child { border-bottom: none; }
.rk-row.top1 .rk-no { color: #d49b00; }
.rk-row.top2 .rk-no { color: #8a8fa0; }
.rk-row.top3 .rk-no { color: #b8733a; }
.rk-row.mine { background: rgba(255, 201, 60, 0.35); }
.rk-no { font-weight: 800; text-align: right; }
.rk-who { display: flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; white-space: nowrap; }
.rk-name { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
.rk-face { flex: none; }
.rk-aname { overflow: hidden; text-overflow: ellipsis; }
.rk-sub { font-size: 11px; color: var(--ink-soft, #5c5078); overflow: hidden; text-overflow: ellipsis; }
.rk-score { font-weight: 800; text-align: right; font-variant-numeric: tabular-nums; }
.rk-date { font-size: 12px; text-align: right; color: var(--ink-soft, #5c5078); }
.rk-msg { text-align: center; padding: 16px 8px; color: var(--ink-soft, #5c5078); }
.rk-msg.good { color: var(--accent-dark, #5a4bd8); font-weight: 800; }
.rk-btns { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; }
.rk-reg { display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 12px; background: rgba(123,108,255,0.08); }
.rk-reg .rk-msg { padding: 4px; }
.rk-form { display: flex; flex-direction: column; gap: 6px; align-items: stretch; }
.rk-picked { text-align: center; font-weight: 800; font-size: 14px; }
.rk-animals { grid-template-columns: repeat(6, 1fr); }
@media (max-width: 360px) { .rk-animals { grid-template-columns: repeat(4, 1fr); } }
.rk-chip { cursor: pointer; }
.rk-chip .animal-card { margin: 0 auto; }
.rk-chip:disabled { opacity: 0.6; cursor: default; }
.rk-ghost { display: flex; align-items: flex-start; justify-content: center; gap: 6px; font-size: 13px; font-weight: 700; cursor: pointer; text-align: left; }
.rk-ghost input { width: 18px; height: 18px; margin: 1px 0 0; flex: none; accent-color: var(--accent, #7b6cff); cursor: pointer; }
.rk-ghost small { display: block; font-size: 11px; font-weight: 400; color: var(--ink-soft, #5c5078); }
.rk-note { font-size: 12px; color: var(--ink-soft, #5c5078); text-align: center; }
.rk-err { min-height: 1.2em; font-size: 13px; color: var(--danger, #e5484d); text-align: center; }
`;

let injected = false;

export function ensureRankingStyles(): void {
  if (injected || typeof document === 'undefined') return;
  injected = true;
  const el = document.createElement('style');
  el.dataset.owner = 'ranking';
  el.textContent = CSS;
  document.head.append(el);
}
