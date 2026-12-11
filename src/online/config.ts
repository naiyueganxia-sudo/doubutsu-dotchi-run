import { defaultVersusConfig, type ParamStatus, type VersusConfig } from '../core/config.ts';

/**
 * オンライン対戦・プライベートルームの設定（すべて暫定。docs/online-design.md）。
 * サーバー（server-online）とブラウザ（src/online）で共用する。DOM 非依存。
 */

/** 通信の形式の版（合わなければ再読み込みを促す） */
export const PROTOCOL_VERSION = 3; // 2：ランクマッチの受付→試合ごとの部屋（16章、2026-12-08）／3：シードを送らず、ゲートを少しずつ配る（19章、2026-12-11）

export interface OnlineConfig {
  /** 合言葉の桁数（数字） */
  codeLength: number;
  /** 部屋の人数の上限（走る人。bot を含む。観戦席は数えない） */
  maxPlayers: number;
  /** プライベートルームの観戦席の上限（走らずに見るだけの人。ユーザー「プラべは観戦席も作る(10秒ずらしで)」） */
  maxWatchers: number;
  /** 対戦中でも、合言葉で観戦席として途中から入れる */
  watchMidJoin: boolean;
  /** 開始操作から走り出すまで（カウントダウン） */
  countdownMs: number;
  /** サーバーが判定を待つ時間（確定時刻 = 今 − graceMs）。これより遅れて届いた入力は寄せる */
  graceMs: number;
  /** 未来の時刻の入力をどこまで受けるか */
  futureTolMs: number;
  /** 相手の前進位置などのスナップショットを送る間隔 */
  snapEveryMs: number;
  /** サーバーが判定を進める間隔 */
  tickMs: number;
  /** 1人あたりの入力の上限（1秒あたり）と、ためておく数の上限 */
  maxInputsPerSec: number;
  maxPending: number;
  /** 部屋の予約からホストがつながるまでの期限 */
  reserveMs: number;
  /** 待合室で切れた人の席を残す時間 */
  reconnectHoldMs: number;
  /** 誰もつながっていない部屋を閉じるまで */
  emptyCloseMs: number;
  /** 対戦の時間の上限（core の再生の上限と同じ2時間） */
  matchLimitMs: number;
  /**
   * ゲートを、見え始め（cfg.view.gatesAhead）より何ゲート早く配るか（Q-46 ⑤・19章。シードは対戦中は送らない）。
   * 小さいほど先のゲートが漏れにくいが、回線が遅れたときに届くのを待つ（つなぎ直し中の見せ方）ことが増える
   */
  gateLead: number;

  // ---- 対戦のあとの bot らしさの印（Q-53 ⑥・16.2 ② 案B・18章。印をつけて数えるだけ。罰しない。値はすべて仮） ----
  /** 'count' = 対戦が終わったら人の席ごとに調べてログに残す／'off' = 調べない */
  botCheck: BotCheckMode;
  /** 決める時間の印（fast・regular）をつけるのに要る、測れたゲートの数 */
  botCheckMinDecisions: number;
  /** 'fast'：前のゲートを通ってからこれより早く動いたゲートを「早すぎる」とする */
  botCheckFastMs: number;
  /** 'fast'：早すぎるゲートの割合がこれ以上なら印 */
  botCheckFastShare: number;
  /** 'regular'：決める時間のばらつき（中央値からのずれの中央値 ÷ 中央値）がこれ未満なら印（毎回ほぼ同じ） */
  botCheckMaxSpread: number;
  /** 'streak'：続けて正解した数がこれ以上なら印（0 で見ない） */
  botCheckStreak: number;
  /** 時刻合わせ：最初に送る ping の数、その後の間隔、覚えておく標本の数 */
  syncSamples: number;
  syncEveryMs: number;
  syncKeep: number;
  /** 再接続の待ち時間（順に使い、最後の値をくり返す） */
  reconnectDelaysMs: number[];
  /** 再接続をあきらめるまでの回数 */
  reconnectTries: number;
  /** 相手の表示を遅らせる時間（スナップショットの補間用。graceMs ＋ snapEveryMs ほど） */
  renderDelayMs: number;
  /** 終了時に入力記録から再計算して照合する（サーバー） */
  verifyOnEnd: boolean;

