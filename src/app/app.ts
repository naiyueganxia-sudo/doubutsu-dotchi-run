import { createBgm, speedRatio } from '../audio/bgm.ts';
import { Sfx } from '../audio/sfx.ts';
import type { GameEvent } from '../core/game.ts';
import { defaultConfig } from '../core/config.ts';
import type { CourseGenerator } from '../course/index.ts';
import { bindInput } from '../input/bind.ts';
import type { LaneCommand } from '../input/map.ts';
import { resolveAnimal, type AnimalId } from '../render/animals.ts';
import { spacedView } from '../render/projection.ts';
import { DOOR_COLORS, Renderer, type GateMark, type Scene } from '../render/renderer.ts';
import { renderDev } from '../ui/dev.ts';
import { byId, h, toast } from '../ui/dom.ts';
import { Hud } from '../ui/hud.ts';
import { canRetrySame, renderResult } from '../ui/result.ts';
import { renderTitle } from '../ui/title.ts';
import { RankingClient, type Run } from '../net/rankingClient.ts';
import { LocalRanking } from '../ui/rankingLocal.ts';
import { RankingRegister } from '../ui/rankingRegister.ts';
import { renderRankingScreen, type RankingTab } from '../ui/rankingScreen.ts';
import { PlaySession } from './play.ts';
import { VersusSession, buildVersus, leadGatesLeft, playerName, rankLabel, ranksFinal, spectateTarget, versusRuleConfig, withTag, type RivalEvent, type VersusLike } from './versusPlay.ts';
import type { VersusEntry } from '../core/versus.ts';
import { RANK_NOTE, RivalStrip, SpectateBar, renderVersusResult } from '../ui/versus.ts';
import { ghostSeats, ghostSummary } from './ghostPlay.ts';
import { OnlinePlay } from './onlinePlay.ts';
import { OnlineClient } from '../online/client.ts';
import { ERROR_TEXT, type Role } from '../online/protocol.ts';
import type { OnlineVersusSession } from '../online/session.ts';
import { KEEP_OPEN_NOTE, renderLobby, renderOnlineEntry } from '../ui/online.ts';
import { LocalMatchQueue, OnlineRankQueue, type LocalQueueOptions, type QueueStatus, type RankQueue } from './rankMatch.ts';
import { defaultOnlineConfig, type DevPrefs } from '../online/config.ts';
import type { PlayerView } from '../core/versus.ts';
import { renderMatchError, renderMatchWait } from '../ui/rankMatch.ts';
import { turnstileToken } from '../ui/turnstile.ts';
import { OFFICIAL_BEST_KEY, countsForBest, describeCourseError, lookOf, makeRecord, makeSpec, prepareRun, respec, type RunRecord, type RunSpec } from './run.ts';
import type { PlaytestRecord } from '../core/playtest.ts';
import { showDevEntry } from './devEntry.ts';
import { PlaytestLog, emptySurvey, inputKind, playtestFileName, type PlaytestSurvey } from './playtestLog.ts';
import { AutoQuality, FrameStats, fixedQuality, qualitySpec, type QualityLevel } from './perf.ts';
import { genreSwitchesOften } from '../render/palette.ts';
import { RANK_MATCH_PLAYERS, clearRecords, loadRecords, loadSettings, saveRecords, saveSettings, type Records, type Settings } from './settings.ts';
import { ACCURACY_MIN_SAMPLES, accuracyFor, accuracyText, addAnswer, clearStats, emptyStats, loadStats, saveStats, type AccuracyStats } from './stats.ts';

/**
 * 画面遷移とループ。
 * タイトル → カウントダウン → プレイ（⇄ 一時停止 → 再開カウントダウン）→ 終了演出 → 結果
 * 演出・効果音は実時間で動き、判定・進行には影響しない。
 */
type State = 'title' | 'dev' | 'ranking' | 'online' | 'match' | 'countdown' | 'play' | 'paused' | 'resuming' | 'ending' | 'result';

/**
 * ランクマッチの待ち時間・ゴーストの見せ方はサーバーの値が正（とりまとめ決定 2026-12-01）。
 * 通信がつながらないときの端末だけのランクマッチも、同じ値（オンライン担当の src/online/config.ts の既定 rankedWaitMs・rankedBotDisplay）を使う
 */
const ONLINE_DEFAULTS = defaultOnlineConfig();

/** 通信がつながらないときの案内（「サーバー」「オンライン」とは書かない） */
const NET_ERROR_TEXT = '通信がつながりませんでした。しばらくしてから、もう一度ためしてね';

/** 開始前の「READY?」の長さ（ms、ゲーム時刻は 0 のまま） */
const READY_MS = 700;
/** 終了演出の長さ（ms） */
const ENDING_MS = 1700;
/** 観戦席の「待機中です」の打ち切りの余裕（ms。遅らせた様子が届かないときに待ち続けないため） */
const WATCH_WAIT_GRACE_MS = 2500;
/** 観戦席の待機中の文言（仮。2026-12-02 ユーザー「10秒は待機中ですって表示する感じで」） */
const WATCH_WAIT_TEXT = '待機中です';
/** 通信の対戦で、ゲートが届くのを待つ・つなぎ直すあいだの案内（仮。つながらないときなので「通信」と書く） */
const NET_WAIT_TEXT = 'ちょっと待ってね';
const NET_WAIT_SUB = '通信をつなぎ直しています…';
/**
 * ランクマッチで、この端末だけの待ち行列に切り替えずに理由を出して止めるエラー（docs/online-design.md 16.8）。
 * ほかのタブで並んでいる・Turnstile が通らない・回数が多すぎる・券が古い・版が古い。それ以外（つながらない等）は端末だけで遊ぶ
 */
const RANK_STOP_ERRORS: readonly string[] = ['otherTab', 'human', 'tooMany', 'ticket', 'version'];

export class App {
  settings: Settings = loadSettings();
  records: Records = loadRecords();
  /** 自分の正解率の集計（通常プレイだけ足す。ラン中はメモリ上で足し、ランを離れるときに保存） */
  stats: AccuracyStats = loadStats();
  private statsDirty = false;
  readonly renderer: Renderer;
  readonly sfx = new Sfx();
  /** BGM（BGM 担当の src/audio/bgm.ts）。AudioContext は効果音と共有する（unlock 後に使える） */
  readonly bgm = createBgm(() => this.sfx.audioContext);
  readonly hud = new Hud();
  /**
   * みんなのランキング（ランキング担当の src/net・src/ui/ranking*）。通信先は VITE_RANKING_API（空なら「この端末」だけ）。
   * 開発時だけ ?rankingApi=http://127.0.0.1:8789 で手元の模擬サーバーにつなげる（確認用）
   */
  readonly rank = new RankingClient(import.meta.env.DEV && new URLSearchParams(location.search).get('rankingApi') ? { base: new URLSearchParams(location.search).get('rankingApi')! } : {});
  readonly localRank = new LocalRanking();
  readonly reg: RankingRegister;
  /** このプレイの整理券（通常プレイの新しいコースで始めたときだけ。結果画面を離れたら捨てる） */
  private run: Run | null = null;
  /** ランキング画面の「もどる」の行き先 */
  private rankingBack: 'title' | 'result' = 'title';

  private state: State = 'title';
  private spec: RunSpec | null = null;
  private session: PlaySession | VersusLike | null = null;
  /** 対戦のとき（CPU 対戦の VersusSession・プライベートルームの OnlinePlay。ソロなら null）。結果画面のあいだも残す（もう一度に使う） */
  private vs: VersusLike | null = null;
  /**
   * プライベートルーム（オンライン担当の OnlineClient）。通信先は VITE_ONLINE_API（空ならタイトルに入口を出さない）。
   * 部屋に入っているあいだだけ持つ（タイトルにもどると部屋を出る）
   */
  private readonly onlineBase = (
    // 開発時だけ：?online=URL で対戦の通信先を差し替える（確認用。別のポートのサーバー・つながらない場所で試す）
    (import.meta.env.DEV ? new URLSearchParams(location.search).get('online') : null) ??
    (import.meta.env.VITE_ONLINE_API as string | undefined) ??
    ''
  ).trim();
  private online: OnlineClient | null = null;
  private onlineOff: (() => void)[] = [];
  private onlineErr: string | null = null;
  private onlineBusy = false;
  private onlineCode = '';
  /** プライベートルームに入るときの 走る／観戦（入口の選択。入ったあとは client.role が正） */
  private onlineRole: Role = 'play';
  /** 走るで入ろうとして対戦中だった合言葉（入口に「観戦席で入る」を出す） */
  private watchOffer: string | null = null;
  /** 対戦の準備（ゴーストの記録の取得）の番号。タイトルにもどる・次の準備で古い準備を捨てる */
  private prepToken = 0;
  /** 前回の CPU 対戦のゴーストの内訳（開発者画面に出す） */
  private ghostInfo = '';
  /**
   * 対戦の種類：dev＝開発者画面の CPU 対戦（止められる・観戦をとばせる）／private＝プライベートルーム／rank＝ランクマッチ。
   * private・rank は止められず、観戦もとばせない（rank は仮の待ち行列のあいだ VersusSession で走るが、見た目と操作はオンラインにそろえる）
   */
  private vsKind: 'dev' | 'private' | 'rank' | null = null;
  /** ランクマッチの待ち行列（待ち画面のあいだだけ） */
  private queue: RankQueue | null = null;
  private matchUpdate: ((st: QueueStatus) => void) | null = null;
  /** 観戦で見ている相手の席（自分が脱落する前は null） */
  private spect: number | null = null;
  private readonly spectMarks = new Map<number, GateMark>();
  /**
   * 観戦で、相手ごとに最後に分かっている横位置。laneX が null のとき（通信の設定 laneShowOut 'none'・レーンがまだ届かない）は真ん中へ戻さず、これを使い続ける。
   * 一度も分からなければ最初のレーン（cfg.initialLane）。対戦ごとに空にする
   */
  private readonly spectX = new Map<number, number>();
  /** 相手の脱落を見せた席（脱落の知らせ・観戦の切り替えは view(t)＝遅らせた観戦の画面にそろえる。docs/online-design.md 14.6） */
  private readonly outShown = new Set<number>();
  /** 遅らせた観戦の途中で対戦が終わった：遅れが追いつく（v.lagging が終わる）か「結果へ」を押すまで結果へ移らない */
  private endPending = false;
  /** 観戦席の画面を開いた時刻（performance.now。待機中の最短の長さに使う） */
  private watchSince = 0;
  /** 最後の1人になった自分への「前の人を越えたら1位」のお知らせを出したか（対戦ごとに1回） */
  private leadShown = false;
  private readonly rivals = new RivalStrip(byId('hud-rivals'));
  private readonly spectBar: SpectateBar;
  private course: CourseGenerator | null = null;
  private marks = new Map<number, GateMark>();
  private lastReal = performance.now();
  /** 性能（Phase 4）：直近のフレーム（性能の表示用）・このプレイのフレーム・自動の画質 */
  private readonly frames = new FrameStats();
  private readonly runFrames = new FrameStats();
  private readonly autoQ = new AutoQuality();
  private perfHud: HTMLElement | null = null;
  /** 試遊の記録（Phase 5。端末に保存し、開発者画面から書き出す。サーバーへは送らない） */
  readonly playtestLog = new PlaytestLog(
    (() => {
      try {
        return globalThis.localStorage ?? null;
      } catch {
        return null;
      }
    })(),
  );
  /** ページを開いてから何回目のプレイか（ひとり・対戦どちらも数える）・前のプレイが終わった時刻・結果画面の「もう一度」から始めたか・このプレイで使った操作 */
  private playIndex = 0;
  private lastEndAt: number | null = null;
  private nextRetry = false;
  private runSession: { index: number; sinceLastEndMs: number | null; retry: boolean } = { index: 1, sinceLastEndMs: null, retry: false };
  private readonly runInputs = new Set<'touch' | 'keyboard' | 'mouse'>();
  /** 直近 0.5 秒の処理の時間（tick＋描画）の合計と数（性能の表示用） */
  private workSum = 0;
  private workN = 0;
  private perfShownAt = 0;
  private phaseStart = 0;
  private pausedFromCountdown = false;
  private titleError: { title: string; messages: string[] } | null = null;
  /** 前回のプレイの動物（おまかせのときのタイトル背景用。最初は見た目用の乱数で選ぶ） */
  private lastAnimal: AnimalId = resolveAnimal('omakase');
  private lean = 0;
  /** ミス後の停止で最後に出した数字（音を鳴らす判定用。0 = 停止していない） */
  private stopCount = 0;
  private hurtUntil = 0;
  private joyStart = -1e9;
  private countdownText = '';
  private awayOnline = false;

