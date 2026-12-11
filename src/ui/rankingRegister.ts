import type { RunRecord, RunSpec } from '../app/run.ts';
import { rankingEligibility, type IneligibleReason } from '../net/rankingTarget.ts';
import type { RankingClient, Run } from '../net/rankingClient.ts';
import { GHOST_OPT_IN_DEFAULT, RANKING_LIMITS } from '../net/rankingConfig.ts';
import { isAnimalId, qualifyRank } from '../net/rankingTypes.ts';
import { ANIMAL_IDS, animalName, type AnimalId } from '../render/animals.ts';
import { animalCard } from './animal.ts';
import { h } from './dom.ts';
import type { LocalRanking } from './rankingLocal.ts';
import { ensureRankingStyles } from './rankingStyles.ts';

/**
 * 結果画面の「ランキングに登録」欄（流れははにわ 16.9 と同じ。名前の代わりに動物を選ぶ）。
 * - 30位以内に入る：「ランキング ○位に入ります！」、動物の選択（12種類）、［ランキングに登録］［登録しない］
 * - 入らない：「30位まで あと ○点」＋［ランキングを見る］
 * - 載せられないプレイ（開発者設定・同じコースの再挑戦・途中でやめた・通信できなかった）：理由を1行
 * 「ゴーストとして みんなの対戦に出してよい」を本人が選ぶ（Q-48。初期値は GHOST_OPT_IN_DEFAULT、仮値で ON。文言も仮）。
 * 名前は入れない（2026-12-01 ユーザー決定「今回は名前入力なし 動物を選んで登録」）。最初に選ばれているのは
 * そのプレイの動物（おまかせで遊んだときは実際に出た動物）で、変えてもよい。載せるかどうかは本人が選ぶ。同じ動物が何人いてもよい。
 *
 * 使い方：const reg = new RankingRegister(client, local, { onView }); 結果画面に reg.el を置き、
 * 結果画面を出すたびに reg.start({ spec, record, run, at })。結果画面を離れるとき reg.leave()。
 */

export interface RegisterContext {
  /** spec.animal がそのプレイの動物（おまかせは割り当て後の動物）。最初の選択に使う */
  spec: RunSpec;
  record: RunRecord;
  /** そのプレイを始めたときに client.takeRun() で受け取った整理券（なければ null） */
  run: Run | null;
  /** 端末の一覧に入れたときの時刻（LocalRanking.addPlay の at。登録できたら「登録済み」と動物を付ける） */
  at: number;
}

export interface RegisterHooks {
  /** ［ランキングを見る］：ランキング画面を開く（myId は直前に登録した記録） */
  onView(myId: number | null): void;
}

const INELIGIBLE: Record<IneligibleReason, string | null> = {
  dev: '開発者設定のプレイは、みんなのランキングに載りません',
  sameSeed: '同じコースの再挑戦は、みんなのランキングに載りません',
  quit: null,
  zero: null,
  setting: 'この設定のプレイは、みんなのランキングに載りません',
  noTicket: '通信できなかったため、このプレイはランキングに登録できません',
};

/**
 * 操作記録を送れるか。一度も左右を押さなかったプレイの記録は空文字 '' で、これも送れる（サーバーは終了まで再計算する）。
 * null は encodeLog が作れなかった記録（長すぎる・形が壊れている）だけ
 */
export function hasSubmittableLog(log: string | null): log is string {
  return typeof log === 'string';
}

/** 最初に選んでおく動物：そのプレイの動物（念のため、12種類にない値なら先頭の動物） */
export function initialAnimal(spec: Pick<RunSpec, 'animal'>): AnimalId {
  return isAnimalId(spec.animal) ? spec.animal : ANIMAL_IDS[0]!;
}

/** 矢印キーでの選択の移動（左右は1つ、上下は1行。端では反対側へ回る） */
export function moveAnimal(cur: AnimalId, key: string, cols: number): AnimalId {
  const n = ANIMAL_IDS.length;
  const i = Math.max(0, ANIMAL_IDS.indexOf(cur));
  const step = key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : key === 'ArrowUp' ? -cols : key === 'ArrowDown' ? cols : 0;
  return ANIMAL_IDS[(((i + step) % n) + n) % n]!;
}

export class RankingRegister {
  readonly el: HTMLElement;
  private client: RankingClient;
  private local: LocalRanking;
  private hooks: RegisterHooks;
  private ctx: RegisterContext | null = null;
  private gen = 0;
  private sending = false;
  private myId: number | null = null;
  private animal: AnimalId = ANIMAL_IDS[0]!;