  // ---- ランクマッチ（見知らぬ人との対戦） ----
  /** 待ち行列の最初の人が入ってから、足りない席を埋めて始めるまで */
  rankedWaitMs: number;
  /** 待っている間に新しい人が来たとき、残りが rankedExtendBelowMs より短ければ、締め切りにこれを足す（0 = 延ばさない） */
  rankedExtendMs: number;
  /** 延ばすかどうかのしきい値：新しい人が来たときの残りがこれより短ければ延ばす */
  rankedExtendBelowMs: number;
  /** 延ばしても、最初の人が入ってからこれを超えない */
  rankedMaxWaitMs: number;
  /** ゴーストの記録を取る通信の打ち切り（取れなければ普通の CPU で埋める） */
  ghostFetchTimeoutMs: number;
  /** 1試合に入れるゴーストの上限（残りは普通の CPU。強さは core が混ぜる） */
  ghostMaxPerMatch: number;
  /**
   * 人数合わせの席（ゴースト・CPU）をどう見せるか（未確定 O-14）。
   * 'result' = 対戦中は人と同じ見た目（動物だけ）、結果で明かす／'always' = 対戦中から明かす／'never' = 明かさない
   */
  rankedBotDisplay: BotDisplay;
  /**
   * 待ち中の bot の入り方（docs/online-design.md 17章。すべて仮）：'gradual' = 待ち時間のあいだに1人ずつ入ってくる（人が来たら入れ替わる）／
   * 'atEnd' = 前の作り（待ち中は人だけ。締め切りでまとめて埋める）
   */
  rankedBotJoin: BotJoin;
  /** 最初の人が来てから、最初の bot が入れるようになるまで */
  rankedBotFirstMs: number;
  /** 締め切りのこれだけ前までに、席が全部埋まる予定にする */
  rankedBotEndMs: number;
  /**
   * 入る時刻の決め方（botFill.ts）：'random' = あいだの長さをばらばらに引く（続けて入ったり、しばらく誰も来なかったり。2026-12-09 ユーザー「ランダムに増えてほしい」）／
   * 'even' = 前の作り（ほぼ一定の間隔を rankedBotJitter だけずらす。比べる用）
   */
  rankedBotTiming: BotTiming;
  /**
   * 'random' で、8席目を埋める最後の1人を毎回同じ時刻（締め切りの rankedBotEndMs 前）に入れるか。true なら、ばらつかせるのはそれより前の人だけ
   * （2026-12-09 ユーザー「最後の一人は同じタイミングでいい」）。人が来て bot が少なくて済むときも、最後の1席はその時刻まで埋めない
   */
  rankedBotLastFixed: boolean;
  /** 'random' のばらつき（あいだの長さのガンマ分布の形。小さいほど かたまりと空白がはっきりする。1 = ポアソン到着と同じ） */
  rankedBotClump: number;
  /** 'even' のときの入る時刻のばらつき（0 = 等間隔、1 = 1人ぶんの間隔まで前後） */
  rankedBotJitter: number;
  /** 入る速さの曲がり方（1 = 一定、1より小さいと はじめに多く入る） */
  rankedBotCurve: number;
  /** bot が続けて入るときの最小の間隔（短いと「続けて入る」が見える） */
  rankedBotGapMs: number;
  /** 人が抜けて空いた席に、bot が入るまでの間（すぐ入れ替わって見えないように） */
  rankedBotRefillMs: number;
  /** 席が全部埋まっているときに人が来たら、どの bot と入れ替えるか：'last' = 最後に入った bot／'first' = 最初に入った bot（空いた席があれば入れ替えない） */
  rankedBotSwap: BotSwap;

