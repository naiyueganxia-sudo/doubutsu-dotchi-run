import { playtestName } from '../app/playtest.ts';
import { SURVEY_ITEMS, type SurveyKey } from '../app/playtestLog.ts';
import { accuracy, missList, spacingSummary, specSummary, type RunRecord, type RunSpec } from '../app/run.ts';
import type { Game } from '../core/game.ts';
import type { CourseGenerator } from '../course/index.ts';
import { animalName } from '../render/animals.ts';
import { animalCard } from './animal.ts';
import { DEFAULT_GATE_SPACING, DEFAULT_INTERVAL } from '../app/spacing.ts';
import { copyText, fmtTime, h, toast } from './dom.ts';

export interface ResultProps {
  spec: RunSpec;
  game: Game;
  course: CourseGenerator;
  record: RunRecord;
  best: number;
  isNewBest: boolean;
  countsForBest: boolean;
  /** 組み合わせの正解率の文字（結果画面の表示 OFF なら null） */
  accuracyOf(pairKey: string): string | null;
  onRetryNew(): void;
  /** 同じコースで再挑戦（開発者設定のプレイだけ。canRetrySame） */
  onRetrySame(): void;
  onTitle(): void;
  /** みんなのランキングの登録欄（ランキング担当の RankingRegister.el）。スコアの下に置く */
  ranking?: HTMLElement;
  /** 試遊の感想を聞く（開発者画面で ON のときだけ渡す）。押すたびに呼ぶ。同じ数字をもう一度押すと取り消し（null） */
  survey?: { onAnswer(key: SurveyKey, v: number | null): void };
}

/** 試遊の感想（1〜5。答えなくても先へ進める） */
function surveyBlock(onAnswer: (key: SurveyKey, v: number | null) => void): HTMLElement {
  const cur: Record<SurveyKey, number | null> = { fun: null, readable: null, offFeel: null, again: null };
  return h(
    'div',
    { class: 'survey', id: 'playtest-survey' },
    h('h3', {}, '試遊の感想（答えなくても進めます）'),
    ...SURVEY_ITEMS.map((it) => {
      const btns = [1, 2, 3, 4, 5].map((v) => {
        const b = h('button', { type: 'button', role: 'radio', 'aria-checked': 'false', class: 'chip', 'data-survey': `${it.key}-${v}` }, String(v)) as HTMLButtonElement;
        b.addEventListener('click', () => {
          cur[it.key] = cur[it.key] === v ? null : v;
          for (const [i, x] of btns.entries()) {
            const on = cur[it.key] === i + 1;
            x.classList.toggle('on', on);
            x.setAttribute('aria-checked', String(on));
          }
          onAnswer(it.key, cur[it.key]);
        });
        return b;
      });
      return h(
        'div',
        { class: 'survey-row' },
        h('p', { class: 'survey-label' }, it.label),
        h('div', { class: 'survey-scale' }, h('small', {}, it.low), h('div', { class: 'toggles', role: 'radiogroup', 'aria-label': it.label }, ...btns), h('small', {}, it.high)),
      );
    }),
  );
}

/**
 * 「同じコースで再挑戦」を出すか。問題と正解の位置を覚えられるので、開発者設定のプレイ（spec.category === 'dev'）だけ
 * （ユーザー決定 Q-29「開発者だけにする」2026-12-08）。一般の結果画面は「もう一度（新しいコース）」だけ
 */
export function canRetrySame(spec: RunSpec): boolean {
  return spec.category === 'dev';
}

