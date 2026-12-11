import { RANKING_BEST_KEY, RANKING_LABEL } from '../net/rankingTarget.ts';
import type { RankingClient } from '../net/rankingClient.ts';
import type { RankEntry } from '../net/rankingTypes.ts';
import { animalName, type AnimalId } from '../render/animals.ts';
import { animalCard } from './animal.ts';
import { h } from './dom.ts';
import type { LocalEntry, LocalRanking } from './rankingLocal.ts';
import { ensureRankingStyles } from './rankingStyles.ts';

/**
 * ランキング画面（はにわ 16.9 と同じ形）。上に自己ベスト、タブで「みんな」（上位30）と「この端末」（上位10）。
 * 名前の代わりに動物（絵＋動物名）を出す。同じ動物が何人いてもよい。
 * 通信先が設定されていない（client.enabled = false）ときは「この端末」だけ。
 * 使い方：renderRankingScreen(画面の要素, { client, local, getBest, onBack })。開くたびに呼び直してよい
 */

export type RankingTab = 'all' | 'local';

export interface RankingScreenOptions {
  client: RankingClient;
  local: LocalRanking;
  /** 自己ベスト（src/app の records.best[OFFICIAL_BEST_KEY]） */
  getBest(): number;
  /** 最初に開くタブ（タイトルからは 'all'） */
  tab?: RankingTab;
  /** 直前に自分が登録した記録の id（強調表示） */
  myId?: number | null;
  onBack(): void;
}

const fmt = (n: number) => n.toLocaleString('ja-JP');
const day = (ms: number) => {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
};

/** 動物の絵と名前（古い端末の記録で動物がわからないときは「—」） */
function who(animal: AnimalId | undefined): HTMLElement {
  if (!animal) return h('span', { class: 'rk-name' }, '—');
  return h('span', { class: 'rk-name', 'data-animal': animal }, animalCard(animal, 28, 28, 'animal-card rk-face'), h('span', { class: 'rk-aname' }, animalName(animal)));
}

function row(rank: number, animal: AnimalId | undefined, sub: string, score: number, at: number, mine: boolean): HTMLLIElement {
  const li = h(
    'li',
    { class: `rk-row${rank <= 3 ? ` top${rank}` : ''}${mine ? ' mine' : ''}` },
    h('span', { class: 'rk-no' }, rank),
    h('span', { class: 'rk-who' }, who(animal), h('span', { class: 'rk-sub' }, sub)),
    h('span', { class: 'rk-score' }, fmt(score)),
    h('span', { class: 'rk-date' }, day(at)),
  );
  return li;
}

/** 表示する順位（同点は同じ順位） */
function localRanks(list: readonly LocalEntry[]): number[] {
  let rank = 0;
  return list.map((e, i) => (i === 0 || e.score !== list[i - 1]!.score ? (rank = i + 1) : rank));
}

export function renderRankingScreen(root: HTMLElement, o: RankingScreenOptions): { reload(): void } {
  ensureRankingStyles();
  let tab: RankingTab = o.client.enabled ? (o.tab ?? 'all') : 'local';
  /** 読み込み中にタブを切り替えた・画面を開き直したときに、遅れて届いた応答を捨てる */
  let gen = 0;

  const list = h('ol', { class: 'rk-list' });
  const msg = h('p', { class: 'rk-msg' });
  const retry = h('button', { class: 'btn small', type: 'button', onclick: () => load() }, 'もう一度');
  const wrap = h('div', { class: 'rk-wrap' }, msg, list);
  const cond = h('p', { class: 'rk-cond' });
  const tabBtn = (t: RankingTab, label: string) =>
    h('button', { class: 'rk-tab', type: 'button', role: 'tab', 'data-tab': t, onclick: () => setTab(t) }, label);
  const tabs = o.client.enabled ? h('div', { class: 'rk-tabs', role: 'tablist' }, tabBtn('all', 'みんな'), tabBtn('local', 'この端末')) : null;

  root.replaceChildren(
    h(
      'div',
      { class: 'panel rk' },
      h('h2', {}, 'ランキング'),
      h('p', { class: 'rk-best' }, 'あなたの自己ベスト', h('b', {}, fmt(o.getBest())), '点（この端末）'),
      tabs,
      cond,
      wrap,
      h('div', { class: 'rk-btns' }, retry, h('button', { class: 'btn', type: 'button', onclick: () => o.onBack() }, 'もどる')),
    ),
  );

  function setTab(t: RankingTab): void {
    tab = t;
    tabs?.querySelectorAll<HTMLElement>('.rk-tab').forEach((b) => {
      const on = b.dataset.tab === t;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    wrap.scrollTop = 0;
    load();
  }

  function show(rows: HTMLLIElement[], empty: string): void {
    list.replaceChildren(...rows);
    msg.hidden = rows.length > 0;
    msg.textContent = empty;
    list.querySelector('.mine')?.scrollIntoView({ block: 'nearest' });
  }

  function renderAll(entries: readonly RankEntry[]): void {
    show(
      entries.map((e) => row(e.rank, e.animal, `${e.gates}ゲート`, e.score, e.at, e.id === o.myId)),
      'まだ記録がありません',
    );
  }

  function load(): void {
    const g = ++gen;
    retry.hidden = true;
    if (tab === 'local') {
      cond.textContent = `この端末の上位${o.local.size}件（送信しません）`;
      const l = o.local.top(RANKING_BEST_KEY);
      const ranks = localRanks(l);
      show(
        l.map((e, i) => row(ranks[i]!, e.animal, `${e.gates}ゲート・Lv ${e.level + 1}${e.submitted ? '・登録済み' : ''}`, e.score, e.at, false)),
        'まだ記録がありません。遊ぶとここに残ります',
      );
      return;
    }
    cond.textContent = `${RANKING_LABEL}・上位30人`;
    const cached = o.client.cachedRanking();
    if (cached) renderAll(cached);
    else {
      list.replaceChildren();
      msg.hidden = false;
      msg.textContent = '読み込み中…';
    }
    void o.client.fetchRanking().then((entries) => {
      if (g !== gen) return;
      if (entries) renderAll(entries);
      else if (!cached) {
        msg.hidden = false;
        msg.textContent = 'ランキングを読み込めませんでした';
        retry.hidden = false;
      }
    });
  }

  setTab(tab);
  return { reload: load };
}