  // ---- 相手の見せ方（O-07。サーバーが見る人ごとに送る分を決める。docs/online-design.md 14章） ----
  /**
   * 見る人が脱落したあと（観戦）：
   * 'delayed' = spectateDelayMs だけ遅らせた相手の様子（本当の横位置つき）／'live' = 判定済みのゲートのレーンをすぐ全部／
   * 'passed' = 見る人が通ったゲートまで／'none' = レーンを送らない
   */
  laneShowOut: LaneShowOut;
  /** 見る人が走っている間：'passed' = 見る人が自分で通ったゲートのぶんだけ／'delayed' = 遅らせた様子（自分が通ったゲートより先は止める）／'none' */
  laneShowRunning: LaneShowRunning;
  /** 遅らせて見せる時間（ユーザー案「10秒遅れぐらいで観戦」。サーバーはこれより新しい様子を送らない） */
  spectateDelayMs: number;
  /** 遅らせた様子の横位置：'real' = 全席の本当の位置（core の Versus.seatX。迷い・移動の途中も出る）／'judged' = 全員を判定レーンからの近似 */
  laneStyle: LaneStyle;
  /** 観戦者に見せる横位置を「まだ走っている人が通っていないゲート」の手前で止める（観戦役のタブで答えを知る使い方を防ぐ。O-20） */
  laneCapRunners: boolean;
  /** 観戦中の相手の表示の遅れ（ゲートを通る前にそのレーンが届くよう、renderDelayMs より大きく。脱落したら少しずつ移る） */
  spectRenderDelayMs: number;
  /** 相手の横位置：ゲートのこの時間だけ手前でそのレーンへ動きはじめる */
  laneLeadMs: number;

  // ---- 公開前の対策（docs/online-design.md 16章。①〜④を 2026-12-08 に採用。値はすべて仮） ----
  /** 入力時刻を受け付ける幅：personal = その人の計った回線の遅れぶん（上限 graceMs）、fixed = 全員 graceMs（16.2①） */
  inputWindow: InputWindow;
  /** 人ごとの幅 = 往復時間（最近の最大）÷2 ＋ これ */
  inputSlackMs: number;
  /** 人ごとの幅の下限 */
  inputWindowMinMs: number;
  /** サーバーから往復時間を計る間隔 */
  rttEveryMs: number;
  /** 往復時間を何回ぶん覚えておくか（最大をとる） */
  rttKeep: number;
  /** 部屋を作ったとき、観戦席の途中参加を許しておくか（ホストが変えられる。16.3） */
  watchLateDefault: boolean;
  /** 接続元（IP）ごと：合言葉の間違いをこの回数（1分あたり）まで。超えたら codeFailBlockMs 断る（16.3） */
  codeFailPerMin: number;
  codeFailBlockMs: number;
  /** 接続元（IP）ごと・1分あたり：部屋を作る回数 */
  ipCreatePerMin: number;
  /** 接続元（IP）ごと・1分あたり：部屋・試合につなぐ回数（つなぎ直しも数える） */
  ipJoinPerMin: number;
  /** 接続元（IP）ごと・1分あたり：ランクマッチに並ぶ回数 */
  ipQueuePerMin: number;
  /** Turnstile（人か機械かの確認）：always = 並ぶたび、newDevice = 端末の鍵を新しく出すときだけ、off = しない（16.2④） */
  turnstile: TurnstileMode;
  /** Turnstile のサイトキー（ブラウザ用）。既定は Cloudflare が公開しているテスト用（いつも通る）。公開するときに入れ替える */
  turnstileSiteKey: string;
  /** Turnstile の確認（siteverify）の打ち切り */
  turnstileTimeoutMs: number;
  /** ランクマッチの部屋に入る券の有効時間 */
  ticketTtlMs: number;
  /** 受付から部屋に行って入れなかった（始まった・いっぱい）ときに、受付へ戻ってやり直す回数 */
  lobbyRetries: number;

  // ---- 対戦の順位（core の VersusConfig と同じ値。既定は core の既定。比べるため開発者画面から部屋ごとに変えられる） ----
  /** 通過ゲート数・スコアが同じ人：same = 同順位／time = あとまで残った方が上 */
  rankTie: VersusConfig['rankTie'];
  /** 最後の1人：lead = 前の人を越えるまで走る（ユーザー決定）／wins = 残った時点で1位（比較用） */
  survivor: VersusConfig['survivor'];
}

export type InputWindow = 'personal' | 'fixed';
export type TurnstileMode = 'always' | 'newDevice' | 'off';
export const INPUT_WINDOWS: readonly InputWindow[] = ['personal', 'fixed'];
export const TURNSTILE_MODES: readonly TurnstileMode[] = ['always', 'newDevice', 'off'];
export const RANK_TIES: readonly VersusConfig['rankTie'][] = ['same', 'time'];
export const SURVIVORS: readonly VersusConfig['survivor'][] = ['lead', 'wins'];
/** Cloudflare が公開しているテスト用の Turnstile のサイトキー（いつも通る・見える形）。手元の試しだけ */
export const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000AA';
/**
 * Turnstile のサイトキー：ビルド時の VITE_TURNSTILE_SITE_KEY があればそれ（本番のキー。サイトキーは公開してよい値）、なければテスト用キー。
 * サーバー（Workers）・node では import.meta.env がないので、テスト用キーになる（サーバーはサイトキーを使わない）
 */