/** 結果画面 */
export function renderResult(root: HTMLElement, p: ResultProps): void {
  const sum = p.record.summary;
  const acc = accuracy(sum);
  const misses = missList(p.game.stats, (i) => p.course.get(i));
  const lateCount = misses.filter((m) => m.moveLate).length;
  const isDev = p.spec.category === 'dev';
  const same = canRetrySame(p.spec);

  const badges = h(
    'div',
    { class: 'badges' },
    isDev ? h('span', { class: 'badge dev' }, '開発者設定') : null,
    // 試遊パターン・問題の間隔は、比較用の開発者設定で遊んだときだけ出す（通常プレイは1つの設定だけ）
    isDev ? h('span', { class: `badge playtest${p.spec.playtest === 'default' ? '' : ' on'}`, id: 'badge-playtest' }, `試遊 ${playtestName(p.spec.playtest)}`) : null,
    isDev
      ? h(
          'span',
          { class: `badge spacing${p.spec.gateSpacing === DEFAULT_GATE_SPACING && p.spec.interval === DEFAULT_INTERVAL ? '' : ' on'}`, id: 'badge-spacing' },
          spacingSummary(p.spec).replace('問題の間隔：', ''),
        )
      : null,
    p.spec.sameSeed ? h('span', { class: 'badge' }, '同じコースで再挑戦（自己ベスト対象外）') : null,
    p.record.endReason === 'quit' ? h('span', { class: 'badge' }, '途中でやめた（自己ベスト対象外）') : null,
    p.record.endReason === 'error' ? h('span', { class: 'badge' }, 'コース生成エラーで終了') : null,
    // 判定方式は比較用の情報なので、開発者設定で遊んだときだけ出す（とりまとめ暫定判断 2026-12-01）
    isDev ? h('span', { class: 'badge', id: 'badge-judge' }, `判定 ${sum.judgeMode}${sum.judgeMode === 'B' ? ` θ${sum.thresholdB}` : ''}`) : null,
  );

  const stat = (k: string, v: string | number) => h('div', { class: 'stat' }, h('dt', {}, k), h('dd', {}, v));
  const stats = h(
    'dl',
    { class: 'stats' },
    stat('到達レベル', `Lv ${sum.level + 1}`),
    stat('通過ゲート', sum.gates),
    stat('正解数', `${sum.correct} / ${sum.gates}`),
    stat('正解率', acc === null ? '—' : `${acc}%`),
    stat('報酬', `回復 ${sum.rewards.recover}・ボーナス ${sum.rewards.bonus}`),
    stat('最大コンボ', sum.maxCombo),
    stat('プレイ時間', fmtTime(sum.timeMs)),
    stat(isDev ? '自己ベスト（この開発者設定）' : '自己ベスト', p.best),
  );

  const missBlock =
    misses.length === 0
      ? h('p', { class: 'note' }, 'ミスなし！')
      : h(
          'ul',
          { class: 'miss-list' },
          ...misses.map((m) =>
            h(
              'li',
              {},
              h('span', { class: 'miss-label' }, m.label),
              h('span', { class: 'miss-q' }, m.question),
              ' → ',
              h('span', { class: 'miss-a' }, m.answer),
              h('br'),
              h('small', {}, 'あなた：', h('span', { class: 'miss-c' }, m.chosen)),
              ((t) => (t ? h('span', { class: 'acc-tag', title: 'この組み合わせのあなたの正解率（通常プレイの記録、今回を含む）' }, t) : null))(p.accuracyOf(m.pairKey)),
              m.moveLate ? h('span', { class: 'late', title: '目標のレーンは正解でしたが、通過の時点で移動が届いていませんでした' }, '移動が間に合わなかった') : null,
            ),
          ),
        );

  const json = () => JSON.stringify(p.record);
  const copyBtn = h('button', {
    type: 'button',
    class: 'btn small',
    onclick: async () => {
      const ok = await copyText(json());
      if (ok) toast('記録（JSON）をコピーしました');
      else {
        toast('コピーできなかったので下に表示しました');
        area.hidden = false;
        area.value = json();
        area.select();
      }
    },
  }, '記録をコピー（設定・シード・操作ログ・ゲート統計）');
  const area = h('textarea', { class: 'copy-area', readonly: true, hidden: true }) as HTMLTextAreaElement;

  const details = h(
    'details',
    { class: 'record', open: isDev },
    h('summary', {}, `設定とシード（シード ${p.spec.seed}）`),
    h('ul', {}, ...specSummary(p.spec, p.course).map((l) => h('li', {}, l))),
    h('p', { class: 'note' }, `ルール版 ${p.record.ruleVersion}・データ版 ${p.record.dataVersion}・コース ${p.record.courseSignature}・入力 ${sum.inputs}回・一時停止 ${p.record.pauses.length}回`),
    copyBtn,
    area,
  );

  root.replaceChildren(
    h(
      'div',
      { class: 'panel' },
      h('h2', {}, 'けっか'),
      h(
        'div',
        { class: 'result-animal', id: 'result-animal', 'data-animal': p.spec.animal },
        animalCard(p.spec.animal, 56, 56),
        h('span', {}, animalName(p.spec.animal), p.spec.animalOmakase ? h('small', {}, '（おまかせ）') : null),
      ),
      badges,
      h('p', { class: 'result-score' }, sum.score, p.isNewBest ? h('span', { class: 'new-best' }, 'NEW!') : null),
      h('p', { class: 'result-breakdown' }, `通常 ${sum.normalScore} ＋ ボーナス ${sum.bonusScore}${sum.unclaimed.count > 0 ? `（未獲得のゲージ ${sum.unclaimed.count}問分は消滅）` : ''}`),
      p.ranking ?? null,
      p.survey ? surveyBlock((k, v) => p.survey!.onAnswer(k, v)) : null,
      stats,
      h('h3', {}, `ミスした問題（${misses.length}）${lateCount > 0 ? ` うち移動が間に合わなかった ${lateCount}` : ''}`),
      missBlock,
      h('button', { type: 'button', class: 'btn primary', id: 'btn-retry-new', onclick: () => p.onRetryNew() }, 'もう一度（新しいコース）'),
      same ? h('button', { type: 'button', class: 'btn', id: 'btn-retry-same', onclick: () => p.onRetrySame() }, '同じコースで再挑戦') : null,
      h('button', { type: 'button', class: 'btn small', onclick: () => p.onTitle() }, 'タイトルへ'),
      h('p', { class: 'note only-pc' }, same ? 'Enter：もう一度 ／ R：同じコース ／ Esc：タイトル' : 'Enter：もう一度 ／ Esc：タイトル'),
      details,
    ),
  );
}