  private msg: HTMLElement;
  private form: HTMLElement;
  private grid: HTMLElement;
  private chips = new Map<AnimalId, HTMLButtonElement>();
  private picked: HTMLElement;
  private ghost: HTMLInputElement;
  private err: HTMLElement;
  private btnSubmit: HTMLButtonElement;
  private btnSkip: HTMLButtonElement;
  private btnRetry: HTMLButtonElement;
  private btnView: HTMLButtonElement;

  constructor(client: RankingClient, local: LocalRanking, hooks: RegisterHooks) {
    ensureRankingStyles();
    this.client = client;
    this.local = local;
    this.hooks = hooks;
    this.msg = h('p', { class: 'rk-msg' });
    for (const id of ANIMAL_IDS) {
      this.chips.set(
        id,
        h(
          'button',
          { type: 'button', class: 'animal-chip rk-chip', role: 'radio', 'aria-checked': 'false', 'data-animal': id, 'aria-label': animalName(id), onclick: () => this.pick(id) },
          animalCard(id, 40, 40),
          h('small', {}, animalName(id)),
        ),
      );
    }
    this.grid = h('div', { class: 'animal-grid rk-animals', role: 'radiogroup', 'aria-label': '登録する動物' }, ...this.chips.values());
    this.picked = h('p', { class: 'rk-picked' });
    this.ghost = h('input', { type: 'checkbox', class: 'rk-ghost-box' });
    this.err = h('p', { class: 'rk-err', 'aria-live': 'polite' });
    this.btnSubmit = h('button', { class: 'btn primary', type: 'button', onclick: () => void this.submit() }, 'ランキングに登録');
    this.btnSkip = h('button', { class: 'btn ghost', type: 'button', onclick: () => this.skip() }, '登録しない');
    this.btnRetry = h('button', { class: 'btn small', type: 'button', onclick: () => this.ctx && void this.start(this.ctx) }, 'もう一度');
    this.btnView = h('button', { class: 'btn small', type: 'button', onclick: () => this.hooks.onView(this.myId) }, 'ランキングを見る');
    this.form = h(
      'div',
      { class: 'rk-form' },
      this.picked,
      this.grid,
      h('p', { class: 'rk-note' }, '名前は出ません。えらんだ動物がランキングに載ります'),
      h(
        'label',
        { class: 'rk-ghost' },
        this.ghost,
        h('span', {}, 'ゴーストとして みんなの対戦に出してよい', h('small', {}, 'あなたの操作が、ほかの人の対戦相手として走ります（動物と点数だけ）')),
      ),
      this.err,
      h('div', { class: 'rk-btns' }, this.btnSubmit, this.btnSkip),
    );
    this.el = h('section', { class: 'rk-reg', 'aria-label': 'ランキングに登録' }, this.msg, this.form, h('div', { class: 'rk-btns' }, this.btnRetry, this.btnView));
    // この欄のボタンで押した Enter・Space は、そのボタンだけに効かせる（結果画面の Enter＝もう一回 に流さない。src/app の onKey）。
    // 動物の選択は矢印キーでも動かせる
    this.el.addEventListener('keydown', (e) => {
      if (!(e.target instanceof HTMLButtonElement)) return;
      if (e.target.classList.contains('rk-chip') && e.key.startsWith('Arrow')) {
        e.preventDefault();
        e.stopPropagation();
        if (this.sending) return;
        const cols = getComputedStyle(this.grid).gridTemplateColumns.split(' ').filter(Boolean).length || 6;
        this.pick(moveAnimal(this.animal, e.key, cols));
        this.chips.get(this.animal)?.focus();
        return;
      }
      if (e.key === 'Enter' || e.key === ' ' || e.code === 'NumpadEnter') e.stopPropagation();
    });
    this.el.hidden = true;
  }

  /** ゴーストに出してよいか（確認用） */
  get ghostOk(): boolean {
    return this.ghost.checked;
  }

  /** 選んでいる動物（確認用） */
  get selected(): AnimalId {
    return this.animal;
  }

  private pick(id: AnimalId): void {
    if (this.sending) return;
    this.animal = id;
    for (const [k, b] of this.chips) {
      const on = k === id;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    }
    this.picked.textContent = `登録する どうぶつ：${animalName(id)}`;
    this.err.textContent = '';
  }