export function turnstileSiteKeyFrom(env: Record<string, unknown> | undefined): string {
  const k = env?.VITE_TURNSTILE_SITE_KEY;
  return typeof k === 'string' && k.trim() !== '' ? k.trim() : TURNSTILE_TEST_SITE_KEY;
}
const TURNSTILE_SITE_KEY = turnstileSiteKeyFrom(import.meta.env as Record<string, unknown> | undefined);

export type BotDisplay = 'result' | 'always' | 'never';
export type BotJoin = 'gradual' | 'atEnd';
export type BotSwap = 'last' | 'first';
export type BotTiming = 'random' | 'even';
export type BotCheckMode = 'count' | 'off';
export const BOT_CHECK_MODES: readonly BotCheckMode[] = ['count', 'off'];
export const BOT_JOINS: readonly BotJoin[] = ['gradual', 'atEnd'];
export const BOT_SWAPS: readonly BotSwap[] = ['last', 'first'];
export const BOT_TIMINGS: readonly BotTiming[] = ['random', 'even'];
export type LaneShowOut = 'delayed' | 'live' | 'passed' | 'none';
export type LaneShowRunning = 'passed' | 'delayed' | 'none';
export type LaneStyle = 'real' | 'judged';
export const LANE_SHOW_OUT: readonly LaneShowOut[] = ['delayed', 'live', 'passed', 'none'];
export const LANE_SHOW_RUNNING: readonly LaneShowRunning[] = ['passed', 'delayed', 'none'];
export const LANE_STYLES: readonly LaneStyle[] = ['real', 'judged'];

/**
 * 開発者画面から変えられる値（試遊で比べるため）。ブラウザが hello で送り、サーバーが ALLOW_DEV_PREFS のときだけ使う。
 * 見え方（lane*・spectateDelayMs）はその人だけ、待ち行列・席の見せ方（ranked*）はその部屋の最初の人のもの
 */
export type DevPrefs = Partial<
  Pick<
    OnlineConfig,
    | 'laneShowOut'
    | 'laneShowRunning'
    | 'spectateDelayMs'
    | 'laneStyle'
    | 'laneCapRunners'
    | 'rankedWaitMs'
    | 'rankedExtendMs'
    | 'rankedExtendBelowMs'
    | 'rankedMaxWaitMs'
    | 'rankedBotDisplay'
    | 'rankedBotJoin'
    | 'rankedBotFirstMs'
    | 'rankedBotEndMs'
    | 'rankedBotTiming'
    | 'rankedBotClump'
    | 'rankedBotLastFixed'
    | 'botCheck'
    | 'gateLead'
    | 'botCheckMinDecisions'
    | 'botCheckFastMs'
    | 'botCheckFastShare'
    | 'botCheckMaxSpread'
    | 'botCheckStreak'
    | 'rankedBotJitter'
    | 'rankedBotCurve'
    | 'rankedBotGapMs'
    | 'rankedBotRefillMs'
    | 'rankedBotSwap'
    | 'inputWindow'
    | 'inputSlackMs'
    | 'inputWindowMinMs'
    | 'watchLateDefault'
    | 'codeFailPerMin'
    | 'codeFailBlockMs'
    | 'ipCreatePerMin'
    | 'ipJoinPerMin'
    | 'ipQueuePerMin'
    | 'turnstile'
    | 'rankTie'
    | 'survivor'
  >
>;

/** 接続元（IP）ごとの回数制限の値（つなぐ前に Worker が見る。開発者画面の値は URL の dev で渡す） */
export const GUARD_KEYS = ['codeFailPerMin', 'codeFailBlockMs', 'ipCreatePerMin', 'ipJoinPerMin', 'ipQueuePerMin'] as const;