  private readonly elTitle = byId('scr-title');
  private readonly elPause = byId('scr-pause');
  private readonly elResult = byId('scr-result');
  private readonly elDev = byId('scr-dev');
  private readonly elRanking = byId('scr-ranking');
  private readonly elOnline = byId('scr-online');
  private readonly elMatch = byId('scr-match');
  private readonly elPauseBtn = byId('btn-pause');
  private readonly elCountdown = byId('countdown');
  private readonly elLaneBtns = byId('lane-btns');
  private readonly elHud = byId('hud');

  constructor() {
    this.renderer = new Renderer(byId<HTMLCanvasElement>('game'));
    this.spectBar = new SpectateBar(byId('spectate'), {
      onPrev: () => this.switchSpectate(-1),
      onNext: () => this.switchSpectate(1),
      onSkip: () => this.skipSpectate(),
    });
    this.reg = new RankingRegister(this.rank, this.localRank, { onView: (myId) => this.showRanking('all', myId, 'result') });
    this.applySettings();

    bindInput(
      {
        mode: () => this.settings.inputMode,
        swipeMinPx: () => (this.settings.dev.enabled ? this.settings.dev.app.swipeMinPx : 28),
        onLane: (c) => this.onLane(c),
        onKey: (code) => this.onKey(code),
      },
      { stage: byId('stage'), btnL: byId('btn-L'), btnR: byId('btn-R') },
    );
    byId('btn-pause').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.pause('manual');
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        this.pause('hidden');
        if (this.vs?.online && (this.state === 'play' || this.state === 'countdown')) this.awayOnline = true;
        // タイトル・開発者画面の曲も止める（プレイ中は pause() で止まる）
        if (this.titleLike()) this.bgm.pause();
      } else if (this.titleLike()) this.titleBgm();
      else if (this.awayOnline) {
        // オンラインは止まらない（O-13）：もどったときに短く知らせる
        this.awayOnline = false;
        if (this.vs?.online && this.state === 'play') this.hud.toast('画面を離れていました', '対戦は止まらずに進みます', '#ffb3c6');
      }
    });
    // タイトル曲：ページを開いただけでは鳴らせない（自動再生の制限）ので、最初の操作で音を準備して流す
    const firstTouch = () => {
      if (!this.titleLike()) return;
      this.sfx.unlock();
      this.titleBgm();
    };
    window.addEventListener('pointerdown', firstTouch, true);
    window.addEventListener('keydown', firstTouch, true);
    // 試遊の記録の device.input（このプレイで使った操作の種類だけ。中身は持たない）
    const playing = () => this.state === 'play' || this.state === 'countdown' || this.state === 'resuming';
    window.addEventListener('pointerdown', (e) => playing() && this.runInputs.add(e.pointerType === 'mouse' ? 'mouse' : 'touch'), true);
    window.addEventListener('keydown', () => playing() && this.runInputs.add('keyboard'), true);
    window.addEventListener('pagehide', () => this.pause('hidden'));
    window.addEventListener('resize', () => this.relayout());

    // 開発時だけ：ブラウザでの確認用（BGM の状態・背景の切り替えを見る）
    if (import.meta.env.DEV) Object.assign(window as object, { __app: this });
    if (new URLSearchParams(location.search).get('dev') === '1') this.openDev();
    else this.showTitle();
    requestAnimationFrame(this.loop);
  }

  // ---- 設定 ----

  private applySettings(): void {
    this.sfx.enabled = this.settings.sound;
    // BGM は「音：ON/OFF」に従う（開発者画面の BGM ON/OFF・音量は試聴用）
    this.bgm.setMuted(!this.settings.sound || !this.settings.bgmOn);
    this.bgm.setVolume(this.settings.bgmVolume);
    this.renderer.fx.reduced = this.settings.reducedFx;
    // 演出軽減：背景の動き（雲・草の揺れ・空の生き物）を止め、ジャンルの色の切り替えもゆっくりにする（ユーザー決定 2026-12-10）
    this.renderer.reducedMotion = this.settings.reducedFx;
    this.renderer.palette.tauMs = this.settings.reducedFx ? 2500 : 900;
    this.sfx.volume = this.settings.sfxVolume;
    this.elLaneBtns.classList.toggle('large', this.settings.buttonSize === 'large');
    this.applyQuality();
    this.showPerfHud(this.settings.perf.hud);
  }

  /** 画質：自動なら今の段（下げたぶん）、固定ならその段 */
  private qualityLevel(): QualityLevel {
    const q = this.settings.perf.quality;
    return q === 'auto' ? this.autoQ.level : fixedQuality(q);
  }

  private applyQuality(): void {
    this.renderer.setQuality(qualitySpec(this.qualityLevel()));
  }

  /** 性能の表示（開発者画面で ON。画面の左下の小さな文字。操作は受けない） */
  private showPerfHud(on: boolean): void {
    if (!on) {
      this.perfHud?.remove();
      this.perfHud = null;
      return;
    }
    if (!this.perfHud) {
      this.perfHud = h('div', { class: 'perf-hud', id: 'perf-hud', 'aria-hidden': 'true' }, '—');
      document.body.append(this.perfHud);
    }
  }

  /**
   * 1フレームを数える（プレイ中で画面が見えているときだけ）。自動の画質はここで下げる。
   * 性能の表示は 0.5 秒ごとに書き換える（直近 0.5 秒の値と、このプレイの遅い5%）
   */
  private measureFrame(now: number, dt: number, work: number): void {
    const playing = this.state === 'play' && document.visibilityState === 'visible';
    if (playing) {
      this.frames.push(dt);
      this.runFrames.push(dt);
      this.workSum += work;
      this.workN += 1;
      if (this.settings.perf.quality === 'auto' && this.autoQ.push(dt, work, this.settings.perf)) {
        this.applyQuality();
        if (this.settings.perf.hud) toast(`画質を下げました（${['低', '中', '高'][this.autoQ.level]}）`, 1500);
      }
    }
    if (!this.perfHud || now - this.perfShownAt < 500) return;
    this.perfShownAt = now;
    const a = this.frames.summary();
    const r = this.runFrames.summary();
    const q = ['低', '中', '高'][this.qualityLevel()];
    this.perfHud.textContent =
      a.frames === 0
        ? `— fps（プレイ中だけ測る）画質 ${q}${this.settings.perf.quality === 'auto' ? '（自動）' : ''} ×${this.renderer.pixelRatio.toFixed(1)}`
        : `${a.fps.toFixed(0)} fps ${a.avgMs.toFixed(1)}ms（処理 ${(this.workSum / Math.max(1, this.workN)).toFixed(1)}ms）遅い5% ${a.p95Ms}ms ｜ このプレイ 遅い5% ${r.p95Ms}ms・33ms超 ${(r.slowRate * 100).toFixed(1)}% ｜ 画質 ${q}${this.settings.perf.quality === 'auto' ? '（自動）' : ''} ×${this.renderer.pixelRatio.toFixed(1)}`;
    this.frames.reset();
    this.workSum = 0;
    this.workN = 0;
  }

  /** 振動（Android の Chrome など、対応する端末だけ。iPhone の Safari は何もしない）。設定 OFF・観戦中は鳴らさない */
  private buzz(ms: number | number[]): void {
    if (!this.settings.vibrate) return;
    try {
      globalThis.navigator?.vibrate?.(ms);
    } catch {
      /* 使えない端末 */
    }
  }

  /** ジャンルがすぐ切り替わるコースでは背景の色を変えない（ユーザー決定 2026-12-10。開発者画面 bgSwitch） */
  private keepBackground(courseCfg: { genres: { policy: { mode: string; every?: number }; options: readonly unknown[] } }): void {
    const b = this.settings.bgSwitch;
    this.renderer.palette.keep = b.mode === 'keep' && genreSwitchesOften(courseCfg.genres.policy, courseCfg.genres.options.length, b.every);
  }

  private saveSettings(): void {
    saveSettings(this.settings);
    this.applySettings();
  }

  private flushStats(): void {
    if (!this.statsDirty) return;
    this.statsDirty = false;
    saveStats(this.stats);
  }

  private accMinSamples(): number {
    return this.spec?.category === 'dev' ? this.settings.dev.app.accuracyMinSamples : ACCURACY_MIN_SAMPLES;
  }

  /** 組み合わせの正解率の文字（表示する場所が OFF なら null） */
  private accLabel(place: 'question' | 'after' | 'result', pairKey: string): string | null {
    if (!this.settings.accuracy[place]) return null;
    return accuracyText(accuracyFor(this.stats, pairKey, this.accMinSamples()));
  }

  private clearAllRecords(): void {
    clearRecords();
    clearStats();
    this.localRank.clear();
    this.records = loadRecords();
    this.stats = emptyStats();
    this.statsDirty = false;
  }

  private insets(): { top: number; bottom: number } {
    const top = this.elHud.hidden ? 16 : this.elHud.getBoundingClientRect().bottom + 4;
    // 下端：◀ ▶ ボタン、または観戦のバー（見ている動物がバーに隠れないように）の上
    const low = !this.spectBar.el.hidden ? this.spectBar.el : !this.elLaneBtns.hidden ? this.elLaneBtns : null;
    const bottom = low ? window.innerHeight - low.getBoundingClientRect().top + 6 : 10;
    return { top, bottom };
  }

  private relayout(): void {
    const view = this.spec?.cfg.view ?? defaultConfig().view;
    // 扉の見た目の距離・選択肢の板の高さ・扉の高さと幅・選択肢の文字（描画だけ）。プレイ中・結果はそのプレイの値、タイトル（spec なし）では今の設定
    // タイトル（spec なし）では、通常プレイと同じ見た目（開発者設定 ON のときは開発者画面の値）
    const look = this.spec ?? lookOf(this.settings);
    this.renderer.setView({ ...spacedView(view, look.gateSpacing), doorScale: look.gateHeight, doorTall: look.gateTall > 0 && look.choicePos === 'top' ? look.gateTallTop : look.gateTall, choiceTop: look.choicePos === 'top', doorWidth: look.gateWidth, choiceScale: look.choiceSize, wall: look.gateFrame === 'frame', windowSize: look.gateWindow, wallAlpha: look.gateWallAlpha, postWidth: look.gatePost, doorAlpha: look.gateDoorAlpha }, this.insets());
  }

  // ---- 画面 ----

  private hideScreens(): void {
    for (const el of [this.elTitle, this.elPause, this.elResult, this.elDev, this.elRanking, this.elOnline, this.elMatch]) el.hidden = true;
  }

  /** タイトル・結果の背景で走る動物（希望があればそれ、おまかせなら前回の動物） */
  private bgAnimal(): AnimalId {
    return this.settings.animal === 'omakase' ? this.lastAnimal : this.settings.animal;
  }

  /**
   * タイトル（と開発者画面）の曲。音の準備（unlock）ができていれば流す。まだなら最初の操作で流す。
   * すでにタイトル曲なら続ける（一時停止中なら再開）
   */
  /** タイトル曲を流す画面（タイトル・開発者画面・タイトルから開いたランキング画面） */
  private titleLike(): boolean {
    return this.state === 'title' || this.state === 'dev' || this.state === 'online' || this.state === 'match' || (this.state === 'ranking' && this.rankingBack === 'title');
  }

  private titleBgm(): void {
    if (!this.titleLike()) return;
    if (document.visibilityState === 'hidden') return;
    const st = this.bgm.status();
    if (st.mode === 'title' && st.state === 'playing') return;
    if (st.mode === 'title' && st.state === 'paused') return this.bgm.resume();
    if (!this.sfx.audioContext) return;
    this.bgm.start('title');
  }

  private showTitle(): void {
    this.flushStats();
    this.leaveResult();
    this.leaveOnline();
    this.leaveQueue();
    this.prepToken += 1;
    this.state = 'title';
    this.renderer.palette.keep = false;
    this.vsKind = null;
    this.elHud.classList.remove('watching');
    this.session = null;
    this.spec = null;
    this.vs = null;
    this.spect = null;
    this.rivals.hide();
    this.spectBar.hide();
    this.hideScreens();
    this.hud.show(false);
    this.elLaneBtns.hidden = true;
    this.elCountdown.hidden = true;
    this.relayout();
    renderTitle(this.elTitle, {
      settings: this.settings,
      records: this.records,
      error: this.titleError,
      onChange: () => {
        this.sfx.unlock();
        this.sfx.click();
        this.titleError = null;
        this.saveSettings();
        this.showTitle();
      },
      onStart: () => this.startMode(),
      onDev: () => this.openDev(),
      onRanking: () => this.showRanking('all', null, 'title'),
      onOnline: this.onlineBase ? () => this.openOnline() : null,
      // ランクマッチ：マッチングの通信が届くまでは、この端末だけで待つ仮の待ち行列（いつも出す）
      onRank: () => this.openRankMatch(),
      // 開発者画面への入口（Q-30、2026-12-11）：開発中はいつも出す。公開用のビルドでは ?dev=1 で開いたときだけ（src/app/devEntry.ts）
      showDev: showDevEntry({ prod: import.meta.env.PROD, search: location.search }),
      onClearRecords: () => {
        this.clearAllRecords();
        toast('記録をすべて消しました');
        this.showTitle();
      },
    });
    this.elTitle.hidden = false;
    // 次のプレイ用の整理券を先に取っておく（プレイ中は通信しない）
    void this.rank.prefetchRun();
    // プレイの途中・結果画面から戻ったときはタイトル曲に切り替える
    this.titleBgm();
  }

  private openDev(): void {
    this.state = 'dev';
    this.hideScreens();
    this.hud.show(false);
    this.elLaneBtns.hidden = true;
    renderDev(this.elDev, {
      settings: this.settings,
      screen: () => {
        const top = 92; // HUD の高さの目安
        const bottom = this.settings.inputMode === 'buttons' ? (this.settings.buttonSize === 'large' ? 128 : 96) : 10;
        return { W: window.innerWidth, H: window.innerHeight, top, bottom };
      },
      onChange: () => this.saveSettings(),
      onClose: () => {
        this.titleError = null;
        this.showTitle();
      },
      // CPU 対戦（通常の画面からは外した。将来のオンライン対戦の bot 補充の確認用）
      onVersus: (players) => void this.startCpuVersus(players),
      ghostInfo: () => this.ghostInfo,
      bgmStatus: () => {
        const b = this.bgm.status();
        const name = { stopped: '止まっている', playing: '再生中', paused: '一時停止', fading: 'フェードアウト中' }[b.state];
        return `今の BGM：${name}・${b.mode === 'title' ? 'タイトル曲' : 'プレイ曲'}・${Math.round(b.bpm)} bpm（目標 ${Math.round(b.targetBpm)}）・強さ ${b.intensity.toFixed(2)}${b.ducked ? '・こもり中' : ''}${b.muted ? '・ミュート' : ''}・音量 ${b.volume.toFixed(2)}${this.sfx.audioContext ? '' : '（まだ音の準備前：画面のどこかを押すと鳴ります）'}`;
      },
      playtest: {
        info: () => this.playtestLog.info(),
        exportFile: () => this.exportPlaytest(),
        clear: () => this.playtestLog.clear(),
      },
      // BGM 担当の試聴パネル（開発時だけ。本番のビルドには入れない）。ゲームの BGM とは別の BGM を作るので、ゲームの BGM は止めておく
      bgmPreview: import.meta.env.DEV
        ? () => {
            this.bgm.stop(200);
            void import('../audio/bgmPreview.ts').then((m) => m.bgmPreview({ volume: this.settings.bgmVolume }));
          }
        : undefined,
    });
    this.elDev.hidden = false;
    this.elDev.scrollTop = 0;
  }

  /**
   * ランキング画面。タイトル（［ランキング］）と結果画面（［ランキングを見る］）から開く。もどると元の画面へ。
   * 結果画面から開いたときは結果画面の中身（登録欄を含む）をそのまま残しておく
   */
  private showRanking(tab: RankingTab, myId: number | null, from: 'title' | 'result'): void {
    this.rankingBack = from;
    this.state = 'ranking';
    for (const el of [this.elTitle, this.elResult]) el.hidden = true;
    renderRankingScreen(this.elRanking, {
      client: this.rank,
      local: this.localRank,
      getBest: () => this.records.best[OFFICIAL_BEST_KEY] ?? 0,
      tab,
      myId,
      onBack: () => this.closeRanking(),
    });
    this.elRanking.hidden = false;
    this.elRanking.scrollTop = 0;
  }

  private closeRanking(): void {
    if (this.state !== 'ranking') return;
    this.elRanking.hidden = true;
    if (this.rankingBack === 'result' && this.spec) {
      this.state = 'result';
      this.elResult.hidden = false;
      return;
    }
    this.showTitle();
  }

  /** 結果画面を離れる（もう一度・同じコース・タイトル）。そのプレイは後から登録できない */
  private leaveResult(): void {
    this.reg.leave();
    this.run = null;
  }

  private showPause(): void {
    this.elPause.replaceChildren(
      h('h2', {}, '一時停止'),
      h('p', { class: 'note', style: 'color:#ddd;text-align:center' }, '問題は再開まで見えません'),
      h('button', { type: 'button', class: 'btn primary', id: 'btn-resume', onclick: () => this.resume() }, '再開'),
      h(
        'button',
        {
          type: 'button',
          class: 'btn',
          onclick: () => {
            this.settings.sound = !this.settings.sound;
            this.saveSettings();
            this.showPause();
          },
        },
        `音：${this.settings.sound ? 'ON' : 'OFF'}`,
      ),
      h('button', { type: 'button', class: 'btn', onclick: () => this.finish('quit') }, 'やめて結果を見る'),
      h('button', { type: 'button', class: 'btn small', onclick: () => this.showTitle() }, 'タイトルへ'),
      h('p', { class: 'note', style: 'color:#ddd;text-align:center' }, 'Space / Esc で再開'),
    );
    this.elPause.hidden = false;
    void this.rank.prefetchRun();
  }

  // ---- プライベートルーム（ともだちと） ----

  /** 希望の動物（おまかせなら null） */
  private wishAnimal(): AnimalId | null {
    return this.settings.animal === 'omakase' ? null : this.settings.animal;
  }

  /** 部屋に入る前に新しい接続を用意する（前の接続は捨てる） */
  private newOnlineClient(): OnlineClient {
    this.leaveOnline();
    // Turnstile（人か機械かの確認。16.8④）：ランクマッチの受付につなぐたびに呼ばれる。開発者画面で turnstile 'off' なら出さない
    const human = (): Promise<string | null> =>
      this.onlineDevPrefs()?.turnstile === 'off' ? Promise.resolve(null) : turnstileToken(c.cfg.turnstileSiteKey, () => document.getElementById('match-human'));
    const c: OnlineClient = new OnlineClient({ base: this.onlineBase, dev: this.onlineClientDev(), human });
    this.onlineOff = [
      c.on('room', (r) => {
        this.onlineBusy = false;
        if (this.state === 'online') {
          this.onlineErr = null;
          this.renderOnline();
        } else if (c.mode === 'private' && this.vs?.online && r.state === 'lobby' && (this.state === 'result' || this.state === 'ending')) {
          // ホストが「もう一度」：みんなで待合室へ
          this.onlineErr = null;
          this.showOnline();
        } else if (this.vs?.online && this.state === 'result') this.renderVersusResultScreen(false); // ホストが変わったときなど
      }),
      c.on('start', (session) => this.startOnline(c, session)),
      // ランクマッチ：伏せていた席の中身が届いた（結果の直前）。結果画面を出していれば描き直す
      c.on('reveal', () => {
        if (this.vs?.online && this.state === 'result') this.renderVersusResultScreen(false);
      }),
      c.on('error', (code, msg) => {
        // 通信しているかを意識させない表記（ユーザー決定 2026-12-01「オンライン対戦とはせず対戦とだけ」）。つながらないときだけ「通信」と書く
        const text = code === 'network' ? NET_ERROR_TEXT : (ERROR_TEXT[code] ?? msg);
        if (this.state === 'match' && c.mode === 'ranked') {
          // 並べない理由がはっきりしている（ほかのタブ・確認が通らない・回数が多すぎる・券・版）：端末だけに切り替えず、理由を出して止める
          if (RANK_STOP_ERRORS.includes(code)) {
            this.rankMatchError(text);
            return;
          }
          // ランクマッチの待ち中につながらない：この端末だけで遊ぶ（つながっていないことは待ち画面に出す）
          toast(text, 3000);
          this.openRankMatch(true);
          return;
        }
        this.onlineBusy = false;
        this.onlineErr = text;
        // 走るで入ろうとしたら対戦中だった：観戦席としてなら入れる（入口に「観戦席で入る」を出す）。
        // 途中から見るをホストが許していなければ watchLate、締め切りなら locked：どちらも文を出してボタンは消す（途中から見るはスタート前にだけ変えられる。ユーザー決定 2026-12-08）
        if (code === 'playing' && c.mode === 'private' && c.code) this.watchOffer = c.code;
        if (code === 'locked' || code === 'watchLate') this.watchOffer = null;
        if (this.state === 'online') this.renderOnline();
        else toast(text, 3000);
      }),
      c.on('status', () => {
        if (this.state === 'online') this.renderOnline();
      }),
    ];
    this.online = c;
    if (import.meta.env.DEV) Object.assign(window as object, { __online: c });
    return c;
  }

  /** 部屋を出る（タイトルにもどるとき） */
  private leaveOnline(): void {
    for (const off of this.onlineOff) off();
    this.onlineOff = [];
    if (this.online) this.online.leave();
    this.online = null;
    this.onlineBusy = false;
  }

  /** タイトルの「ともだちと」 */
  private openOnline(): void {
    this.sfx.unlock();
    this.onlineErr = null;
    this.watchOffer = null;
    this.showOnline();
  }

  /** 入口・待合室の画面へ（対戦の結果からもどるときも） */
  private showOnline(): void {
    this.state = 'online';
    this.session = null;
    this.vs = null;
    this.spec = null;
    this.spect = null;
    this.rivals.hide();
    this.spectBar.hide();
    this.hideScreens();
    this.hud.show(false);
    this.elLaneBtns.hidden = true;
    this.elPauseBtn.hidden = false;
    this.setCountdown('');
    this.relayout();
    this.renderOnline();
    this.elOnline.hidden = false;
    this.titleBgm();
  }

  private renderOnline(): void {
    const c = this.online;
    const room = c && c.status !== 'closed' ? c.room : null;
    const onAnimal = () => {
      this.sfx.click();
      this.saveSettings();
      this.online?.setAnimal(this.wishAnimal());
      this.renderOnline();
    };
    if (c && room) {
      renderLobby(this.elOnline, {
        room,
        me: c.member,
        isHost: c.isHost,
        status: c.status,
        error: this.onlineErr,
        settings: this.settings,
        hideAnimals: this.settings.waitAnimals.room === 'hide',
        onAnimal,
        onAddBot: () => (this.sfx.click(), c.addBot()),
        onAddGhost: () => (this.sfx.click(), c.addGhost()),
        onRemoveBot: (m) => (this.sfx.click(), c.removeBot(m)),
        myRole: c.role,
        onRole: (r) => {
          this.sfx.click();
          this.onlineRole = r;
          c.setRole(r);
        },
        onLock: (on) => (this.sfx.click(), c.lock(on)),
        onWatchLate: (on) => (this.sfx.click(), c.allowWatchLate(on)),
        onStart: () => {
          this.sfx.unlock();
          c.start();
        },
        onLeave: () => this.showTitle(),
      });
      return;
    }
    renderOnlineEntry(this.elOnline, {
      settings: this.settings,
      busy: this.onlineBusy,
      error: this.onlineErr,
      codeLength: (c ?? new OnlineClient({ base: '' })).cfg.codeLength,
      code: this.onlineCode,
      role: this.onlineRole,
      watchOffer: this.watchOffer,
      onAnimal: () => (this.sfx.click(), this.saveSettings(), this.renderOnline()),
      onRole: (r) => {
        this.sfx.click();
        this.onlineRole = r;
        this.renderOnline();
      },
      onWatchJoin: (code) => {
        this.onlineRole = 'watch';
        this.joinRoomAs(code, 'watch');
      },
      onCreate: async () => {
        const nc = this.newOnlineClient();
        this.onlineBusy = true;
        this.onlineErr = null;
        this.renderOnline();
        try {
          this.onlineCode = await nc.createRoom(this.wishAnimal(), this.onlineRole);
        } catch (e) {
          if (this.online !== nc) return;
          this.onlineBusy = false;
          // 作りすぎ（接続元ごとの回数制限。429）は「少し待って」、それ以外はつながらない
          this.onlineErr = e instanceof Error && e.message === ERROR_TEXT.tooMany ? ERROR_TEXT.tooMany : `部屋を作れませんでした。${NET_ERROR_TEXT}`;
          this.leaveOnline();
          this.renderOnline();
        }
      },
      onJoin: (code) => this.joinRoomAs(code, this.onlineRole),
      onBack: () => this.showTitle(),
    });
  }

  /** 合言葉の部屋に入る（role 'watch' は観戦席。対戦中の部屋には、ホストが途中から見るを許していれば入れる） */
  private joinRoomAs(code: string, role: Role): void {
    this.onlineCode = code;
    this.watchOffer = null;
    const nc = this.newOnlineClient();
    this.onlineBusy = true;
    this.onlineErr = null;
    this.renderOnline();
    nc.joinRoom(code, this.wishAnimal(), role);
  }

  /** 結果画面の「もう一度」（ホストだけ。みんなで待合室へ） */
  private onlineAgain(): void {
    const c = this.online;
    if (!c || !c.isHost) return;
    this.sfx.click();
    c.again();
  }

  /** サーバーが対戦を始めた：カウントダウン（サーバーの開始時刻まで）から対戦の画面へ */
  private startOnline(c: OnlineClient, session: OnlineVersusSession): void {
    if (this.online !== c) return;
    this.sfx.unlock();
    this.leaveResult();
    this.prepToken += 1;
    const vs = new OnlinePlay(c, session);
    this.vsKind = c.mode === 'ranked' ? 'rank' : 'private';
    // ランクマッチの待ち行列はここで役目を終える（client はそのまま使うので leave しない）
    this.queue = null;
    this.matchUpdate = null;
    // 見た目は一般向けの設定（判定・コースはオンライン担当の OnlineVersusSession が一般向けの設定で持つ）
    const spec = makeSpec({ ...this.settings, dev: { ...this.settings.dev, enabled: false } });
    // シードは対戦中は来ない（Q-46 ⑤）。終わって courseSeed が届いたら入れる（tick の fillOnlineSeed）。それまで 0
    spec.seed = vs.seed ?? 0;
    spec.animal = (vs.v.players[vs.me]?.animal as AnimalId | null) ?? spec.animal;
    this.spec = spec;
    this.course = null;
    this.vs = vs;
    this.session = vs;
    this.spect = null;
    this.spectBar.hide();
    this.spectBar.setSkip(false);
    this.lastAnimal = spec.animal;
    if (import.meta.env.DEV) Object.assign(window as object, { __game: vs.game, __vs: vs });
    this.marks = new Map();
    this.stopCount = 0;
    this.awayOnline = false;
    this.renderer.fx.clear();
    this.hideScreens();
    // 観戦席：自分の走り・操作・自分の点数の HUD を出さず、最初から観戦の画面（相手の帯は出す）
    const watching = vs.watching;
    this.elHud.classList.toggle('watching', watching);
    this.hud.show(true, false);
    this.rivals.reset(this.shownView(0), vs.me, this.botReveal('play'));
    this.outShown.clear();
    this.leadShown = false;
    this.endPending = false;
    this.elPauseBtn.hidden = true;
    this.elLaneBtns.hidden = watching || this.settings.inputMode !== 'buttons';
    if (watching) {
      this.spect = spectateTarget(vs.v.view(), null, 0) ?? vs.v.players[0]?.id ?? 0;
      this.spectMarks.clear();
      this.spectX.clear();
    }
    this.relayout();
    // 'start' の時点でゲート 0 は届いている（観戦席で途中から入ったときなど、届いていなければ色はあとで合わせる）
    if (vs.game.hasGate(0)) this.renderer.palette.setGenre(vs.game.gate(0).meta.genre, true);
    this.keepBackground(spec.courseCfg);
    this.runFrames.reset();
    this.autoQ.restartWindow();
    this.hud.update(vs.game);
    (document.activeElement as HTMLElement | null)?.blur?.();
    const now = performance.now();
    // タブを隠すとその人は走れずに脱落する（O-13）。観戦席は走らないので出さない
    if (!watching) this.hud.toast('この画面を開いたままにしてね', KEEP_OPEN_NOTE.replace(/^.*?（|）$/g, ''), '#ffe45c');
    this.countdownText = '';
    this.bgm.duck(false);
    this.bgm.start('play');
    this.watchSince = now;
    // 途中から入った観戦席（もう始まっていて、遅らせた様子も届いている）：カウントダウンなしで観戦へ。
    // 届く前は 'countdown' のまま「待機中です」（tick）
    if (watching && vs.countdownLeft(now) <= 0 && !this.watchWaiting(now)) {
      this.state = 'play';
      this.phaseStart = now;
      this.setCountdown('');
      return;
    }
    this.state = 'countdown';
    this.phaseStart = now;
  }

  // ---- ランクマッチ（見知らぬ人と対戦） ----

  /**
   * ゴースト・CPU を人と区別して見せるか（未確定 O-14）。サーバーが正：
   * - ランクマッチ（通信あり）：サーバーが明かした分だけ（session.tags。rankedBotDisplay 'result' なら結果の直前に届く・'always' は始めから・'never' は届かない）
   * - プライベートルーム：席の中身はいつも公開
   * - 端末だけのランクマッチ：サーバーと同じ値（rankedBotDisplay の既定）
   * - 開発者画面の CPU 対戦：settings.ghostLook（対戦中だけ。結果はいつも明かす）
   */
  /** 遅らせた観戦なら、何秒前の様子か（観戦のバーに小さく出す）。遅らせていなければ null */
  private lagSec(t?: number): number | null {
    const v = this.vs?.v;
    if (!v) return null;
    if (v.lagging === true && v.displayLagMs) return Math.max(1, Math.round(v.displayLagMs(t) / 1000));
    // 観戦席は待機中から出す（遅らせた様子が届く前は、設定の遅れ＝観戦の遅れ＋表示の遅れ）
    if (this.vs?.watching === true) return Math.max(1, Math.round(this.watchDelayMs() / 1000));
    return null;
  }

  /** 観戦席の遅れの設定値（ms）：観戦の遅れ（spectateDelayMs）＋表示の遅れ（renderDelayMs） */
  private watchDelayMs(): number {
    return (this.onlineDevPrefs()?.spectateDelayMs ?? ONLINE_DEFAULTS.spectateDelayMs) + ONLINE_DEFAULTS.renderDelayMs;
  }

  /**
   * 観戦席の「待機中です」のあいだか。サーバーは spectateDelayMs より前の様子（lag）しか送らないので、
   * 最初から観戦すると対戦の始めの約10秒は遅らせた様子がまだない。そのあいだに走っている人の今の様子（snap）を出すと、
   * 走る人と同じ時刻に始まって見え、届いたところで10秒前へ戻る。だから届くまで（v.lagging になるまで）スタートの位置で待たせる。
   * 見え方が 'delayed' でなければ待たない。届かないときの打ち切り：対戦の時刻が遅れ＋WATCH_WAIT_GRACE_MS を過ぎ、かつ開いてから WATCH_WAIT_GRACE_MS
   */
  private watchWaiting(now: number): boolean {
    const vs = this.vs;
    if (!vs?.online || vs.watching !== true || vs.v.isOver()) return false;
    // 最初のゲートが届くまでも待つ（Q-46 ⑤：ゲートは少し先の分だけ届く）
    if ((vs.gatesReceived ?? 1) === 0) return true;
    if (vs.v.lagging === true) return false;
    if ((this.onlineDevPrefs()?.laneShowOut ?? ONLINE_DEFAULTS.laneShowOut) !== 'delayed') return false;
    return vs.clock.timeF < this.watchDelayMs() + WATCH_WAIT_GRACE_MS || now - this.watchSince < WATCH_WAIT_GRACE_MS;
  }

  /**
   * 通信の対戦で、ゲートが届くのを待っている・つなぎ直しているあいだの案内（Q-46 ⑤。どちらも同じ表示）。
   * 'play' のときだけ。GO! の表示（450ms）とは重ねない
   */
  private showNetWait(): void {
    const vs = this.vs;
    if (!vs?.online || this.state !== 'play' || performance.now() - this.phaseStart <= 450) return;
    if (vs.waiting === true || (vs.reconnecting === true && !vs.v.isOver())) this.setCountdown(NET_WAIT_TEXT, NET_WAIT_SUB);
    else if (this.countdownText.startsWith(NET_WAIT_TEXT)) this.setCountdown('');
  }

  /** 対戦が終わってシード（courseSeed）が届いたら、条件（spec）に入れる（Q-46 ⑤） */
  private fillOnlineSeed(): void {
    const vs = this.vs;
    if (!vs?.online || !this.spec || !(vs instanceof OnlinePlay)) return;
    const seed = vs.seed;
    if (seed !== null && this.spec.seed !== seed) this.spec.seed = seed;
  }

  /** 待機中の相手の見え方：全員スタートの位置（まだ走っていない） */
  private startView(): PlayerView[] {
    const vs = this.vs;
    if (!vs) return [];
    const g = vs.game;
    return vs.v.players.map((p) => ({ ...p, state: 'run', D: g.positionAt(0), gates: 0, barrier: g.cfg.barrier.initial, score: 0, combo: 0, stopUntil: null, rank: null, endedAt: null }));
  }

  /** 開発者画面から通信の対戦に渡す値（開発時・?dev=1 のときだけ、「この値を使う」が ON なら） */
  private onlineDevPrefs(): DevPrefs | null {
    const dev = import.meta.env.DEV || new URLSearchParams(location.search).get('dev') === '1';
    const od = this.settings.onlineDev;
    return dev && od.on && Object.keys(od.prefs).length > 0 ? od.prefs : null;
  }

  /**
   * OnlineClient に渡す dev：オンラインの値（ON のとき）に、開発者画面の「対戦の順位のルール」（settings.versusRule。null でないものだけ）を足す。
   * 部屋ごとの値（docs/online-design.md 16.9。通信先が ALLOW_DEV_PREFS のときだけ効く）。開発時・?dev=1 のときだけ渡す
   */
  private onlineClientDev(): DevPrefs | undefined {
    const dev = import.meta.env.DEV || new URLSearchParams(location.search).get('dev') === '1';
    if (!dev) return undefined;
    const vr = this.settings.versusRule;
    const out: DevPrefs = { ...(this.onlineDevPrefs() ?? {}) };
    if (vr.rankTie !== null) out.rankTie = vr.rankTie;
    if (vr.survivor !== null) out.survivor = vr.survivor;
    return Object.keys(out).length > 0 ? out : undefined;
  }

  private botReveal(phase: 'play' | 'result'): boolean {
    const vs = this.vs;
    if (!vs) return true;
    if (vs.online) return this.vsKind !== 'rank' || vs.tags !== null;
    if (this.vsKind === 'rank') {
      const d = this.onlineDevPrefs()?.rankedBotDisplay ?? ONLINE_DEFAULTS.rankedBotDisplay;
      return phase === 'play' ? d === 'always' : d !== 'never';
    }
    return phase === 'result' || this.settings.ghostLook === 'marked';
  }

  /** 画面に出す席（伏せて届いた席に、サーバーが明かした中身を当てはめる） */
  private shownView(t?: number): PlayerView[] {
    const vs = this.vs;
    if (!vs) return [];
    return vs.v.view(t).map((p) => withTag(p, vs.tags));
  }

  /**
   * タイトルの「ランクマッチ」・結果画面の「もう一度（また待ち行列へ）」：マッチング待ちの画面へ。
   * 通信先があればサーバーの待ち行列（joinRanked）、なければ・つながらなければ（offline）この端末だけで待つ
   */
  private openRankMatch(offline = false): void {
    this.sfx.unlock();
    this.sfx.click();
    this.leaveResult();
    this.leaveQueue();
    this.leaveOnline();
    this.prepToken += 1;
    this.state = 'match';
    this.session = null;
    this.vs = null;
    this.vsKind = null;
    this.spec = null;
    this.spect = null;
    this.rivals.hide();
    this.spectBar.hide();
    this.hideScreens();
    this.hud.show(false);
    this.elLaneBtns.hidden = true;
    this.elPauseBtn.hidden = false;
    this.setCountdown('');
    this.relayout();
    const now = performance.now();
    let q: RankQueue;
    if (this.onlineBase && !offline) {
      // サーバーの待ち行列。人数・残り時間はサーバー（fillAt）、開始は 'start'（startOnline）
      const c = this.newOnlineClient();
      c.joinRanked(this.wishAnimal());
      q = new OnlineRankQueue(c, this.wishAnimal());
    } else {
      // 対戦は一般向けの1つの設定（開発者設定は使わない）。ゴーストの記録はその設定のものなので、シードが合えばそのまま再生になる
      const spec = makeSpec({ ...this.settings, dev: { ...this.settings.dev, enabled: false } });
      q = new LocalMatchQueue({
        max: RANK_MATCH_PLAYERS,
        waitMs: this.onlineDevPrefs()?.rankedWaitMs ?? ONLINE_DEFAULTS.rankedWaitMs,
        now,
        wish: this.wishAnimal(),
        seed: spec.seed,
        adoptSeed: this.settings.versusGhost.adoptSeed,
        fetchGhosts: (n, seed) => this.rank.fetchGhosts({ n, seed }),
        botFill: this.rankBotFill(),
      });
    }
    this.queue = q;
    this.matchUpdate = renderMatchWait(this.elMatch, {
      settings: this.settings,
      max: RANK_MATCH_PLAYERS,
      local: q.local,
      gradual: this.rankBotFill().rankedBotJoin === 'gradual',
      // 始まるまで、ほかの参加者の動物を隠す（ユーザー要望 2026-12-09。仮。端末だけのランクマッチも同じ）
      hideOthers: this.settings.waitAnimals.ranked === 'hide',
      onSeat: (k) => (k === 'join' ? this.sfx.seatJoin() : this.sfx.seatLeave()),
      onCancel: () => this.cancelRankMatch(),
    });
    this.matchUpdate(q.status(now));
    this.elMatch.hidden = false;
    if (import.meta.env.DEV) Object.assign(window as object, { __queue: q });
    this.titleBgm();
  }

  /** 待ち中にゴースト・CPU が入ってくる演出の値（既定＋開発者画面の値。サーバーではその部屋の最初の人の値） */
  private rankBotFill(): NonNullable<LocalQueueOptions['botFill']> {
    const d = this.onlineDevPrefs();
    const pick = <K extends keyof NonNullable<LocalQueueOptions['botFill']>>(k: K) => (d?.[k] ?? ONLINE_DEFAULTS[k]) as NonNullable<LocalQueueOptions['botFill']>[K];
    return {
      rankedBotJoin: pick('rankedBotJoin'),
      rankedBotFirstMs: pick('rankedBotFirstMs'),
      rankedBotEndMs: pick('rankedBotEndMs'),
      rankedBotTiming: pick('rankedBotTiming'),
      rankedBotClump: pick('rankedBotClump'),
      rankedBotJitter: pick('rankedBotJitter'),
      rankedBotLastFixed: pick('rankedBotLastFixed'),
      rankedBotCurve: pick('rankedBotCurve'),
      rankedBotGapMs: pick('rankedBotGapMs'),
    };
  }

  /** ランクマッチに並べなかった（RANK_STOP_ERRORS）：待ち行列を抜けて、理由と「もう一度ならぶ」を出す */
  private rankMatchError(text: string): void {
    this.leaveQueue();
    this.leaveOnline();
    renderMatchError(this.elMatch, { text, onRetry: () => this.openRankMatch(), onTitle: () => this.cancelRankMatch() });
    this.elMatch.hidden = false;
  }

  /** 待ち行列から抜ける（キャンセル・タイトルへ） */
  private leaveQueue(): void {
    this.queue?.cancel();
    this.queue = null;
    this.matchUpdate = null;
  }

  private cancelRankMatch(): void {
    this.sfx.click();
    this.showTitle();
  }

  /** 待ち画面の毎フレーム：残り時間を書き換え、そろったら（仮の待ち行列は時間になったら）対戦を始める */
  private tickMatch(now: number): void {
    const q = this.queue;
    if (!q) return;
    this.matchUpdate?.(q.status(now));
    // サーバーの待ち行列は 'start' で始まる（startOnline）
    if (!(q instanceof LocalMatchQueue)) return;
    const m = q.poll(now);
    if (!m) return;
    this.leaveQueue();
    this.ghostInfo = m.info;
    // 内訳（ゴーストの方式など）は開発者画面に出す。一般向けには人数だけ
    toast(this.settings.dev.enabled || import.meta.env.DEV ? `${RANK_MATCH_PLAYERS}人そろいました（${m.info}）` : `${RANK_MATCH_PLAYERS}人そろいました`, 2500);
    const spec = makeSpec({ ...this.settings, dev: { ...this.settings.dev, enabled: false } });
    spec.seed = m.seed;
    this.start(spec, RANK_MATCH_PLAYERS, m.ghosts, 'rank');
  }

  // ---- 進行 ----

  /** タイトルから始める（いつも「ひとりで」。CPU 対戦は開発者画面からだけ：ユーザー決定 2026-12-01） */
  private startMode(): void {
    this.start(makeSpec(this.settings));
  }

  /**
   * CPU 対戦を準備して始める（開発者画面・対戦の結果画面の「もう一度」から）。
   * ゴーストを混ぜるなら、ここでランキングの記録を取る（プレイ中は通信しない）。取れなければ普通の CPU で埋める
   */
  private async startCpuVersus(players: number): Promise<void> {
    const token = ++this.prepToken;
    const spec = makeSpec(this.settings);
    const g = this.settings.versusGhost;
    const want = g.on ? Math.min(g.count, players - 1) : 0;
    let ghosts: VersusEntry[] = [];
    this.ghostInfo = '';
    if (want > 0) {
      toast('ゴーストの記録を取っています…', 1500);
      const recs = await this.rank.fetchGhosts({ n: want, seed: spec.seed });
      if (token !== this.prepToken) return; // 待っているあいだに画面を離れた
      if (recs && recs.length > 0) {
        // 案B：1人目のゴーストの記録のシードで対戦する（その1人は記録をそのまま再生）
        if (g.adoptSeed) spec.seed = recs[0]!.seed >>> 0;
        const seats = ghostSeats(recs.slice(0, want));
        ghosts = seats.entries;
        this.ghostInfo = ghostSummary(seats.prepared, spec.seed);
        toast(`ゴースト ${ghosts.length}人（${this.ghostInfo}）`, 2500);
      } else {
        this.ghostInfo = recs === null ? 'ランキングにつながらないので普通の CPU' : 'ゴーストにできる記録がないので普通の CPU';
        toast(this.ghostInfo, 2500);
      }
    }
    this.start(spec, players, ghosts, 'dev');
  }

  /**
   * versusPlayers を渡すと CPU 対戦（自分を入れた人数。ghosts はゴーストの席。kind は dev＝開発者画面・rank＝ランクマッチの仮の待ち行列）。
   * 対戦は整理券を使わない（ランキングに載せない）
   */
  private start(spec: RunSpec, versusPlayers?: number, ghosts: readonly VersusEntry[] = [], kind: 'dev' | 'rank' = 'dev'): void {
    this.sfx.unlock();
    this.leaveResult();
    this.run = null;
    // みんなのランキング：通常プレイの新しいコースだけ、整理券のシードで始める（コースはシードで作るので prepareRun の前に差し替える）。
    // 開発者設定・同じコースの再挑戦・対戦では整理券を使わない。整理券がなければ今までどおりのシード（そのプレイは登録できない）
    if (versusPlayers === undefined && spec.category === 'normal' && !spec.sameSeed) {
      const run = this.rank.takeRun();
      if (run) spec.seed = run.seed;
      this.run = run;
    }
    const prep = prepareRun(spec);
    if (!prep.ok) {
      this.titleError = { title: prep.title, messages: prep.messages };
      this.showTitle();
      return;
    }
    this.titleError = null;
    this.course = prep.course;
    this.spect = null;
    this.spectBar.hide();
    if (versusPlayers !== undefined) {
      // CPU 対戦：全員同じシード・同じコース。動物は自分の希望（おまかせなら希望なし）＋ CPU は重複なし
      const wish = this.settings.animal === 'omakase' ? null : this.settings.animal;
      const vs = new VersusSession(buildVersus(spec, prep.course, versusPlayers, wish, ghosts, versusRuleConfig(this.settings.versusRule)), spec.maxFrameMs);
      spec.animal = (vs.v.players[vs.me]!.animal as AnimalId | null) ?? spec.animal;
      this.vs = vs;
      this.session = vs;
      this.vsKind = kind;
    } else {
      this.vs = null;
      this.vsKind = null;
      this.session = new PlaySession(prep.game, spec.maxFrameMs);
    }
    this.spec = spec;
    this.lastAnimal = spec.animal;
    // 試遊の記録の session（続けて遊んだか）
    const startedAt = performance.now();
    this.playIndex += 1;
    this.runSession = { index: this.playIndex, sinceLastEndMs: this.lastEndAt === null ? null : Math.max(0, Math.round(startedAt - this.lastEndAt)), retry: this.nextRetry };
    this.nextRetry = false;
    this.runInputs.clear();
    // 開発時だけ：ブラウザでの確認用（ミス後の停止の状態などを見る）
    if (import.meta.env.DEV) Object.assign(window as object, { __game: this.session.game, __vs: this.vs });
    this.marks = new Map();
    this.stopCount = 0;
    this.renderer.fx.clear();
    this.hideScreens();
    this.hud.show(true, spec.category === 'dev');
    // 相手の帯は HUD の中（遠近の上端が HUD の下端で決まるので、relayout の前に出す）
    this.elHud.classList.remove('watching');
    if (this.vs) this.rivals.reset(this.shownView(0), this.vs.me, this.botReveal('play'));
    else this.rivals.hide();
    this.outShown.clear();
    this.leadShown = false;
    this.endPending = false;
    // ランクマッチはオンラインにそろえて、止められず観戦もとばせない
    this.spectBar.setSkip(this.vsKind !== 'rank');
    this.elPauseBtn.hidden = this.vsKind === 'rank';
    this.elLaneBtns.hidden = this.settings.inputMode !== 'buttons';
    this.relayout();
    this.renderer.palette.setGenre(this.session.game.gate(0).meta.genre, true);
    this.keepBackground(spec.courseCfg);
    this.runFrames.reset();
    this.autoQ.restartWindow();
    this.hud.update(this.session.game);
    if (prep.warnings.length > 0 && spec.category === 'dev') toast(`注意：${prep.warnings[0]}`, 2500);
    (document.activeElement as HTMLElement | null)?.blur?.();
    this.beginCountdown(true);
  }

  /** READY? から BGM を鳴らす。fresh = 新しいプレイ（頭から・強さ0）、そうでなければ一時停止からの再開 */
  private beginCountdown(fresh: boolean): void {
    this.state = 'countdown';
    this.phaseStart = performance.now();
    this.setCountdown('READY?');
    this.sfx.countdown(false);
    if (fresh) {
      this.bgm.duck(false);
      this.bgm.start('play');
    } else this.bgm.resume();
  }

  /** 画面下の大きな文字（カウントダウン・GO!）。sub があれば小さめの案内（観戦席の「待機中です」）として出す */
  private setCountdown(text: string, sub?: string): void {
    const key = sub === undefined ? text : `${text}\n${sub}`;
    if (key === this.countdownText) return;
    this.countdownText = key;
    this.elCountdown.hidden = text === '';
    this.elCountdown.replaceChildren(
      !text ? '' : sub === undefined ? h('span', {}, text) : h('span', { class: 'cd-wait', id: 'watch-wait', role: 'status' }, text, h('small', {}, sub)),
    );
  }

  private pause(reason: 'manual' | 'hidden'): void {
    // プライベートルームは止められない（時計はサーバーと共通）
    if (this.vs?.online) return;
    // ランクマッチ（仮の待ち行列のあいだは端末の中で走る）も自分では止められない。画面を隠したときだけ止まる（端末の中の時計は隠すと進まないため）
    if (this.vsKind === 'rank' && reason === 'manual') return;
    const now = performance.now();
    if (this.state === 'play' && this.session) {
      this.session.pause(now, reason);
      this.handleEvents(this.session.game.drainEvents(), now);
      if (this.state !== 'play') return; // 止める瞬間に終了した
      this.pausedFromCountdown = false;
    } else if (this.state === 'countdown') {
      this.pausedFromCountdown = true; // まだ始まっていない
    } else if (this.state === 'resuming') {
      this.pausedFromCountdown = false; // プレイは止まったまま
    } else return;
    this.state = 'paused';
    this.setCountdown('');
    this.bgm.pause();
    if (reason === 'manual') this.sfx.pause();
    this.showPause();
  }

  private resume(): void {
    if (this.state !== 'paused' || !this.session) return;
    this.sfx.unlock();
    this.sfx.resume();
    this.elPause.hidden = true;
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (this.pausedFromCountdown) {
      this.pausedFromCountdown = false;
      this.beginCountdown(false);
      return;
    }
    this.state = 'resuming';
    this.phaseStart = performance.now();
  }

  private finish(reason: RunRecord['endReason']): void {
    const s = this.session;
    const spec = this.spec;
    const course = this.course;
    if (this.vs && s && spec) return this.finishVersus(reason);
    if (!s || !spec || !course) return this.showTitle();
    s.stop();
    // 結果画面は暫定で無音（ゲームオーバーでは over でフェードアウト済み。途中でやめたときはここで短く消す）
    if (this.bgm.status().state !== 'stopped') this.bgm.stop(300);
    this.flushStats();
    this.state = 'result';
    this.hideScreens();
    this.hud.show(false);
    this.elLaneBtns.hidden = true;
    this.setCountdown('');
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const record = makeRecord(spec, s.game, course, { endReason: reason, pauses: s.pauses, presses: s.presses, day });
    this.lastEndAt = performance.now();
    const saved = this.savePlaytest(spec, record, day);
    const survey: PlaytestSurvey | null = saved && saved.survey ? { ...saved.survey } : null;
    const table = spec.category === 'dev' ? this.records.devBest : this.records.best;
    const prev = table[spec.bestKey] ?? 0;
    const counts = countsForBest(spec, reason);
    const isNew = counts && record.summary.score > prev && record.summary.score > 0;
    if (isNew) {
      table[spec.bestKey] = record.summary.score;
      saveRecords(this.records);
    }
    // 端末の上位の一覧（数える条件は自己ベストと同じ。開発者設定は入れない）
    const at = Date.now();
    this.localRank.addPlay(spec, reason, record.summary, at);
    if (isNew) this.sfx.best();
    else this.sfx.result();
    renderResult(this.elResult, {
      spec,
      game: s.game,
      course,
      record,
      best: Math.max(prev, isNew ? record.summary.score : 0),
      isNewBest: isNew,
      countsForBest: counts,
      accuracyOf: (pairKey) => this.accLabel('result', pairKey),
      onRetryNew: () => ((this.nextRetry = true), this.start(makeSpec(this.settings))),
      onRetrySame: () => ((this.nextRetry = true), this.start(respec(spec))),
      onTitle: () => this.showTitle(),
      ranking: this.reg.el,
      survey:
        saved && survey
          ? {
              onAnswer: (k, v) => {
                survey[k] = v;
                this.playtestLog.setSurvey(saved.n, survey);
              },
            }
          : undefined,
    });
    void this.reg.start({ spec, record, run: this.run, at });
    void this.rank.prefetchRun();
    this.elResult.hidden = false;
    this.elResult.scrollTop = 0;
    if (import.meta.env.DEV) (window as unknown as { __lastRecord?: RunRecord }).__lastRecord = record;
  }

  /** 対戦の結果画面。対戦の記録は自己ベスト・端末のランキング・みんなのランキング・正解率に入れない */
  /**
   * 試遊の記録を1つ保存する（ひとりのプレイだけ。エラーで終わったプレイ・操作記録を作れなかったプレイは入れない）。
   * frameMsMedian は Phase 4 の性能の測り方（プレイ中で画面が見えているときのフレーム）の中央
   */
  private savePlaytest(spec: RunSpec, record: RunRecord, day: string): PlaytestRecord | null {
    if (record.endReason === 'error' || record.log === null) return null;
    const f = this.runFrames.summary();
    const touch = (globalThis.navigator?.maxTouchPoints ?? 0) > 0;
    return this.playtestLog.add(
      {
        date: day,
        category: spec.category,
        variant: spec.category === 'dev' ? spec.playtest : null,
        seed: spec.seed,
        cfg: spec.cfg,
        courseCfg: spec.courseCfg,
        log: record.log,
        result: { score: record.summary.score, gates: record.summary.gates, timeMs: Math.round(record.summary.timeMs), end: record.endReason === 'barrier' ? 'over' : 'quit' },
        session: this.runSession,
        device: { input: inputKind(this.runInputs, touch ? 'touch' : 'mouse'), frameMsMedian: f.frames > 0 ? f.p50Ms : null, viewport: [Math.round(window.innerWidth), Math.round(window.innerHeight)] },
        // 感想：開発者画面で ON のときだけ、未回答（すべて null）で保存して結果画面で聞く。OFF は null
        survey: this.settings.playtestLog.survey ? emptySurvey() : null,
      },
      this.settings.playtestLog,
    );
  }

  /** 試遊の記録をファイルにする（この端末にダウンロード。どこにも送らない） */
  private exportPlaytest(): void {
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const data = this.playtestLog.exportData(day);
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const a = h('a', { href: url, download: playtestFileName(day) });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`試遊の記録 ${data.records.length}件を書き出しました`, 1800);
  }

  private finishVersus(reason: RunRecord['endReason']): void {
    const vs = this.vs;
    if (!vs) return;
    this.lastEndAt = performance.now();
    vs.stop();
    if (this.bgm.status().state !== 'stopped') this.bgm.stop(300);
    this.flushStats();
    this.state = 'result';
    this.spect = null;
    this.hideScreens();
    this.hud.show(false);
    this.rivals.hide();
    this.spectBar.hide();
    this.elLaneBtns.hidden = true;
    this.elPauseBtn.hidden = false;
    this.setCountdown('');
    this.renderVersusResultScreen(reason !== 'barrier');
  }

  /** 対戦の結果画面を描く（プライベートルームはホストが変わったら描き直す） */
  private renderVersusResultScreen(quit: boolean): void {
    const vs = this.vs;
    if (!vs) return;
    const n = vs.v.players.length;
    const c = this.online;
    const base = { view: this.shownView(), standings: vs.v.standings(), me: vs.me, quit, reveal: this.botReveal('result'), final: ranksFinal(vs.v) };
    if (this.vsKind === 'rank') {
      // ランクマッチ（通信あり・端末だけ）：もう一度は待ち行列に並び直す
      renderVersusResult(this.elResult, {
        ...base,
        onAgain: () => this.openRankMatch(),
        onTitle: () => this.showTitle(),
        again: { label: 'もう一度（また待ち行列へ）', enabled: true },
        note: `${RANK_NOTE}。ランクマッチの記録は自己ベスト・ランキングに入りません（段位・ポイントは今はありません）`,
      });
    } else if (vs.online && c) {
      renderVersusResult(this.elResult, {
        ...base,
        onAgain: () => this.onlineAgain(),
        onTitle: () => this.showTitle(),
        again: c.isHost
          ? { label: 'もう一度（みんなで待合室へ）', enabled: true }
          : { label: 'もう一度', enabled: false, note: 'ホストが「もう一度」を押すと、みんなで待合室にもどります' },
        titleLabel: '部屋を出てタイトルへ',
        // 観戦席は「もう一度」のあとも観戦席のまま（切り替えは待合室で）
        note: `${RANK_NOTE}。この対戦の記録は自己ベスト・ランキングに入りません${vs.watching === true ? '。もう一度のあとも観戦席のままです（走るときは待合室で切り替え）' : ''}`,
        keys: c.isHost ? 'Enter：もう一度 ／ Esc：部屋を出る' : 'Esc：部屋を出る',
      });
    } else {
      renderVersusResult(this.elResult, {
        ...base,
        onAgain: () => void this.startCpuVersus(n),
        onTitle: () => this.showTitle(),
      });
    }
    this.elResult.hidden = false;
    this.elResult.scrollTop = 0;
  }

  // ---- 対戦：相手のできごと・観戦 ----

  private handleVersus(events: RivalEvent[], now: number): void {
    const vs = this.vs;
    if (!vs) return;
    for (const e of events) {
      // 相手の脱落（out）は今の知らせなので、遅らせた観戦の画面とずれる。知らせ・観戦の切り替えは watchOuts で view(t) から出す
      if (e.type !== 'end') continue;
      if (this.spect !== null && vs.v.lagging === true) {
        // 遅らせた観戦の途中で終わった：遅れを見届けてから結果へ（「結果へ」で先に進める）
        this.endPending = true;
        this.spectBar.setSkip(true, '結果へ');
      } else this.endVersus(now);
    }
  }

  /** 相手の脱落を view(t)（遅らせた観戦の画面）から見つけて知らせる。見ていた相手が脱落したら、次の人へ */
  private watchOuts(): void {
    const vs = this.vs;
    if (!vs) return;
    const view = vs.v.view(vs.clock.timeF);
    const alive = view.filter((p) => p.state === 'run' || p.state === 'stop').length;
    for (const p of view) {
      if (p.state !== 'out' || this.outShown.has(p.id)) continue;
      this.outShown.add(p.id);
      if (p.id === vs.me) continue;
      // HUD のすぐ下の小さなお知らせ（問題を読む場所には出さない）
      if (!vs.v.isOver()) {
        this.hud.toast(`${playerName(withTag(p, vs.tags), vs.me, this.botReveal('play'))} 脱落`, `のこり ${alive}人`, '#ffb3c6');
        this.sfx.rivalOut();
      }
      if (this.spect === p.id) this.spect = spectateTarget(view, null, 0);
    }
    // 最後の1人になった自分：前の人を越えるまで走る（survivor 'lead'。ユーザー決定 2026-12-08）。HUD の下の小さなお知らせ（1回）。文言は仮
    const lead = this.leadShown || vs.v.isOver() ? null : leadGatesLeft(view);
    if (lead && lead.id === vs.me) {
      this.leadShown = true;
      this.hud.toast('のこり あなただけ！', `前の人を越えたら1位（あと${lead.left}ゲート）`, '#ffe45c');
    }
    // 遅らせた観戦が追いついたら結果へ
    if (this.endPending && vs.v.lagging !== true) {
      this.endPending = false;
      this.endVersus(performance.now());
    }
  }

  /** 対戦が終わった（最後の1人が決まった）。自分が走っていたら勝ち、観戦中なら終了の帯を出して結果へ */
  private endVersus(now: number): void {
    const vs = this.vs;
    if (!vs || this.state === 'ending') return;
    const r = this.renderer;
    const me = vs.v.view()[vs.me];
    const tie = vs.v.winners().length > 1;
    this.state = 'ending';
    this.phaseStart = now;
    this.stopCount = 0;
    vs.stop();
    this.spectBar.hide();
    this.setCountdown('');
    if (!me) {
      // 観戦席：順位はない。勝った人を出す
      const w = vs.v.winners().map((id) => playerName(withTag(vs.v.view()[id] ?? vs.v.players[id]!, vs.tags), vs.me, this.botReveal('result')));
      r.fx.banner('対戦終了', w.length > 0 ? `${w.join('・')} の勝ち` : '', '#ffffff', ENDING_MS);
    } else if (me.rank === 1) {
      r.fx.banner(tie ? 'どうてん優勝！' : 'かち！', `SCORE ${me.score}`, '#ffe45c', ENDING_MS);
      r.fx.edgeGlow('255,210,60', 900);
      this.sfx.win();
    } else r.fx.banner('対戦終了', `あなたは ${me.rank ?? '—'}位`, '#ffffff', ENDING_MS);
    this.bgm.duck(false);
    this.bgm.stop(1500);
  }

  /** 自分が脱落した。対戦が続いていれば観戦へ（残りの CPU の様子を最後まで見られる） */
  private ownOut(now: number, ax: number, ay: number): void {
    const vs = this.vs;
    if (!vs) return;
    const r = this.renderer;
    this.stopCount = 0;
    r.fx.gameOver(ax, ay);
    this.sfx.gameOver();
    this.buzz([120, 60, 120]);
    this.setCountdown('');
    if (vs.v.isOver()) return; // 同じ時刻に対戦が終わった：end で結果へ
    // オンラインは順位がサーバーから少し遅れて届く（まだなら順位なしで出す）。
    // 脱落した時点の順位は見込み（まだ走っている人しだいで上がる）なので「N位以内」（ユーザー決定 2026-12-08、文言は仮）
    const rank = vs.v.view()[vs.me]!.rank;
    const rankText = rank !== null ? rankLabel(rank, false) : null;
    r.fx.banner('だつらく…', rankText !== null ? `${rankText} ・ 観戦できます` : '観戦できます', '#ffffff', 1400);
    this.bgm.duck(false);
    this.spect = spectateTarget(vs.v.view(), null, 0);
    this.spectMarks.clear();
    this.spectX.clear();
    this.elLaneBtns.hidden = true;
    this.spectBar.show(this.shownView()[this.spect ?? vs.me] ?? null, rankText, vs.me, this.botReveal('play'), this.lagSec());
    this.relayout();
    this.joyStart = -1e9;
    void now;
  }

  private switchSpectate(dir: -1 | 1): void {
    const vs = this.vs;
    if (!vs || this.spect === null || this.state !== 'play') return;
    this.spect = spectateTarget(vs.v.view(), this.spect, dir);
    this.sfx.click();
  }

  /** 観戦をとばして結果へ（CPU だけの残りを一気に計算する） */
  private skipSpectate(): void {
    const vs = this.vs;
    if (this.endPending) {
      // 遅らせた観戦の途中で対戦が終わっていた：見届けずに結果へ
      this.endPending = false;
      this.endVersus(performance.now());
      return;
    }
    if (!vs || this.spect === null || vs.online || this.vsKind === 'rank') return;
    vs.skipToEnd();
    vs.drainOthers();
    this.finish('barrier');
  }

  private onLane(c: LaneCommand): void {
    if (this.state !== 'play' || !this.session) return;
    // 観戦中の左右は、見る相手の切り替え
    if (this.spect !== null) {
      this.switchSpectate(c.lane === 0 ? -1 : 1);
      return;
    }
    const before = this.session.game.mover.target;
    if (this.session.press(c.lane, c.realT) && before !== c.lane) this.sfx.move();
  }

  private onKey(code: string): boolean {
    switch (this.state) {
      case 'title':
        if (code === 'Enter' || code === 'Space') {
          this.startMode();
          return true;
        }
        return false;
      case 'countdown':
      case 'play':
      case 'resuming':
        if (code === 'Space' || code === 'Escape' || code === 'KeyP') {
          this.pause('manual');
          return true;
        }
        return code === 'Enter';
      case 'paused':
        if (code === 'Space' || code === 'Escape' || code === 'Enter') {
          this.resume();
          return true;
        }
        return false;
      case 'result':
        if (code === 'Enter') {
          if (this.vsKind === 'rank') this.openRankMatch();
          else if (this.vs?.online) this.onlineAgain();
          else if (this.vs) void this.startCpuVersus(this.vs.v.players.length);
          else this.start(makeSpec(this.settings));
        } else if (code === 'KeyR' && this.spec && !this.vs && canRetrySame(this.spec)) this.start(respec(this.spec));
        else if (code === 'Escape') this.showTitle();
        else return false;
        return true;
      case 'dev':
        if (code === 'Escape') {
          this.showTitle();
          return true;
        }
        return false;
      case 'ranking':
        if (code === 'Escape') {
          this.closeRanking();
          return true;
        }
        return false;
      case 'online':
        if (code === 'Escape') {
          this.showTitle();
          return true;
        }
        return false;
      case 'match':
        if (code === 'Escape') {
          this.cancelRankMatch();
          return true;
        }
        return false;
      default:
        return false;
    }
  }

  // ---- ループ ----

  private loop = (now: number): void => {
    const dt = Math.min(100, Math.max(0, now - this.lastReal));
    this.lastReal = now;
    try {
      this.tick(now);
    } catch (e) {
      this.onRunError(e);
    }
    this.draw(now, dt);
    // 処理の時間（tick＋描画）。画質を自動で下げるかどうかに使う
    this.measureFrame(now, dt, performance.now() - now);
    requestAnimationFrame(this.loop);
  };

  private onRunError(e: unknown): void {
    console.error(e);
    if (!this.session) return;
    toast(describeCourseError(e)[0], 4000);
    this.finish('error');
  }

  private tick(now: number): void {
    const s = this.session;
    this.fillOnlineSeed();
    switch (this.state) {
      case 'countdown': {
        if (!s) return;
        if (this.vs?.online && this.vs.watching === true) {
          // 観戦席：遅らせた様子が届くまで「待機中です」（走る人のカウントダウン・GO! と同じ時刻には出さない）。
          // 届いたら、そのまま遅らせた様子を流す（10秒前のスタートから）
          if (this.vs.countdownLeft(now) > 0 || this.watchWaiting(now)) {
            this.setCountdown(WATCH_WAIT_TEXT, `${this.lagSec() ?? 0}秒おくれで観戦します`);
            return;
          }
          this.state = 'play';
          this.phaseStart = now;
          this.setCountdown('');
          return;
        }
        if (this.vs?.online) {
          // プライベートルーム：サーバーの開始時刻まで数える（全員同時に走り出す）
          const left = this.vs.countdownLeft(now);
          if (left > 0) {
            const n = String(Math.ceil(left / 1000));
            if (n !== this.countdownText) this.sfx.countdown(false);
            this.setCountdown(n);
            return;
          }
          this.state = 'play';
          this.phaseStart = now;
          this.setCountdown('GO!');
          this.sfx.countdown(true);
          return;
        }
        const el = now - this.phaseStart;
        if (el >= READY_MS) {
          s.begin(now);
          this.state = 'play';
          this.phaseStart = now;
          this.setCountdown('GO!');
          this.sfx.countdown(true);
        }
        return;
      }
      case 'resuming': {
        if (!s) return;
        const ms = this.spec?.category === 'dev' ? this.settings.dev.app.resumeCountdownMs : 1000;
        const left = ms - (now - this.phaseStart);
        if (left <= 0) {
          s.resume(now);
          this.bgm.resume();
          this.state = 'play';
          this.phaseStart = now;
          // ミス後の停止の途中なら、その再開は動物の上のカウントに任せる（GO! を二重に出さない）
          this.setCountdown(s.game.stopAt(s.game.now) ? '' : 'GO!');
        } else this.setCountdown(String(Math.ceil(left / 1000)));
        return;
      }
      case 'play': {
        if (!s) return;
        if (now - this.phaseStart > 450) this.setCountdown('');
        const g = s.game;
        // 視界の少し先まで作っておく（生成失敗をここで捕まえる）。観戦中は見ている相手の先まで
        const far = this.vs && this.spect !== null ? Math.max(...this.vs.v.view().map((p) => Math.floor(p.D))) : g.nextGate;
        // 通信の対戦は届いた分だけ（Q-46 ⑤。届いていなければ作らない＝待つ）
        const ahead = Math.max(g.nextGate, far) + g.cfg.view.gatesAhead + 1;
        if (g.hasGate(ahead)) g.gate(ahead);
        this.showNetWait();
        this.handleEvents(s.frame(now), now);
        if (this.vs) {
          this.handleVersus(this.vs.drainOthers(), now);
          if (this.state === 'play') this.watchOuts();
        }
        // ミス後の停止の 2・1 で控えめな音（3 はミスの音と重なるので鳴らさない）
        if (this.state === 'play' && this.stopCount > 0) {
          const st = g.stopAt(g.now);
          const n = st ? Math.ceil((st.end - g.now) / 1000) : 0;
          if (n > 0 && n < this.stopCount) {
            this.stopCount = n;
            this.sfx.stopTick(false);
          }
        }
        return;
      }
      case 'ending':
        if (now - this.phaseStart >= ENDING_MS) this.finish('barrier');
        return;
      case 'match':
        this.tickMatch(now);
        return;
      default:
        return;
    }
  }

  private handleEvents(events: GameEvent[], now: number): void {
    const s = this.session;
    if (!s) return;
    const r = this.renderer;
    const L = r.L;
    const g = s.game;
    const ax = r.animalX(g.mover.xAt(g.now));
    const ay = L.playerY - L.animalR;
    for (const ev of events) {
      switch (ev.type) {
        case 'gate': {
          this.marks.set(ev.index, { lane: ev.lane, correct: ev.correct });
          const pk = g.gate(ev.index).meta.pairKey;
          if (this.spec?.category === 'normal' && !this.vs) {
            addAnswer(this.stats, pk, ev.correct);
            this.statsDirty = true;
          }
          const accAfter = this.accLabel('after', pk);
          const dh = r.doorH(0);
          const dx = r.laneX(ev.lane);
          const dy = L.playerY;
          const out = ev.lane === 0 ? -1 : 1;
          if (ev.correct) {
            r.fx.doorBurst(dx, dy, L.roadHalf0 * 0.9, dh, DOOR_COLORS[ev.lane], out);
            r.fx.confetti(dx, dy - dh * 0.6, Math.min(1.6, 0.8 + ev.combo * 0.04));
            // 得点とコンボは HUD のそばに（問題・選択肢を読む画面の中ほどには出さない。2026-11-30 ユーザー「気が散る」）
            this.hud.addPoints(ev.points);
            this.hud.combo(ev.combo);
            // 爽快感は目線の外で：画面の左右の縁の光（コンボ 5・10… の区切りで強め）と、動物のまわりの小さな星
            if (ev.combo >= 5 && ev.combo % 5 === 0) {
              r.fx.edgeGlow('255,180,71', 650);
              r.fx.reward(ax, ay, 'bonus');
            } else if (ev.combo >= 3) r.fx.edgeGlow('255,228,92', 320);
            this.sfx.correct(ev.combo);
            this.joyStart = now;
          } else {
            r.fx.doorBurst(dx, dy, L.roadHalf0 * 0.9, dh, '#9a8fb0', out);
            r.fx.barrierBreak(ax, ay, L.animalR * 1.5);
            this.hud.combo(0);
            r.fx.text(ev.moveLate ? 'おしい！' : 'ミス！', ax, ay - L.animalR * 2.2, Math.max(26, L.choiceFont0), '#ff6b6b');
            const gate = g.gate(ev.index);
            const cx = r.laneX(gate.answerLane);
            r.fx.text(`○ ${gate.choices[gate.answerLane]}`, cx, dy - dh - 24, Math.max(20, L.choiceFont0 * 0.9), '#3ddc84', 'rgba(20,60,40,0.9)', 1200);
            this.sfx.wrong();
            this.buzz(60);
            this.hurtUntil = now + 450;
          }
          if (accAfter) {
            const size = Math.max(16, L.labelFont0 * 1.1);
            r.fx.text(accAfter, L.cx, L.playerY - r.doorH(0) - L.choiceFont0 * 2.6, size, '#ffffff', 'rgba(106,90,140,0.95)', 1100);
          }
          break;
        }
        case 'reward':
          r.fx.reward(ax, ay, ev.kind);
          if (ev.kind === 'recover') {
            r.fx.text('バリア回復！', ax, ay - L.animalR * 2.6, Math.max(24, L.choiceFont0 * 0.95), '#ff8fb1', 'rgba(80,20,50,0.9)', 1300);
            this.sfx.recover();
          } else {
            r.fx.text(`BONUS +${ev.bonus}`, L.cx, ay - L.animalR * 2.8, Math.max(28, L.choiceFont0 * 1.2), '#ffd23c', 'rgba(80,50,0,0.9)', 1500);
            this.sfx.bonus();
          }
          break;
        case 'levelUp': {
          // レベルアップは HUD のすぐ下の小さな帯と、レベルの数字の光（画面の中ほどの大きな帯はやめた。2026-11-30 ユーザー「気が散る」）
          if (ev.raised === 'speed') this.hud.toast('SPEED UP!', `速さ ×${(g.cfg.tempo.initialIntervalMs / ev.intervalMs).toFixed(1)}`, '#ffd23c');
          else if (ev.raised === 'choice') this.hud.toast('LEVEL UP!', 'まぎらわしい選択肢が増える', '#7df0d0');
          else if (ev.raised === 'question') this.hud.toast('LEVEL UP!', 'むずかしい問題が増える', '#ff9ecb');
          else this.hud.toast('LEVEL UP!', '（上限）', '#ffffff');
          r.fx.edgeGlow(ev.raised === 'speed' ? '255,210,60' : '125,240,208', 700);
          this.sfx.levelUp();
          // BGM：速度倍率に合わせてテンポ・楽器（次の小節の頭から）。速度以外が上がった回も同じ値で、変わらなければ何も起きない
          this.bgm.setSpeed(speedRatio(g.cfg.tempo.initialIntervalMs, ev.intervalMs));
          break;
        }
        case 'stopStart':
          this.stopCount = Math.ceil(ev.ms / 1000);
          this.bgm.duck(true);
          break;
        case 'stopEnd':
          this.stopCount = 0;
          this.bgm.duck(false);
          {
            const p = r.stopCountPos();
            r.fx.text('GO!', p.x, p.y, Math.max(30, L.animalR * 1.2), '#ffe45c', 'rgba(90,75,216,0.95)', 500);
          }
          this.sfx.stopTick(true);
          break;
        case 'over':
          if (this.vs) {
            this.ownOut(now, ax, ay);
            break;
          }
          this.state = 'ending';
          this.stopCount = 0;
          this.phaseStart = now;
          s.stop();
          r.fx.gameOver(ax, ay);
          r.fx.banner('おしまい！', `SCORE ${ev.score}`, '#ffffff', ENDING_MS);
          this.sfx.gameOver();
          this.buzz([120, 60, 120]);
          this.bgm.duck(false);
          // 終了演出（ENDING_MS）のあいだにフェードアウト
          this.bgm.stop(1500);
          this.setCountdown('');
          break;
      }
    }
  }

  private draw(now: number, dt: number): void {
    const s = this.session;
    const r = this.renderer;
    let sc: Scene;
    if (s && this.state !== 'title' && this.state !== 'dev' && this.state !== 'result' && this.state !== 'ranking' && this.state !== 'online') {
      const g = s.game;
      // 届いていないゲートを待っているあいだは、そのゲートの手前で止まって見える（Q-46 ⑤。ふつうは時計の時刻のまま）
      const t = g.isOver() ? g.now : g.heldTime(s.clock.timeF);
      const mv = g.mover;
      const target = mv.isMoving(t) ? (mv.target === 1 ? 1 : -1) : 0;
      this.lean += (target - this.lean) * Math.min(1, dt / 70);
      try {
        const gi = g.isOver() ? g.nextGate - 1 : g.nextGate;
        if (g.hasGate(gi)) r.palette.setGenre(g.gate(gi).meta.genre);
      } catch {
        /* 生成失敗は tick で扱う */
      }
      const joyK = (now - this.joyStart) / 320;
      const vs = this.vs;
      const vt = vs ? s.clock.timeF : t;
      // 観戦席の待機中（'countdown' のあいだ）：今の様子は出さず、全員スタートの位置で止めておく
      const hold = vs?.watching === true && this.state === 'countdown';
      const view = vs ? (hold ? this.startView() : vs.v.view(vt)) : null;
      if (vs && view) this.rivals.update(view, vt, g.cfg.barrier.max, this.spect, ranksFinal(vs.v));
      const watch = view && this.spect !== null ? view[this.spect]! : null;
      if (watch && vs && this.state !== 'paused' && (this.state === 'play' || this.state === 'resuming' || (this.state === 'countdown' && vs.watching === true)))
        this.spectBar.show(withTag(watch, vs.tags), ((rk) => (rk === null ? null : rankLabel(rk, ranksFinal(vs.v))))(view![vs.me]?.rank ?? null), vs.me, this.botReveal('play'), this.lagSec(vt), vs.watching === true ? '観戦席' : '観戦中');
      else this.spectBar.hide();
      if (vs && watch) {
        // 観戦：見ている相手の走り（前進位置・横位置・バリア・停止）。問題はコースが同じなので自分の Game から
        try {
          const wi = Math.max(0, Math.floor(watch.D));
          if (g.hasGate(wi)) r.palette.setGenre(g.gate(wi).meta.genre);
        } catch {
          /* 生成失敗は tick で扱う */
        }
        sc = {
          t: vt,
          D: watch.D,
          x: hold
            ? g.cfg.initialLane
            : ((lx) => {
                if (lx !== null) this.spectX.set(watch.id, lx);
                return lx ?? this.spectX.get(watch.id) ?? g.cfg.initialLane;
              })(vs.v.laneX(vs.me, watch.id, vt)),
          lean: 0,
          gateAt: (i) => g.gate(i), // 届いていないゲートは GateNotReadyError → renderer が描かない
          marks: this.spectMarks,
          barrier: watch.barrier,
          barrierMax: g.cfg.barrier.max,
          hideGates: this.state === 'paused',
          still: this.state === 'paused' || this.state === 'ending' || hold,
          hurt: 0,
          joy: 0,
          animal: (watch.animal as AnimalId | null) ?? undefined,
          stop: watch.stopUntil !== null && this.state !== 'resuming' ? { leftMs: watch.stopUntil - vt, totalMs: g.cfg.recovery.pauseMs } : null,
        };
      } else sc = {
        t,
        D: g.positionAt(t),
        x: mv.xAt(t),
        lean: this.lean,
        gateAt: (i) => g.gate(i), // 届いていないゲートは GateNotReadyError → renderer が描かない
        marks: this.marks,
        barrier: g.barrier,
        barrierMax: g.cfg.barrier.max,
        hideGates: this.state === 'paused',
        still: this.state === 'paused' || this.state === 'ending' || this.state === 'countdown',
        hurt: Math.max(0, (this.hurtUntil - now) / 450),
        joy: joyK >= 0 && joyK < 1 ? joyK : 0,
        accuracyAt: this.settings.accuracy.question ? (i) => this.accLabel('question', g.gate(i).meta.pairKey) : undefined,
        animal: this.spec?.animal,
        // 一時停止からの再開カウント中は出さない（中央の数字と二重にしない）
        stop: ((st) => (st ? { leftMs: st.end - t, totalMs: st.end - st.start } : null))(g.isOver() || this.state === 'resuming' ? null : g.stopAt(t)),
      };
      if (this.state !== 'ending' || now - this.phaseStart < 50) this.hud.update(g);
    } else {
      // タイトルなど：問題なしで道を走るだけ
      this.lean *= 0.9;
      sc = {
        t: 0,
        D: now / 1400,
        x: 0.5 + 0.18 * Math.sin(now / 1800),
        lean: Math.cos(now / 1800) * 0.4,
        gateAt: () => {
          throw new Error('no gates');
        },
        marks: this.marks,
        barrier: 0,
        barrierMax: 3,
        hideGates: true,
        still: false,
        hurt: 0,
        joy: 0,
        animal: this.bgAnimal(),
      };
    }
    r.draw(sc, now, dt);
  }
}