  /** 結果画面を出したとき */
  async start(ctx: RegisterContext): Promise<void> {
    const gen = ++this.gen;
    this.ctx = ctx;
    this.sending = false;
    this.myId = null;
    this.setButtons({});
    this.setDisabled(false);
    this.form.hidden = true;
    this.err.textContent = '';
    const score = ctx.record.summary.score;
    const el = rankingEligibility(ctx.spec, ctx.record.endReason, score, ctx.run?.seed ?? null);
    if (!this.client.enabled) {
      this.el.hidden = true;
      return;
    }
    if (!el.ok) {
      const text = INELIGIBLE[el.reason];
      this.el.hidden = text === null;
      if (text) this.say(text);
      return;
    }
    if (!hasSubmittableLog(ctx.record.log)) {
      this.el.hidden = false;
      this.say('このプレイは記録が長すぎるため登録できません');
      return;
    }
    this.el.hidden = false;
    this.say('ランキングを確認中…');
    const entries = await this.client.fetchRanking();
    if (gen !== this.gen) return;
    if (!entries) {
      this.say('ランキングに接続できませんでした');
      this.setButtons({ retry: true });
      return;
    }
    const rank = qualifyRank(entries, score);
    if (rank === null) {
      const last = entries[RANKING_LIMITS.rankingSize - 1]!;
      this.say(`${RANKING_LIMITS.rankingSize}位まで あと ${(last.score - score + 1).toLocaleString('ja-JP')} 点`);
      this.setButtons({ view: true });
      return;
    }
    this.say(`ランキング ${rank}位に入ります！`, true);
    this.pick(initialAnimal(ctx.spec));
    this.ghost.checked = GHOST_OPT_IN_DEFAULT;
    this.form.hidden = false;
  }

  /** もう一回・タイトルへ移ったとき（そのプレイは後から登録できない） */
  leave(): void {
    this.gen++;
    this.ctx = null;
    this.sending = false;
    this.el.hidden = true;
  }

  private skip(): void {
    if (this.sending) return;
    this.ctx = null;
    this.form.hidden = true;
    this.say('登録しませんでした');
    this.setButtons({ view: true });
  }

  private async submit(): Promise<void> {
    const ctx = this.ctx;
    if (!ctx || !ctx.run || !hasSubmittableLog(ctx.record.log) || this.sending || this.form.hidden) return;
    const el = rankingEligibility(ctx.spec, ctx.record.endReason, ctx.record.summary.score, ctx.run.seed);
    if (!el.ok) return;
    const animal = this.animal;
    const ghostOk = this.ghost.checked;
    const gen = this.gen;
    this.sending = true;
    this.setDisabled(true);
    this.err.textContent = '登録中…';
    const r = await this.client.submit({ token: ctx.run.token, animal, log: ctx.record.log, score: ctx.record.summary.score, ghostOk });
    if (gen !== this.gen) return;
    this.sending = false;
    this.setDisabled(false);
    this.err.textContent = '';
    if (r.ok) {
      this.local.markSubmitted(ctx.spec.bestKey, ctx.at, animal);
      this.myId = r.res.id;
      this.ctx = null;
      this.form.hidden = true;
      const size = RANKING_LIMITS.rankingSize;
      const who = animalName(animal);
      this.say(r.res.rank <= size ? `${who}で ${r.res.rank}位 に登録しました！` : `${who}で ${r.res.rank}位 で登録しました（${size}位より下のため表には出ません）`, r.res.rank <= size);
      this.setButtons({ view: true });
      return;
    }
    switch (r.error) {
      case 'animal':
        this.err.textContent = '動物をえらび直してください';
        break;
      case 'rate':
        this.err.textContent = '時間をおいて、もう一度お試しください';
        break;
      case 'network':
      case 'server':
        this.err.textContent = '通信できませんでした。もう一度お試しください';
        break;
      case 'version':
        this.end('ゲームが更新されました。ページを再読み込みしてください');
        break;
      case 'duplicate':
        this.end('このプレイは登録済みです');
        break;
      default:
        this.end('登録できませんでした');
    }
  }

  private end(text: string): void {
    this.ctx = null;
    this.form.hidden = true;
    this.say(text);
    this.setButtons({ view: true });
  }

  private say(text: string, good = false): void {
    this.msg.textContent = text;
    this.msg.classList.toggle('good', good);
  }

  private setButtons(o: { retry?: boolean; view?: boolean }): void {
    this.btnRetry.hidden = !o.retry;
    this.btnView.hidden = !o.view;
  }

  private setDisabled(on: boolean): void {
    for (const b of this.chips.values()) b.disabled = on;
    this.ghost.disabled = on;
    this.btnSubmit.disabled = on;
    this.btnSkip.disabled = on;
  }
}