/** 開発者画面の値を点検する（範囲外・形違いは捨てる） */
export function parseDevPrefs(v: unknown): DevPrefs | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const out: DevPrefs = {};
  const ms = (k: keyof DevPrefs, lo: number, hi: number) => {
    const x = o[k];
    if (typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi) (out as Record<string, unknown>)[k] = x;
  };
  const pick = <T extends string>(k: keyof DevPrefs, xs: readonly T[]) => {
    const x = o[k];
    if (typeof x === 'string' && (xs as readonly string[]).includes(x)) (out as Record<string, unknown>)[k] = x;
  };
  pick('laneShowOut', LANE_SHOW_OUT);
  pick('laneShowRunning', LANE_SHOW_RUNNING);
  pick('laneStyle', LANE_STYLES);
  pick('rankedBotDisplay', BOT_DISPLAYS);
  pick('rankedBotJoin', BOT_JOINS);
  pick('rankedBotSwap', BOT_SWAPS);
  pick('rankedBotTiming', BOT_TIMINGS);
  ms('rankedBotFirstMs', 0, 300_000);
  ms('rankedBotEndMs', 0, 300_000);
  ms('rankedBotGapMs', 0, 60_000);
  ms('rankedBotRefillMs', 0, 60_000);
  const frac = (k: 'rankedBotJitter' | 'rankedBotCurve' | 'rankedBotClump', lo: number, hi: number) => {
    const x = o[k];
    if (typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi) out[k] = x;
  };
  frac('rankedBotJitter', 0, 1);
  frac('rankedBotCurve', 0.1, 3);
  frac('rankedBotClump', 0.1, 5);
  if (typeof o.laneCapRunners === 'boolean') out.laneCapRunners = o.laneCapRunners;
  if (typeof o.rankedBotLastFixed === 'boolean') out.rankedBotLastFixed = o.rankedBotLastFixed;
  pick('botCheck', BOT_CHECK_MODES);
  ms('gateLead', 0, 10);
  ms('botCheckMinDecisions', 1, 1000);
  ms('botCheckFastMs', 0, 2000);
  ms('botCheckStreak', 0, 10_000);
  for (const k of ['botCheckFastShare', 'botCheckMaxSpread'] as const) {
    const x = o[k];
    if (typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1) out[k] = x;
  }
  ms('spectateDelayMs', 0, 60_000);
  ms('rankedWaitMs', 1000, 300_000);
  ms('rankedExtendMs', 0, 120_000);
  ms('rankedExtendBelowMs', 0, 300_000);
  ms('rankedMaxWaitMs', 1000, 600_000);
  pick('inputWindow', INPUT_WINDOWS);
  pick('turnstile', TURNSTILE_MODES);
  pick('rankTie', RANK_TIES);
  pick('survivor', SURVIVORS);
  ms('inputSlackMs', 0, 250);
  ms('inputWindowMinMs', 0, 250);
  if (typeof o.watchLateDefault === 'boolean') out.watchLateDefault = o.watchLateDefault;
  ms('codeFailPerMin', 1, 1000);
  ms('codeFailBlockMs', 0, 3_600_000);
  ms('ipCreatePerMin', 1, 1000);
  ms('ipJoinPerMin', 1, 1000);
  ms('ipQueuePerMin', 1, 1000);
  return out;
}
export const BOT_DISPLAYS: readonly BotDisplay[] = ['result', 'always', 'never'];

