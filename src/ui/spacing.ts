import type { Settings } from '../app/settings.ts';
import { GATE_SPACINGS, INTERVAL_OPTIONS, applyInterval, gateSpacingId } from '../app/spacing.ts';
import { defaultConfig } from '../core/config.ts';
import { h } from './dom.ts';

/**
 * 問題の間隔（試遊の比較）：「扉の距離：今／広め／もっと広め」「時間の間隔：今／広め」。1回のタップで切替。
 * 扉の距離は見た目だけ。時間の間隔は開発者設定で遊ぶときは使わない（テンポは開発者画面の値）
 */
export function spacingChips(s: Settings, onPick: () => void): HTMLElement {
  const dev = s.dev.enabled;
  const curSp = gateSpacingId(s.gateSpacing);
  const spChips = h(
    'div',
    { class: 'chips spacing' },
    ...GATE_SPACINGS.map((g) =>
      h(
        'button',
        {
          type: 'button',
          class: `chip${curSp === g.id ? ' on' : ''}`,
          'data-gate-spacing': g.id,
          onclick: () => {
            s.gateSpacing = g.value;
            onPick();
          },
        },
        g.label,
        h('small', {}, `×${g.value.toFixed(1)}`),
      ),
    ),
  );
  const ivChips = h(
    'div',
    { class: 'chips interval' },
    ...INTERVAL_OPTIONS.map((o) => {
      const t = applyInterval(o.id, defaultConfig(s.tempo)).tempo;
      return h(
        'button',
        {
          type: 'button',
          class: `chip${s.interval === o.id ? ' on' : ''}`,
          disabled: dev,
          'data-interval': o.id,
          onclick: () => {
            s.interval = o.id;
            onPick();
          },
        },
        // 「最初広め・加速強め」は3列に収まるよう2行に
        ...o.label.split('・').flatMap((part, i) => (i === 0 ? [part] : [h('br'), part])),
        h('small', {}, `${t.initialIntervalMs / 1000}→${t.minIntervalMs / 1000}秒`),
      );
    }),
  );
  return h(
    'div',
    { class: 'spacing-box' },
    h('h3', {}, '問題の間隔（試遊の比較）'),
    h('div', { class: 'sub-label' }, '扉の距離', curSp === null ? h('small', {}, `（開発者画面で ×${s.gateSpacing.toFixed(1)}）`) : null),
    spChips,
    h('div', { class: 'sub-label' }, '時間の間隔', dev ? h('small', {}, '（開発者設定ではテンポの欄を使います）') : null),
    ivChips,
    h('p', { class: 'note' }, '扉の距離は見た目だけ（判定・記録は同じ）。時間の間隔を変えると自己ベストは別（加速強めは速度の増分 0.2→0.3）。結果画面に遊んだ組み合わせを表示します'),
  );
}