export function defaultOnlineConfig(): OnlineConfig {
  return {
    codeLength: 4,
    maxPlayers: 8,
    maxWatchers: 8,
    watchMidJoin: true,
    countdownMs: 3000,
    graceMs: 250,
    futureTolMs: 300,
    snapEveryMs: 100,
    tickMs: 50,
    maxInputsPerSec: 30,
    maxPending: 64,
    reserveMs: 60_000,
    reconnectHoldMs: 15_000,
    emptyCloseMs: 60_000,
    matchLimitMs: 2 * 60 * 60 * 1000,
    gateLead: 2,
    botCheck: 'count',
    botCheckMinDecisions: 30,
    botCheckFastMs: 60,
    botCheckFastShare: 0.5,
    botCheckMaxSpread: 0.04,
    botCheckStreak: 200,
    syncSamples: 6,
    syncEveryMs: 5000,
    syncKeep: 12,
    reconnectDelaysMs: [500, 1000, 2000, 4000],
    reconnectTries: 8,
    renderDelayMs: 400,
    verifyOnEnd: true,
    rankedWaitMs: 120_000,
    rankedExtendMs: 10_000,
    rankedExtendBelowMs: 30_000,
    rankedMaxWaitMs: 180_000,
    ghostFetchTimeoutMs: 3000,
    ghostMaxPerMatch: 7,
    rankedBotDisplay: 'result',
    rankedBotJoin: 'gradual',
    rankedBotFirstMs: 5000,
    rankedBotEndMs: 20_000,
    rankedBotTiming: 'random',
    rankedBotClump: 0.4,
    rankedBotLastFixed: true,
    rankedBotJitter: 0.6,
    rankedBotCurve: 0.75,
    rankedBotGapMs: 800,
    rankedBotRefillMs: 2500,
    rankedBotSwap: 'last',
    laneShowOut: 'delayed',
    laneShowRunning: 'passed',
    spectateDelayMs: 10_000,
    laneStyle: 'real',
    laneCapRunners: true,
    spectRenderDelayMs: 800,
    laneLeadMs: 300,
    inputWindow: 'personal',
    inputSlackMs: 50,
    inputWindowMinMs: 60,
    rttEveryMs: 2000,
    rttKeep: 8,
    watchLateDefault: false,
    codeFailPerMin: 10,
    codeFailBlockMs: 300_000,
    ipCreatePerMin: 10,
    ipJoinPerMin: 60,
    ipQueuePerMin: 30,
    turnstile: 'always',
    turnstileSiteKey: TURNSTILE_SITE_KEY,
    turnstileTimeoutMs: 5000,
    ticketTtlMs: 60_000,
    lobbyRetries: 3,
    rankTie: defaultVersusConfig().rankTie,
    survivor: defaultVersusConfig().survivor,
  };
}

export const ONLINE_PARAM_STATUS: Record<keyof OnlineConfig, { status: ParamStatus; note: string }> = {
  codeLength: { status: 'proposal', note: 'とりまとめ案「数字4〜6桁」の4桁。総当たり対策は公開前に（O-02）' },
  maxPlayers: { status: 'provisional', note: 'とりまとめ案の8人（指示書 P-22 の最大8人と同じ）' },
  maxWatchers: { status: 'provisional', note: 'とりまとめの暫定 8人（O-22）' },
  watchMidJoin: { status: 'provisional', note: 'とりまとめの暫定案「対戦中も観戦席としてなら途中から入れる」（O-06 は走る人の話として残す。O-22）' },
  countdownMs: { status: 'proposal', note: '担当の暫定' },
  graceMs: { status: 'proposal', note: '担当の暫定（O-03）。遅い回線への優しさと、相手の表示の遅れ・時刻の偽りの余地の兼ね合い' },
  futureTolMs: { status: 'proposal', note: '担当の暫定。時刻合わせの誤差より大きく' },
  snapEveryMs: { status: 'proposal', note: '担当の暫定。通信量（8人で 約10KB/秒）との兼ね合い' },
  tickMs: { status: 'proposal', note: '担当の暫定' },
  maxInputsPerSec: { status: 'proposal', note: '担当の暫定（連打の対策）' },
  maxPending: { status: 'proposal', note: '担当の暫定' },
  reserveMs: { status: 'proposal', note: '担当の暫定' },
  reconnectHoldMs: { status: 'proposal', note: '担当の暫定（O-05）' },
  emptyCloseMs: { status: 'proposal', note: '担当の暫定' },
  matchLimitMs: { status: 'provisional', note: 'core の再生の上限（七福 play_ttl 最大2時間）と同じ（O-11）' },
  gateLead: { status: 'provisional', note: 'ユーザー決定（2026-12-11 R-49）：Q-46 ⑤ 案C「見える少し前のゲート（2〜3、仮値）だけ」の 2。いちばん速い間隔（約0.5秒）で見え始めの約1秒前' },
  botCheck: { status: 'provisional', note: 'ユーザー決定（2026-12-11 R-49「全部推奨で」）：Q-53 ⑥ 案B。印をつけて数えるだけ（罰しない）。off で調べない' },
  botCheckMinDecisions: { status: 'proposal', note: '担当の暫定（短い走りでは判断しない。sim の人らしい合成プレイヤーで誤検知0になる側）' },
  botCheckFastMs: { status: 'proposal', note: '担当の暫定（字を読んで選ぶには短すぎる。合成の人では60ms未満はほぼ出ない。18.3）' },
  botCheckFastShare: { status: 'proposal', note: '担当の暫定（半分以上が早すぎたら）' },
  botCheckMaxSpread: { status: 'proposal', note: '担当の暫定（合成の人のいちばん小さいばらつき 0.06 より下。決まった待ち時間の bot はほぼ0。18.3）' },
  botCheckStreak: { status: 'proposal', note: '担当の暫定（本物の記録の最長68・合成の上手な人の最長142より上。いちばん弱い印）' },
  syncSamples: { status: 'proposal', note: '担当の暫定' },
  syncEveryMs: { status: 'proposal', note: '担当の暫定' },
  syncKeep: { status: 'proposal', note: '担当の暫定' },
  reconnectDelaysMs: { status: 'proposal', note: '担当の暫定' },
  reconnectTries: { status: 'proposal', note: '担当の暫定' },
  renderDelayMs: { status: 'proposal', note: '担当の暫定（O-10）' },
  verifyOnEnd: { status: 'proposal', note: '担当の暫定（再計算の照合。ずれたらサーバーのログに出す）' },
  rankedWaitMs: { status: 'provisional', note: 'ユーザー決定「最初約120秒」（R-23、仮値）。当初 10秒 → 30秒案は取り消し（O-15）' },
  rankedExtendMs: { status: 'provisional', note: 'ユーザー決定「30秒未満になってから増えた場合に10秒追加」の「10秒」（足す量。仮値）。上限 rankedMaxWaitMs で切られることがある（O-15）' },
  rankedExtendBelowMs: { status: 'provisional', note: 'ユーザー決定「30秒未満になってから増えた場合に10秒追加」の「30秒」（延ばすかどうかのしきい値。仮値）（O-15）' },
  rankedMaxWaitMs: { status: 'provisional', note: 'ユーザー決定「上限は180秒」（2026-12-02、仮値。最初の人から数える。当初の暫定150秒から変更）（O-15）' },
  ghostFetchTimeoutMs: { status: 'proposal', note: '担当の暫定。rankedWaitMs より短く（待ち時間の間に取り終える）' },
  ghostMaxPerMatch: { status: 'proposal', note: '担当の暫定（足りない席はできるだけゴースト。記録の件数で頭打ち）' },
  rankedBotDisplay: { status: 'provisional', note: 'とりまとめの暫定の既定「対戦中は人と同じ見た目、結果で明かす」（O-14）' },
  rankedBotJoin: { status: 'proposal', note: 'ユーザーの要望（2026-12-08「だんだんとゴーストやNPCが入ってくる」）。atEnd は前の作り（比較用）' },
  rankedBotFirstMs: { status: 'proposal', note: '担当の暫定（最初の人が来てから最初の bot まで）' },
  rankedBotEndMs: { status: 'proposal', note: '担当の暫定（締め切りの20秒前までに埋まる予定。延長されると進みが遅くなる）' },
  rankedBotTiming: { status: 'proposal', note: 'ユーザーの要望（2026-12-09「増えるのはランダムに増えてほしい」＝入るタイミング）。even は前の作り（比較用）' },
  rankedBotClump: { status: 'proposal', note: '担当の暫定（1 = ポアソン到着と同じばらつき。小さいほど かたまりと空白がはっきり）。試遊（2026-12-09）で「もっとばらつかせたい」→ 1 から 0.4 に' },
  rankedBotLastFixed: { status: 'proposal', note: 'ユーザーの言葉（2026-12-09「最後の一人は同じタイミングでいい」）をとりまとめが「8席目は締め切りの20秒前に固定」と読んだもの。false で前の作り（最後の1人もばらつく）' },
  rankedBotJitter: { status: 'proposal', note: '担当の暫定（rankedBotTiming が even のときだけ使う。等間隔すぎないように）' },
  rankedBotCurve: { status: 'proposal', note: '担当の暫定（はじめに多めに入れて「ずっと一人」の時間を短く）' },
  rankedBotGapMs: { status: 'proposal', note: '担当の暫定（続けて入るときの最小の間隔。2500 → 800 に短くして「続けて入る」を見せる。2026-12-09）' },
  rankedBotRefillMs: { status: 'proposal', note: '担当の暫定（人が抜けて空いた席に bot が入るまで。前は rankedBotGapMs と同じ値）' },
  rankedBotSwap: { status: 'proposal', note: '担当の暫定（席が全部埋まっているときに人が来たら、最後に入った bot と入れ替える。空いた席があれば入れ替えない＝2026-12-09 ユーザー）' },
  laneShowOut: { status: 'provisional', note: 'ユーザー案「10秒遅れぐらいで観戦」→ とりまとめの暫定 delayed（O-07。試遊で比べる）' },
  laneShowRunning: { status: 'provisional', note: 'とりまとめの暫定 passed と delayed を比べる（O-07。試遊で比べる）' },
  spectateDelayMs: { status: 'provisional', note: 'ユーザー案「10秒遅れぐらい」（O-07）' },
  laneStyle: { status: 'proposal', note: '担当の暫定 real（CPU・ゴーストも core の Versus.seatX で本当の位置。O-07b 解決）' },
  laneCapRunners: { status: 'proposal', note: '担当の暫定（3秒停止が重なると10秒以上ずれるので、遅延だけでは漏れる。O-07・O-20）' },
  spectRenderDelayMs: { status: 'proposal', note: '担当の暫定。graceMs＋通信＋laneLeadMs より大きく（O-07・O-10）' },
  laneLeadMs: { status: 'proposal', note: '担当の暫定（見た目だけ。実際に動いた時刻は送らない）' },
  inputWindow: { status: 'provisional', note: 'ユーザー決定「16章の①〜④を進める」の③（Q-53①、2026-12-08）。fixed は比べる用' },
  inputSlackMs: { status: 'proposal', note: '担当の暫定。回線のゆらぎ・時計合わせのずれのぶん。小さいと、まじめな人の入力が遅れて判定されることがある' },
  inputWindowMinMs: { status: 'proposal', note: '担当の暫定' },
  rttEveryMs: { status: 'proposal', note: '担当の暫定' },
  rttKeep: { status: 'proposal', note: '担当の暫定（最近の最大をとって、ゆらぎに備える）' },
  watchLateDefault: { status: 'provisional', note: 'ユーザー決定「観戦の途中参加はホストが許したときだけ」（Q-49、2026-12-08）。既定は許さない' },
  codeFailPerMin: { status: 'proposal', note: '担当の暫定（16.3「1分に10回」）。学校など同じ IP の打ちまちがいも数える' },
  codeFailBlockMs: { status: 'proposal', note: '担当の暫定（16.3「しばらく断る」＝5分）' },
  ipCreatePerMin: { status: 'proposal', note: '担当の暫定' },
  ipJoinPerMin: { status: 'proposal', note: '担当の暫定（学校など同じ IP の人が多い場合を考えて多め）' },
  ipQueuePerMin: { status: 'proposal', note: '担当の暫定' },
  turnstile: { status: 'proposal', note: 'ユーザー決定「Turnstile を入れる」（16.2④）。いつ確かめるか（並ぶたび／新しい端末だけ）は担当の暫定 always' },
  turnstileSiteKey: { status: 'provisional', note: 'ビルド時の VITE_TURNSTILE_SITE_KEY（本番のキー）。なければ Cloudflare 公開のテスト用キー（いつも通る）。サーバーの TURNSTILE_SECRET は wrangler secret で（docs/online-design.md 20章）' },
  turnstileTimeoutMs: { status: 'proposal', note: '担当の暫定' },
  ticketTtlMs: { status: 'proposal', note: '担当の暫定（受付から部屋につなぐまで）' },
  lobbyRetries: { status: 'proposal', note: '担当の暫定' },
  rankTie: { status: 'provisional', note: 'core の VersusConfig.rankTie の既定に合わせる（同点の扱いは未確定。core の VERSUS_PARAM_STATUS）。部屋ごと：プライベートルームはホスト、ランクマッチは最初の人の開発者画面の値' },
  survivor: { status: 'fixed', note: 'core の既定 lead（ユーザー決定 2026-12-08「前の人を越えるまで走る」）。wins は比較用。部屋ごとの決め方は rankTie と同じ' },
};
