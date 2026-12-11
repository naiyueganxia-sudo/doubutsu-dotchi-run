import { CPU_LEVELS, CPU_LEVEL_LABEL, PARAM_STATUS, TEMPO_ORDER, TEMPO_PRESETS, VERSUS_PARAM_STATUS, defaultConfig, defaultVersusConfig, presetTempo, type GameConfig, type VersusConfig } from '../core/config.ts';
import { Game } from '../core/game.ts';
import { requiredFor } from '../core/reward.ts';
import { randomSeed } from '../core/rng.ts';
import { Tempo } from '../core/tempo.ts';
import { COURSE_PRESETS, COURSE_PRESET_ORDER, DIRECTION_PROFILES, EARLY_EASY_DEFAULT, checkCourseConfig, type DirectionProfileId } from '../course/index.ts';
import {
  APP_TUNING_PARAMS,
  EARLY_EASY_PARAMS,
  LEVEL_UP_LABEL,
  PARAM_GROUPS,
  STATUS_LABEL,
  checkGameConfig,
  defaultAppTuning,
  formatPattern,
  getPath,
  sanitizeParam,
  setPath,
  statusFor,
  type Param,
} from '../app/params.ts';
import { applyOfficialToDev, buildCourseConfig, fitCourseToView, prepareRun, makeSpec } from '../app/run.ts';
import { CPU_TUNABLES, GHOST_COUNT_MAX, GHOST_LOOKS, RANK_TIES, SURVIVORS, VERSUS_MAX, VERSUS_MIN, WAIT_ANIMAL_REVEALS, QUALITY_CHOICES, defaultBgSwitch, defaultPerf, defaultPlaytestLog, defaultDevSettings, defaultWaitAnimals, type DirectionChoice, type Settings, type WaitAnimalSettings } from '../app/settings.ts';
import { computeLayout, farFontInfo, spacedView } from '../render/projection.ts';
import { CHOICE_POS_PARAM, DEFAULT_CHOICE_POS, DEFAULT_GATE_TALL_TOP, GATE_TALL_TOP_PARAM, DEFAULT_GATE_DOOR_ALPHA, DEFAULT_GATE_POST, DEFAULT_GATE_WALL_ALPHA, GATE_DOOR_ALPHA_PARAM, GATE_POST_PARAM, GATE_WALL_ALPHA_PARAM, DEFAULT_GATE_FRAME, DEFAULT_GATE_WINDOW, GATE_FRAME_PARAM, GATE_WINDOW_PARAM, CHOICE_SIZE_PARAM, DEFAULT_CHOICE_SIZE, DEFAULT_GATE_WIDTH, GATE_WIDTH_PARAM, DEFAULT_GATE_TALL, GATE_TALL_PARAM, DEFAULT_GATE_HEIGHT, DEFAULT_GATE_SPACING, GATE_HEIGHT_PARAM, GATE_SPACING_PARAM, gateSpacingName, INTERVAL_OPTIONS, applyInterval } from '../app/spacing.ts';
import { copyText, fmtTime, h, toast } from './dom.ts';
import { BOT_CHECK_MODES, BOT_DISPLAYS, BOT_JOINS, BOT_SWAPS, BOT_TIMINGS, INPUT_WINDOWS, LANE_SHOW_OUT, LANE_SHOW_RUNNING, LANE_STYLES, ONLINE_PARAM_STATUS, TURNSTILE_MODES, defaultOnlineConfig, type DevPrefs } from '../online/config.ts';
import { playtestChips } from './playtest.ts';
import { playtestPattern } from '../app/playtest.ts';

export interface DevProps {
  settings: Settings;
  /** 画面の大きさ（遠端の文字サイズの計算用） */
  screen(): { W: number; H: number; top: number; bottom: number };
  onChange(): void;
  onClose(): void;
  /** BGM の今の状態（状態・曲・bpm・強さ）の1行。開発者画面を開いているあいだ 0.5 秒ごとに更新 */
  bgmStatus?(): string;
  /** BGM 担当の試聴パネル（bgmPreview）を開く */
  bgmPreview?(): void;
  /** CPU 対戦を始める（players は自分を入れた人数）。通常の画面からは外したので、確認用にここからだけ起動する。ゴーストは settings.versusGhost */
  onVersus?(players: number): void;
  /** 前回の CPU 対戦のゴーストの内訳（「3位：まね・7位：CPU で代用」など。なければ空） */
  ghostInfo?(): string;
  /** 試遊の記録（Phase 5。端末に保存したもの）：件数・文字数、書き出し、消す */
  playtest?: {
    info(): { count: number; chars: number; next: number };
    exportFile(): void;
    clear(): void;
  };
}

/** 開発者画面：config.ts の全調整値・コース設定・シード・計算値 */
export function renderDev(root: HTMLElement, p: DevProps): void {
  const s = p.settings;
  const dev = s.dev;
  const calc = h('div', { class: 'calc' });
  const checks = h('div', {});

  const refresh = () => {
    p.onChange();
    renderCalc(calc, s, p.screen());
    renderChecks(checks, s);
  };

  const field = (prm: Param, obj: object, base: object, onSet: () => void, statusPath: string | null, metaOverride?: { status: 'provisional'; note: string }) => {
    const st = metaOverride ?? (statusPath ? statusFor(statusPath) : null);
    const id = `f-${prm.path.replace(/\./g, '-')}-${metaOverride ? 'e' : statusPath ? 'c' : 'a'}`;
    const cur = getPath(obj, prm.path);
    const changed = JSON.stringify(cur) !== JSON.stringify(getPath(base, prm.path));
    let ctl: HTMLElement;
    if (prm.kind === 'enum') {
      const sel = h('select', { id }, ...prm.options.map((o) => h('option', { value: String(o.value), selected: String(o.value) === String(cur) }, o.label)));
      sel.addEventListener('change', () => {
        setPath(obj, prm.path, sanitizeParam(prm, sel.value, cur));
        onSet();
      });
      ctl = sel;
    } else if (prm.kind === 'pattern') {
      const inp = h('input', { id, type: 'text', value: formatPattern(cur as string[]), placeholder: '速度→選択肢→速度→問題' }) as HTMLInputElement;
      inp.addEventListener('change', () => {
        const v = sanitizeParam(prm, inp.value, null);
        if (v === null) {
          toast('「速度」「選択肢」「問題」を → か , でつないでください');
          inp.value = formatPattern(getPath(obj, prm.path) as string[]);
          return;
        }
        setPath(obj, prm.path, v);
        inp.value = formatPattern(v as string[]);
        onSet();
      });
      ctl = inp;
    } else {
      const inp = h('input', { id, type: 'number', min: prm.min, max: prm.max, step: prm.step, value: String(cur), inputmode: 'decimal' }) as HTMLInputElement;
      inp.addEventListener('change', () => {
        const v = sanitizeParam(prm, inp.value, getPath(obj, prm.path));
        setPath(obj, prm.path, v);
        inp.value = String(v);
        onSet();
      });
      ctl = inp;
    }
    return h(
      'div',
      { class: `field${changed ? ' changed' : ''}` },
      h('label', { for: id }, prm.label),
      h('div', { class: 'ctl' }, ctl, h('span', { class: 'unit' }, prm.kind === 'int' || prm.kind === 'num' ? (prm.unit ?? '') : '')),
      h(
        'div',
        { class: 'meta' },
        st ? h('span', { class: `st ${st.status}` }, STATUS_LABEL[st.status]) : h('span', { class: 'st proposal' }, '提案'),
        st ? st.note : '画面側の暫定値（判定には影響しない）',
        `（既定 ${fmtVal(getPath(base, prm.path))}）`,
      ),
    );
  };

  const rerender = () => renderDev(root, p);
  const base = defaultConfig('standard');
  base.tempo = { ...dev.cfg.tempo };
  const tempoBase = defaultConfig('standard');

  const groups = PARAM_GROUPS.map((g) =>
    h(
      'div',
      { class: 'dev-group' },
      h('h3', {}, g.title),
      g.title === 'テンポ'
        ? h(
            'div',
            { class: 'row-btns' },
            ...TEMPO_ORDER.map((id) =>
              h('button', { type: 'button', class: 'btn small', onclick: () => ((dev.cfg.tempo = presetTempo(id)), refresh(), rerender()) }, `${TEMPO_PRESETS[id].label}を読み込む`),
            ),
          )
        : null,
      ...g.params.map((prm) => field(prm, dev.cfg, prm.path.startsWith('tempo.') ? tempoBase : base, refresh, prm.path)),
    ),
  );

  const dirOptions: { value: DirectionChoice; label: string }[] = [
    { value: 'preset', label: 'プリセットのまま' },
    ...(Object.keys(DIRECTION_PROFILES) as DirectionProfileId[]).map((id) => ({ value: id as DirectionChoice, label: `固定：${DIRECTION_PROFILES[id].label}` })),
    { value: 'personality', label: 'シードで個性を抽選' },
  ];
  const courseSel = h('select', { id: 'f-course' }, ...COURSE_PRESET_ORDER.map((id) => h('option', { value: id, selected: dev.coursePreset === id }, COURSE_PRESETS[id].label)));
  courseSel.addEventListener('change', () => {
    dev.coursePreset = courseSel.value as typeof dev.coursePreset;
    refresh();
  });
  const dirSel = h('select', { id: 'f-dir' }, ...dirOptions.map((o) => h('option', { value: o.value, selected: dev.direction === o.value }, o.label)));
  dirSel.addEventListener('change', () => {
    dev.direction = dirSel.value as DirectionChoice;
    refresh();
  });
  const seedFixed = h('input', { type: 'checkbox', id: 'f-seedfixed', checked: dev.seedFixed }) as HTMLInputElement;
  seedFixed.addEventListener('change', () => {
    dev.seedFixed = seedFixed.checked;
    refresh();
  });
  const seedInp = h('input', { type: 'number', id: 'f-seed', min: 0, max: 4294967295, step: 1, value: String(dev.seed), inputmode: 'numeric' }) as HTMLInputElement;
  seedInp.addEventListener('change', () => {
    const n = Number(seedInp.value);
    dev.seed = Number.isFinite(n) ? Math.floor(Math.abs(n)) >>> 0 : dev.seed;
    seedInp.value = String(dev.seed);
    refresh();
  });

  const courseGroup = h(
    'div',
    { class: 'dev-group' },
    h('h3', {}, 'コースと乱数シード'),
    h('div', { class: 'field' }, h('label', { for: 'f-course' }, 'コースプリセット'), h('div', { class: 'ctl' }, courseSel)),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'f-dir' }, '正解方向の方式'),
      h('div', { class: 'ctl' }, dirSel),
      h('div', { class: 'meta' }, h('span', { class: 'st provisional' }, '仮値'), '方向の個性の分布・割合は仮設定（公式ソロは50:50案 Q-12）'),
    ),
    h('div', { class: 'field' }, h('label', { for: 'f-seedfixed' }, '乱数シードを固定'), h('div', { class: 'ctl' }, seedFixed)),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'f-seed' }, 'シード'),
      h('div', { class: 'ctl' }, seedInp, h('button', { type: 'button', class: 'btn small', onclick: () => ((dev.seed = randomSeed()), (seedInp.value = String(dev.seed)), refresh()) }, '乱数')),
    ),
  );

  const appGroup = h(
    'div',
    { class: 'dev-group' },
    h('h3', {}, '画面側（描画・入力）'),
    ...APP_TUNING_PARAMS.map((prm) => field(prm, dev.app, defaultAppTuning(), refresh, null)),
    // 扉の見た目の距離（開発者設定で遊ぶときだけ。通常プレイは既定の見た目）
    field(GATE_SPACING_PARAM, s, { gateSpacing: DEFAULT_GATE_SPACING }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の 1.6＝ユーザー決定）。何ゲート先まで表示するかは変わらない',
    }),
    field(GATE_HEIGHT_PARAM, s, { gateHeight: DEFAULT_GATE_HEIGHT }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。初期 1.4 は Claude の見た目の判断（扉の距離 1.6 で、手前の看板が次の扉の文字にかからない範囲）',
    }),
    field(CHOICE_POS_PARAM, s, { choicePos: DEFAULT_CHOICE_POS }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。初期は扉の上部（ユーザー「回答は、問題の下、扉の上のほうがいいかも」）。上のときは次の欄の高さ、下のときは「ゲートの高さ・選択肢が下のとき」を使う',
    }),
    field(GATE_TALL_TOP_PARAM, s, { gateTallTop: DEFAULT_GATE_TALL_TOP }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。初期 0.40（選択肢が上だと、次のゲートの看板と選択肢が手前のゲートの上に出ていないと読めない。どの画面でも読める上限 0.42 前後の少し下）',
    }),
    field(GATE_TALL_PARAM, s, { gateTall: DEFAULT_GATE_TALL }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。初期 0.74（次のゲートの看板と選択肢が、どの画面でも隠れずに見える範囲 0.73〜0.75 のまん中）。上げると次の看板の下が、下げると次の選択肢が手前に隠れる',
    }),
    field(GATE_WIDTH_PARAM, s, { gateWidth: DEFAULT_GATE_WIDTH }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。高さとは別。初期 0.84（大きな扉のまま、扉のあいだと両端に壁が見える）',
    }),
    field(GATE_FRAME_PARAM, s, { gateFrame: DEFAULT_GATE_FRAME }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。初期は細い枠＋扉2枚（ユーザー「全体薄いゲートみたいな」）。扉の高さ 0 では付かない',
    }),
    field(GATE_POST_PARAM, s, { gatePost: DEFAULT_GATE_POST }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。初期 0.035（細い枠）',
    }),
    field(GATE_WALL_ALPHA_PARAM, s, { gateWallAlpha: DEFAULT_GATE_WALL_ALPHA }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。初期 0（壁なしで扉のまわりから向こうが見える）。1 で以前の白い壁',
    }),
    field(GATE_DOOR_ALPHA_PARAM, s, { gateDoorAlpha: DEFAULT_GATE_DOOR_ALPHA }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。初期 1。下げると扉の面が透けて奥が見える（扉の文字はそのまま）',
    }),
    field(GATE_WINDOW_PARAM, s, { gateWindow: DEFAULT_GATE_WINDOW }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。初期 1（扉の上の部分ぜんぶが窓）。窓から奥のゲートが見える。奥の文字は窓の大きさに関係なく扉の上に描く',
    }),
    field(CHOICE_SIZE_PARAM, s, { choiceSize: DEFAULT_CHOICE_SIZE }, refresh, null, {
      status: 'provisional',
      note: '開発者設定で遊ぶときだけ効く（通常プレイは既定の見た目）。初期 1.4（扉の面に白い文字で大きく）。収まらない長い選択肢は少し詰めてから小さくする',
    }),
  );

  const enable = h('input', { type: 'checkbox', id: 'f-dev-on', checked: dev.enabled }) as HTMLInputElement;
  enable.addEventListener('change', () => {
    dev.enabled = enable.checked;
    refresh();
  });

  // ---- BGM（試聴用。ON/OFF・音量は通常プレイにも効く。「音：OFF」のときは鳴らない） ----
  const bgmOn = h('input', { type: 'checkbox', id: 'f-bgm-on', checked: s.bgmOn }) as HTMLInputElement;
  bgmOn.addEventListener('change', () => {
    s.bgmOn = bgmOn.checked;
    refresh();
  });
  const bgmVol = h('input', { type: 'range', id: 'f-bgm-volume', min: 0, max: 1, step: 0.05, value: String(s.bgmVolume) }) as HTMLInputElement;
  const bgmVolLabel = h('span', { class: 'unit' }, s.bgmVolume.toFixed(2));
  bgmVol.addEventListener('input', () => {
    s.bgmVolume = Math.round(Number(bgmVol.value) * 100) / 100;
    bgmVolLabel.textContent = s.bgmVolume.toFixed(2);
    p.onChange();
  });
  const bgmStat = h('div', { class: 'meta', id: 'bgm-status' }, p.bgmStatus?.() ?? '');
  if (p.bgmStatus) {
    const timer = setInterval(() => {
      if (!bgmStat.isConnected) return clearInterval(timer);
      bgmStat.textContent = p.bgmStatus!();
    }, 500);
  }
  const bgmGroup = h(
    'div',
    { class: 'dev-group' },
    h('h3', {}, 'BGM（試聴）'),
    h('div', { class: 'field' }, h('label', { for: 'f-bgm-on' }, 'BGM を鳴らす（「音：OFF」のときは鳴らない）'), h('div', { class: 'ctl' }, bgmOn)),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'f-bgm-volume' }, 'BGM の音量（初期 0.5）'),
      h('div', { class: 'ctl' }, bgmVol, bgmVolLabel),
      h('div', { class: 'meta' }, h('span', { class: 'st provisional' }, '仮値'), '効果音とのバランスは実機で要試聴（BGM 担当の確認事項1）'),
    ),
    bgmStat,
    p.bgmPreview ? h('button', { type: 'button', class: 'btn small', onclick: () => p.bgmPreview!() }, '試聴パネルを開く（BGM 担当の bgmPreview）') : null,
  );

  // ---- CPU 対戦（通常の画面からは外した。ユーザー決定 2026-12-01「人数合わせの bot の役割」。将来のオンライン対戦の bot 補充の確認用） ----
  const counts = Array.from({ length: VERSUS_MAX - VERSUS_MIN + 1 }, (_, i) => VERSUS_MIN + i);
  const ghostOn = h('input', { type: 'checkbox', id: 'f-ghost-on', checked: s.versusGhost.on }) as HTMLInputElement;
  ghostOn.addEventListener('change', () => ((s.versusGhost.on = ghostOn.checked), refresh(), rerender()));
  const ghostCount = h('input', { type: 'number', id: 'f-ghost-count', min: 0, max: GHOST_COUNT_MAX, step: 1, value: String(s.versusGhost.count), inputmode: 'numeric' }) as HTMLInputElement;
  ghostCount.addEventListener('change', () => {
    const n = Math.round(Number(ghostCount.value));
    s.versusGhost.count = Number.isFinite(n) ? Math.min(GHOST_COUNT_MAX, Math.max(0, n)) : s.versusGhost.count;
    refresh();
    rerender();
  });
  const ghostSeed = h('input', { type: 'checkbox', id: 'f-ghost-seed', checked: s.versusGhost.adoptSeed }) as HTMLInputElement;
  ghostSeed.addEventListener('change', () => ((s.versusGhost.adoptSeed = ghostSeed.checked), refresh()));
  // ゴースト・CPU の対戦中の見せ方（未確定・暫定の既定は「人と同じ」）とランクマッチの仮の待ち時間
  const lookChips = h(
    'div',
    { class: 'toggles', role: 'radiogroup', 'aria-label': '対戦中のゴースト・CPU の見せ方', id: 'f-ghost-look' },
    ...GHOST_LOOKS.map((l) =>
      h(
        'button',
        { type: 'button', role: 'radio', 'aria-checked': String(s.ghostLook === l.id), 'data-look': l.id, class: `chip${s.ghostLook === l.id ? ' on' : ''}`, title: l.note, onclick: () => ((s.ghostLook = l.id), refresh(), rerender()) },
        l.label,
        h('small', {}, l.note),
      ),
    ),
  );
  // 順位のルール（コアの VersusConfig の rankTie・survivor。比較用。既定 = コアの defaultVersusConfig）
  const vdef = defaultVersusConfig();
  const ruleChips = <K extends 'rankTie' | 'survivor'>(k: K, label: string, list: readonly { id: VersusConfig[K]; label: string; note: string }[]) => {
    const cur = s.versusRule[k];
    const set = (v: VersusConfig[K] | null) => {
      (s.versusRule as Record<K, VersusConfig[K] | null>)[k] = v;
      refresh();
      rerender();
    };
    const def = list.find((x) => x.id === vdef[k]);
    return h(
      'div',
      { class: 'odev-row' },
      h('p', { class: 'odev-label' }, label),
      h(
        'div',
        { class: 'toggles', role: 'radiogroup', 'aria-label': label, id: `f-vrule-${k}` },
        h('button', { type: 'button', role: 'radio', 'aria-checked': String(cur === null), class: `chip${cur === null ? ' on' : ''}`, onclick: () => set(null) }, '既定', h('small', {}, def?.label ?? String(vdef[k]))),
        ...list.map((x) =>
          h('button', { type: 'button', role: 'radio', 'aria-checked': String(cur === x.id), 'data-rule': x.id, class: `chip${cur === x.id ? ' on' : ''}`, title: x.note, onclick: () => set(x.id) }, x.label, h('small', {}, x.note)),
        ),
      ),
      ((st) => (st ? h('div', { class: 'meta' }, h('span', { class: `st ${st.status}` }, st.status === 'fixed' ? '確定' : st.status === 'provisional' ? '仮値' : '提案'), st.note) : null))(VERSUS_PARAM_STATUS[k]),
    );
  };
  // CPU の動き（Q-44 の 24、VERSUS_RULE_VERSION 5）：動き方のチップと、強さごとの値（空欄＝コアの既定）。今は開発者画面の CPU 対戦だけに効く
  const vstat = (k: string) => ((st) => (st ? h('div', { class: 'meta' }, h('span', { class: `st ${st.status}` }, st.status === 'fixed' ? '確定' : st.status === 'provisional' ? '仮値' : '提案'), st.note) : null))(VERSUS_PARAM_STATUS[k]);
  const curStyle = s.versusRule.cpuStyle ?? null;
  const setStyle = (v: VersusConfig['cpuStyle'] | null) => ((s.versusRule.cpuStyle = v), refresh(), rerender());
  const styleList: { id: VersusConfig['cpuStyle']; label: string; note: string }[] = [
    { id: 'human', label: '人らしく', note: '決める時間がばらつき、ときどき迷う（版5）' },
    { id: 'plain', label: '版4までの動き', note: '読み終えたらすぐ・迷わない（比べる用）' },
  ];
  const cpuStyleRow = h(
    'div',
    { class: 'odev-row' },
    h('p', { class: 'odev-label' }, 'CPU の動き方'),
    h(
      'div',
      { class: 'toggles', role: 'radiogroup', 'aria-label': 'CPU の動き方', id: 'f-vrule-cpuStyle' },
      h('button', { type: 'button', role: 'radio', 'aria-checked': String(curStyle === null), class: `chip${curStyle === null ? ' on' : ''}`, onclick: () => setStyle(null) }, '既定', h('small', {}, styleList.find((x) => x.id === vdef.cpuStyle)?.label ?? vdef.cpuStyle)),
      ...styleList.map((x) =>
        h('button', { type: 'button', role: 'radio', 'aria-checked': String(curStyle === x.id), 'data-rule': x.id, class: `chip${curStyle === x.id ? ' on' : ''}`, title: x.note, onclick: () => setStyle(x.id) }, x.label, h('small', {}, x.note)),
      ),
    ),
    vstat('cpuStyle'),
  );
  const cpuInput = (lv: (typeof CPU_LEVELS)[number], t: (typeof CPU_TUNABLES)[number]) => {
    const cur = s.versusRule.cpu?.[lv]?.[t.key];
    const input = h('input', {
      type: 'number',
      id: `f-vcpu-${lv}-${t.key}`,
      min: t.lo,
      max: t.hi,
      step: t.step,
      value: cur === undefined ? '' : String(cur),
      placeholder: String(vdef.cpu[lv][t.key]),
      inputmode: t.int ? 'numeric' : 'decimal',
      'aria-label': `${CPU_LEVEL_LABEL[lv]}：${t.label}`,
    }) as HTMLInputElement;
    input.addEventListener('change', () => {
      const txt = input.value.trim();
      const n = Number(txt);
      const all = { ...(s.versusRule.cpu ?? {}) };
      const one = { ...(all[lv] ?? {}) };
      if (txt === '' || !Number.isFinite(n)) delete one[t.key];
      else one[t.key] = ((x) => (t.int ? Math.round(x) : Math.round(x * 1000) / 1000))(Math.min(t.hi, Math.max(t.lo, n)));
      if (Object.keys(one).length > 0) all[lv] = one;
      else delete all[lv];
      s.versusRule.cpu = all;
      refresh();
      rerender();
    });
    return input;
  };
  const cpuTable = h(
    'table',
    { class: 'vcpu-table', id: 'f-vcpu' },
    h('thead', {}, h('tr', {}, h('th', {}, ''), ...CPU_LEVELS.map((lv) => h('th', {}, CPU_LEVEL_LABEL[lv])))),
    h(
      'tbody',
      {},
      ...CPU_TUNABLES.map((t) => h('tr', {}, h('th', { scope: 'row' }, t.label, h('small', {}, `${t.lo}〜${t.hi}`)), ...CPU_LEVELS.map((lv) => h('td', {}, cpuInput(lv, t))))),
    ),
  );
  const cpuChanged = Object.keys(s.versusRule.cpu ?? {}).length > 0;
  const versusGroup = p.onVersus
    ? h(
        'div',
        { class: 'dev-group', id: 'dev-versus' },
        h('h3', {}, 'CPU 対戦（bot の確認用）'),
        h(
          'div',
          { class: 'toggles players-chips', role: 'radiogroup', 'aria-label': '対戦の人数' },
          ...counts.map((n) =>
            h('button', { type: 'button', role: 'radio', 'aria-checked': String(s.versusPlayers === n), 'data-players': n, class: `chip${s.versusPlayers === n ? ' on' : ''}`, onclick: () => ((s.versusPlayers = n), refresh(), rerender()) }, `${n}人`),
          ),
        ),
        h('h4', {}, 'ゴースト（ランキングの記録から作る bot・試作）'),
        h('div', { class: 'field' }, h('label', { for: 'f-ghost-on' }, 'ゴーストを混ぜる'), h('div', { class: 'ctl' }, ghostOn)),
        h(
          'div',
          { class: 'field' },
          h('label', { for: 'f-ghost-count' }, '何人をゴーストにするか'),
          h('div', { class: 'ctl' }, ghostCount, h('span', { class: 'unit' }, '人')),
          h('div', { class: 'meta' }, h('span', { class: 'st provisional' }, '仮値'), `相手の人数（${s.versusPlayers - 1}人）を超えた分・記録が足りない分は普通の CPU。記録は対戦の前に取る（プレイ中は通信しない）`),
        ),
        h(
          'div',
          { class: 'field' },
          h('label', { for: 'f-ghost-seed' }, '案B：1人目のゴーストの記録と同じコース（シード）で対戦する'),
          h('div', { class: 'ctl' }, ghostSeed),
          h('div', { class: 'meta' }, h('span', { class: 'st proposal' }, '提案'), 'ON なら1人目は記録をそのまま再生（ghost-replay）、ほかは記録の傾向でまねる（ghost-mimic）。OFF でも同じシードの記録があれば優先して取る（めったにない）。「開発者設定で遊ぶ」が ON だと設定が記録と違うので再生にはならない'),
        ),
        h('button', { type: 'button', class: 'btn small', id: 'btn-dev-versus', onclick: () => p.onVersus!(s.versusPlayers) }, `CPU 対戦を始める（あなた＋${s.versusGhost.on && s.versusGhost.count > 0 ? `ゴースト最大${Math.min(s.versusGhost.count, s.versusPlayers - 1)}人＋` : ''}CPU）`),
        p.ghostInfo?.() ? h('p', { class: 'note', id: 'dev-ghost-info' }, `前回のゴースト：${p.ghostInfo()}`) : null,
        h('p', { class: 'note' }, 'CPU の強さは混ざります（選べない）。対戦の記録は自己ベスト・ランキング・正解率に入りません。「開発者設定で遊ぶ」が ON ならその設定で走ります'),
        h('h4', {}, '対戦の順位のルール（比べる用）'),
        ruleChips('rankTie', 'ゲート数もスコアも同じ人', RANK_TIES),
        ruleChips('survivor', '最後の1人', SURVIVORS),
        h('p', { class: 'note' }, '順位は通過ゲート数 → スコア（VERSUS_RULE_VERSION 3）。CPU 対戦に効く。「既定」以外を選ぶと、ランクマッチ・プライベートルームにも渡す（手元の通信先が ALLOW_DEV_PREFS=1 のときだけ効く。部屋ごとの値：プライベートルームはホスト、ランクマッチはその部屋の最初の人。docs/online-design.md 16.9）'),
        h('h4', {}, 'CPU の動き（Q-44 の 24・VERSUS_RULE_VERSION 5。比べる用）'),
        cpuStyleRow,
        h('p', { class: 'note' }, '強さごとの値（空欄＝コアの既定。薄い数字が既定）。上4つは「人らしく」のときだけ効く。正答率の3つは、強さの差を試す用'),
        cpuTable,
        vstat('cpu.*.decide*/waver'),
        vstat('cpu.*'),
        cpuChanged ? h('button', { type: 'button', class: 'btn small', id: 'btn-vcpu-reset', onclick: () => ((s.versusRule.cpu = {}), refresh(), rerender()) }, 'CPU の値をすべて既定に戻す') : null,
        h('p', { class: 'note' }, '今は開発者画面の CPU 対戦（と、つながらないときの端末だけのランクマッチ）に効く。ランクマッチ・プライベートルームの部屋には渡さない（部屋に渡すかは、通信の担当の⑤の作業のあとで相談）'),
        h('h4', {}, 'この CPU 対戦での、対戦中のゴースト・CPU の見せ方'),
        lookChips,
        h(
          'div',
          { class: 'meta' },
          h('span', { class: 'st provisional' }, '仮値'),
          '未確定（O-14）。暫定の既定は「人と同じ」（対戦中は動物だけ、結果画面でゴースト・CPU と明示）。「印をつける」はゴーストの顔が少し透けて点線の枠・元の順位の札。ランクマッチ・プライベートルームは、対戦の設定 rankedBotDisplay（src/online/config.ts）が明かした分だけを出す（通信がつながらないときの端末だけのランクマッチも同じ値。待ち時間も rankedWaitMs）',
        ),
      )
    : null;

  root.replaceChildren(
    h(
      'div',
      { class: 'panel wide' },
      h('div', { class: 'dev-head' }, h('h2', {}, '開発者画面'), h('button', { type: 'button', class: 'btn primary', onclick: () => p.onClose() }, '閉じる')),
      h('label', { class: 'switch', for: 'f-dev-on' }, enable, '開発者設定で遊ぶ（記録は通常の自己ベストと別。プレイ中は「開発者設定」と表示）'),
      h('p', { class: 'note' }, '値の状態：', h('span', { class: 'st fixed' }, '確定'), h('span', { class: 'st provisional' }, '仮値'), h('span', { class: 'st proposal' }, '提案'), '（config.ts の PARAM_STATUS）。● は既定から変えた項目。値は入力欄を離れたときに反映・保存されます。'),
      h(
        'div',
        { class: 'dev-group' },
        h('h3', {}, 'テンポのプリセット（比較用）'),
        h(
          'p',
          { class: 'note' },
          '通常プレイは「標準・最初広め・加速強め」の1つだけ（ユーザー決定 2026-12-01）。以前タイトルで選べたテンポ・時間の間隔は、ここで開発者設定のテンポに読み込んで比べる（下の欄の値が置きかわる）。コースは「コース・シード」の欄で選ぶ。',
        ),
        // B/C を同じシードで比べる試遊のため：開発者設定を一般向けの設定（officialConfig・コース mix・試遊パターン ① 既定）にそろえる。そのあと判定方式とシードを変える
        h(
          'button',
          {
            type: 'button',
            class: 'btn small',
            id: 'btn-load-official',
            onclick: () => {
              applyOfficialToDev(s);
              refresh();
              rerender();
              toast('一般向けの設定を読み込みました（判定 B・コース ミックス）。判定方式とシードは下の欄で', 2500);
            },
          },
          '一般向けの設定を読み込む（B/C を比べる試遊用）',
        ),
        h(
          'div',
          { class: 'chips' },
          ...TEMPO_ORDER.flatMap((tid) =>
            INTERVAL_OPTIONS.map((o) => {
              const c = applyInterval(o.id, defaultConfig(tid));
              const on =
                dev.cfg.tempo.initialIntervalMs === c.tempo.initialIntervalMs &&
                dev.cfg.tempo.minIntervalMs === c.tempo.minIntervalMs &&
                dev.cfg.tempo.levelStepGates === c.tempo.levelStepGates &&
                dev.cfg.speedMultStep === c.speedMultStep;
              return h(
                'button',
                {
                  type: 'button',
                  class: `chip${on ? ' on' : ''}`,
                  'data-tempo-preset': `${tid}-${o.id}`,
                  onclick: () => {
                    dev.cfg.tempo = { ...c.tempo };
                    dev.cfg.speedMultStep = c.speedMultStep;
                    refresh();
                    rerender();
                  },
                },
                `${TEMPO_PRESETS[tid].label}・${o.label}`,
                h('small', {}, `${c.tempo.initialIntervalMs / 1000}→${c.tempo.minIntervalMs / 1000}秒・${c.tempo.levelStepGates}問・増分${c.speedMultStep}`),
              );
            }),
          ),
        ),
      ),
      h(
        'div',
        { class: 'dev-group' },
        h('h3', {}, '試遊パターン（Q-26 のバランス比較）'),
        playtestChips(s, () => (refresh(), rerender())),
        h(
          'p',
          { class: 'note' },
          playtestPattern(s.playtest).barrier ? 'このパターンのバリアの値が、下の「バリア 初期／最大」より優先されます。' : '',
          '開発者設定で遊ぶときだけ効きます（通常プレイは1つの設定＝① 既定）。自己ベストはパターンごとに別です。',
        ),
        h('h4', {}, '③④ 序盤やさしめの値'),
        ...EARLY_EASY_PARAMS.map((prm) =>
          field(prm, dev.early, EARLY_EASY_DEFAULT, refresh, null, {
            status: 'provisional',
            note:
              prm.path === 'levels'
                ? '仮値。0 にすると序盤なし（ただし③④の設定ハッシュは①②と別のまま）'
                : '仮値。小さいほど難易度1だけで出せるが序盤の再出題が増える（いきもの漢字：3で5ゲート以内の再出題48%、4で35%・難易度2が少し混ざる）。実際の値は表示ゲート数以上に広げる',
          }),
        ),
        h('p', { class: 'note' }, 'この2つは「開発者設定で遊ぶ」が ON のときだけ使います。OFF の③④は既定（levels 3・minRecent 3）。'),
      ),
      checks,
      h('div', { class: 'dev-group' }, h('h3', {}, '計算値'), calc),
      ...groups,
      courseGroup,
      appGroup,
      bgmGroup,
      phase4Group(s, refresh, rerender),
      p.playtest ? playtestGroup(s, p.playtest, refresh, rerender) : null,
      versusGroup,
      onlineDevGroup(s, refresh, rerender),
      h(
        'div',
        { class: 'row-btns' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn small',
            onclick: () => {
              const on = dev.enabled;
              s.dev = defaultDevSettings();
              s.dev.enabled = on;
              refresh();
              rerender();
            },
          },
          'すべて既定に戻す',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn small',
            onclick: async () => toast((await copyText(JSON.stringify(dev, null, 2))) ? '開発者設定（JSON）をコピーしました' : 'コピーできませんでした'),
          },
          '設定をコピー',
        ),
      ),
      h('p', { class: 'note' }, `PARAM_STATUS の項目：${Object.keys(PARAM_STATUS).join('、')}`),
    ),
  );
  renderCalc(calc, s, p.screen());
  renderChecks(checks, s);
}

function fmtVal(v: unknown): string {
  if (Array.isArray(v)) return formatPattern(v as string[]);
  return String(v);
}

function renderChecks(el: HTMLElement, s: Settings): void {
  const msgs = [...checkGameConfig(s.dev.cfg), ...checkCourseConfig(fitCourseToView(buildCourseConfig(s.dev.coursePreset, s.dev.direction), s.dev.cfg))];
  el.replaceChildren(
    ...msgs.map((m) => h('div', { class: m.level === 'error' ? 'err-box' : 'warn-box' }, m.level === 'error' ? h('b', {}, 'エラー：') : '注意：', m.msg)),
  );
}

/** 計算値：速度上限レベル、最短間隔での1問の表示時間、遠端の文字px、報酬の必要数、レベル表 */
function renderCalc(el: HTMLElement, s: Settings, scr: { W: number; H: number; top: number; bottom: number }): void {
  const cfg: GameConfig = s.dev.cfg;
  const tempo = new Tempo(cfg);
  const game = new Game(cfg, { get: () => { throw new Error('unused'); } }, tempo);
  const cap = tempo.speedCapLevel(500);
  const capGate = cap === null ? null : cap * cfg.tempo.levelStepGates;
  const ahead = cfg.view.gatesAhead;
  const L = computeLayout(scr.W, scr.H, { ...spacedView(cfg.view, s.gateSpacing), doorScale: s.gateHeight, doorTall: s.gateTall > 0 && s.choicePos === 'top' ? s.gateTallTop : s.gateTall, choiceTop: s.choicePos === 'top', doorWidth: s.gateWidth, choiceScale: s.choiceSize, wall: s.gateFrame === 'frame', windowSize: s.gateWindow, wallAlpha: s.gateWallAlpha, postWidth: s.gatePost, doorAlpha: s.gateDoorAlpha }, { top: scr.top, bottom: scr.bottom });
  const far = farFontInfo(L);
  const deadline = cfg.judge.mode === 'B' ? Math.round(cfg.judge.thresholdB * cfg.moveMs) : 0;
  const reqs = Array.from({ length: 7 }, (_, n) => requiredFor(n, cfg.reward));
  const presetN = buildCourseConfig(s.dev.coursePreset, s.dev.direction).history.avoidRecentQuestions;
  const recentN = fitCourseToView(buildCourseConfig(s.dev.coursePreset, s.dev.direction), cfg).history.avoidRecentQuestions;
  const earlyUsed = playtestPattern(s.playtest).earlyEasy ? makeSpec({ ...s, dev: { ...s.dev, enabled: true } }).courseCfg.early : undefined;

  const rows: HTMLElement[] = [];
  const shown = new Set<number>();
  for (let lv = 0; lv < 15; lv++) shown.add(lv);
  if (cap !== null) for (let lv = Math.max(0, cap - 1); lv <= cap + 1; lv++) shown.add(lv);
  let prevLv = -1;
  for (const lv of [...shown].sort((a, b) => a - b)) {
    if (lv !== prevLv + 1) rows.push(h('tr', {}, h('td', { colspan: 7 }, '…')));
    prevLv = lv;
    const st = tempo.state(lv);
    const g0 = lv * cfg.tempo.levelStepGates;
    rows.push(
      h(
        'tr',
        {},
        h('td', {}, `Lv${lv + 1}`),
        h('td', {}, st.raised ? LEVEL_UP_LABEL[st.raised] : lv === 0 ? '—' : '（なし）'),
        h('td', {}, `${st.intervalMs}`),
        h('td', {}, `×${(tempo.speedMult100(st) / 100).toFixed(2)}`),
        h('td', {}, `${st.q}/${st.c}`),
        h('td', {}, `${g0 + 1}`),
        h('td', {}, fmtTime(game.gateTime(g0))),
      ),
    );
  }
  let spec: ReturnType<typeof prepareRun> | null = null;
  try {
    spec = prepareRun({ ...makeSpec({ ...s, dev: { ...s.dev, enabled: true, seedFixed: true } }) });
  } catch {
    spec = null;
  }

  el.replaceChildren(
    h(
      'ul',
      {},
      h(
        'li',
        {},
        '同じ問題を避ける範囲：直近 ',
        h('b', {}, `${recentN}ゲート`),
        recentN === presetN ? `（コース設定 ${presetN}）` : `（コース設定 ${presetN} → 表示 ${ahead}ゲート＋1 に合わせて広げた）`,
      ),
      earlyUsed
        ? h(
            'li',
            {},
            '序盤やさしめ：',
            h('b', {}, earlyUsed.levels === 0 ? '序盤なし' : `Lv1〜${earlyUsed.levels} は難易度1を狙う・避ける最小範囲 ${earlyUsed.minRecent}ゲート`),
            earlyUsed.minRecent !== s.dev.early.minRecent ? `（設定 ${s.dev.early.minRecent} → 表示 ${ahead}ゲートに合わせて広げた）` : '',
          )
        : null,
      h('li', {}, '速度上限に達するレベル：', h('b', {}, cap === null ? '到達しない' : `Lv${cap + 1}（ゲート${(capGate ?? 0) + 1}・約${fmtTime(game.gateTime(capGate ?? 0))}）`)),
      h(
        'li',
        {},
        `1問の表示時間（${ahead}ゲート先から足元まで）：最初 `,
        h('b', {}, `${((ahead * cfg.tempo.initialIntervalMs) / 1000).toFixed(2)}秒`),
        '・最短間隔 ',
        h('b', {}, `${((ahead * Math.min(cfg.tempo.minIntervalMs, cfg.tempo.initialIntervalMs)) / 1000).toFixed(2)}秒`),
      ),
      h(
        'li',
        {},
        cfg.judge.mode === 'B'
          ? `B方式：止まっている状態からは通過の ${deadline}ms 前までに入力（θ${cfg.judge.thresholdB}×${cfg.moveMs}ms）。最短間隔では前のゲート通過後 ${Math.max(0, cfg.tempo.minIntervalMs - deadline)}ms 以内`
          : 'C方式：通過の直前（1ms前）までの入力が判定に入る',
      ),
      h(
        'li',
        {},
        `遠端（${ahead}ゲート先・扉の距離 ${gateSpacingName(s.gateSpacing)}）の文字（この画面 ${Math.round(scr.W)}×${Math.round(scr.H)}）：問題 `,
        h('b', {}, `${far.question.toFixed(1)}px`),
        far.question < cfg.view.minFontPx ? `→ ${far.clampedQuestion}px に切り上げ` : '',
        '・選択肢 ',
        h('b', {}, `${far.choice.toFixed(1)}px`),
        far.choice < cfg.view.minFontPx ? `→ ${far.clampedChoice}px に切り上げ` : '',
      ),
      h('li', {}, `報酬の必要正解数：${reqs.join(', ')}…`),
      h(
        'li',
        {},
        '開始前チェック（シード ',
        String(s.dev.seed),
        '、先頭60ゲート）：',
        spec === null ? '—' : spec.ok ? h('b', {}, 'OK') : h('b', { style: 'color:#e5484d' }, `${spec.title}：${spec.messages.join(' / ')}`),
      ),
    ),
    h(
      'table',
      {},
      h('tr', {}, h('th', {}, 'レベル'), h('th', {}, '上がった'), h('th', {}, '間隔ms'), h('th', {}, '速度倍率'), h('th', {}, '問/選'), h('th', {}, '開始ゲート'), h('th', {}, '時刻')),
      ...rows,
    ),
  );
}

// ---- 通信の対戦の値（オンライン担当の DevPrefs。docs/online-design.md 14.3。試遊で比べる） ----

const ONLINE_ENUM_LABEL: Record<string, string> = {
  delayed: '遅らせる',
  live: 'すぐ全部',
  passed: '自分が通ったゲートまで',
  none: '見せない',
  real: '本当の動き',
  judged: '判定レーンだけ',
  result: '結果で明かす',
  always: '始めから明かす',
  never: '明かさない',
  personal: '人ごと（往復時間から）',
  fixed: '全員同じ（graceMs）',
  gradual: 'だんだん入ってくる',
  atEnd: '時間になったらまとめて',
  last: '最後に入った bot',
  first: '最初に入った bot',
  random: 'ばらばら',
  even: 'ほぼ一定',
};
/** 同じ値の名前が項目によって違うもの（turnstile の always は「並ぶたび」） */
const TURNSTILE_LABEL: Record<string, string> = { always: '並ぶたび', newDevice: '新しい端末だけ', off: '確かめない' };
/** bot らしさの印（Q-53 ⑥）の調べ方 */
const BOT_CHECK_LABEL: Record<string, string> = { count: '印をつけて数える', off: '調べない' };

/**
 * 試遊の記録（Phase 5。ユーザー決定 2026-12-10「端末に保存し、手で書き出す。サーバーへは送らない」）。
 * ひとりで遊ぶたびに1つ保存。書き出しは PlaytestExport の JSON ファイル。名前・時刻・自由記入は持たない
 */
function playtestGroup(s: Settings, pt: NonNullable<DevProps['playtest']>, refresh: () => void, rerender: () => void): HTMLElement {
  const d = defaultPlaytestLog();
  const i = pt.info();
  const ask = h('input', { type: 'checkbox', id: 'f-playtest-survey', checked: s.playtestLog.survey }) as HTMLInputElement;
  ask.addEventListener('change', () => ((s.playtestLog.survey = ask.checked), refresh()));
  const num = (id: string, label: string, get: () => number, put: (v: number) => void, lo: number, hi: number, unit: string) => {
    const input = h('input', { type: 'number', id, min: lo, max: hi, step: 1, value: String(get()), inputmode: 'numeric' }) as HTMLInputElement;
    input.addEventListener('change', () => {
      const n = Number(input.value);
      if (Number.isFinite(n)) put(Math.round(Math.min(hi, Math.max(lo, n))));
      input.value = String(get());
      refresh();
    });
    return h('div', { class: 'field' }, h('label', { for: id }, label), h('div', { class: 'ctl' }, input, h('span', { class: 'unit' }, unit)), h('div', { class: 'meta' }, h('span', { class: 'st provisional' }, '仮値'), '超えたら古い記録から消す'));
  };
  return h(
    'div',
    { class: 'dev-group', id: 'dev-playtest' },
    h('h3', {}, '試遊の記録'),
    h('p', { class: 'note' }, 'ひとりで遊び終わるたびに、この端末に1つ保存します（対戦は入れません）。どこにも送りません。名前・時刻・自由記入は入れません。'),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'f-playtest-survey' }, '試遊の感想を聞く（結果画面で 1〜5。答えなくても進める）'),
      h('div', { class: 'ctl' }, ask),
      h('div', { class: 'meta' }, h('span', { class: 'st provisional' }, '仮値'), `初期 ${d.survey ? 'ON' : 'OFF'}。ユーザー決定 2026-12-10「開発者画面で ON にしたときだけ」。この端末で ON にすると、通常プレイの結果画面にも出る`),
    ),
    h('p', { class: 'meta', id: 'playtest-info' }, `今の記録：${i.count}件（${Math.ceil(i.chars / 1000)}千文字）・次の番号 ${i.next}`),
    h(
      'div',
      { class: 'row-btns' },
      h('button', { type: 'button', class: 'btn small', id: 'btn-playtest-export', disabled: i.count === 0, onclick: () => pt.exportFile() }, '試遊の記録を書き出す'),
      h(
        'button',
        {
          type: 'button',
          class: 'btn small',
          id: 'btn-playtest-clear',
          disabled: i.count === 0,
          onclick: () => {
            if (!confirm(`試遊の記録 ${i.count}件をこの端末から消します。元に戻せません（書き出したファイルは残ります）。`)) return;
            pt.clear();
            rerender();
          },
        },
        '消す',
      ),
    ),
    num('f-playtest-max', '保存する件数の上限', () => s.playtestLog.maxRecords, (v) => (s.playtestLog.maxRecords = v), 1, 2000, `件（初期 ${d.maxRecords}）`),
    num('f-playtest-chars', '保存する文字数の上限', () => s.playtestLog.maxChars, (v) => (s.playtestLog.maxChars = v), 50_000, 4_500_000, `文字（初期 ${d.maxChars.toLocaleString('ja-JP')}。端末の保存はおよそ500万文字まで）`),
  );
}

/**
 * Phase 4（見た目・音・操作。ユーザー決定 2026-12-10。値はすべて仮値）：性能の表示・画質・ジャンルがすぐ切り替わるコースの背景・効果音の音量・ボタン・振動
 */
function phase4Group(s: Settings, refresh: () => void, rerender: () => void): HTMLElement {
  const dp = defaultPerf();
  const db = defaultBgSwitch();
  const prov = (note: string) => h('div', { class: 'meta' }, h('span', { class: 'st provisional' }, '仮値'), note);
  const hud = h('input', { type: 'checkbox', id: 'f-perf-hud', checked: s.perf.hud }) as HTMLInputElement;
  hud.addEventListener('change', () => ((s.perf.hud = hud.checked), refresh()));
  const numField = (id: string, label: string, get: () => number, put: (v: number) => void, lo: number, hi: number, unit: string, note: string) => {
    const input = h('input', { type: 'number', id, min: lo, max: hi, step: 1, value: String(get()), inputmode: 'numeric' }) as HTMLInputElement;
    input.addEventListener('change', () => {
      const n = Number(input.value);
      if (Number.isFinite(n)) put(Math.round(Math.min(hi, Math.max(lo, n))));
      input.value = String(get());
      refresh();
    });
    return h('div', { class: 'field' }, h('label', { for: id }, label), h('div', { class: 'ctl' }, input, h('span', { class: 'unit' }, unit)), prov(note));
  };
  const chipRow = <T extends string>(id: string, label: string, list: readonly { id: T; label: string; note?: string }[], cur: T, put: (v: T) => void, note: string) =>
    h(
      'div',
      { class: 'odev-row' },
      h('p', { class: 'odev-label' }, label),
      h(
        'div',
        { class: 'toggles', role: 'radiogroup', 'aria-label': label, id },
        ...list.map((x) =>
          h(
            'button',
            { type: 'button', role: 'radio', 'aria-checked': String(cur === x.id), 'data-v': x.id, class: `chip${cur === x.id ? ' on' : ''}`, title: x.note ?? '', onclick: () => (put(x.id), refresh(), rerender()) },
            x.label,
            x.note ? h('small', {}, x.note) : null,
          ),
        ),
      ),
      prov(note),
    );
  const sfxVol = h('input', { type: 'range', id: 'f-sfx-volume-dev', min: 0, max: 1, step: 0.05, value: String(s.sfxVolume) }) as HTMLInputElement;
  const sfxLabel = h('span', { class: 'unit' }, s.sfxVolume.toFixed(2));
  sfxVol.addEventListener('input', () => {
    s.sfxVolume = Math.round(Number(sfxVol.value) * 100) / 100;
    sfxLabel.textContent = s.sfxVolume.toFixed(2);
    refresh();
  });
  return h(
    'div',
    { class: 'dev-group', id: 'dev-phase4' },
    h('h3', {}, '見た目・音・操作（Phase 4）'),
    h('h4', {}, '性能'),
    h('div', { class: 'field' }, h('label', { for: 'f-perf-hud' }, '画面の左下に FPS・フレーム時間を出す（プレイ中だけ測る）'), h('div', { class: 'ctl' }, hud)),
    chipRow('f-perf-quality', '画質', QUALITY_CHOICES, s.perf.quality, (v) => (s.perf.quality = v), '性能の目標：60fps、古い端末で 30fps 以上（ユーザー決定 2026-12-10）。自動は下げるだけで、ページを開き直すと「高」から'),
    numField('f-perf-window', '自動：何ミリ秒ごとに平均を見るか', () => s.perf.windowMs, (v) => (s.perf.windowMs = v), 500, 20_000, `ms（初期 ${dp.windowMs}）`, '短いと、一瞬の重さで下がりやすい'),
    numField('f-perf-down', '自動：平均のフレーム時間がこれを超えたら1段下げる', () => s.perf.downMs, (v) => (s.perf.downMs = v), 12, 100, `ms（初期 ${dp.downMs} ≒ 45fps）`, '60fps は 16.7ms、30fps は 33.3ms'),
    numField('f-perf-work', '自動：ただし1フレームの処理（計算＋描画）の平均がこれ未満なら下げない', () => s.perf.workMs, (v) => (s.perf.workMs = v), 0, 100, `ms（初期 ${dp.workMs}）`, '省電力モードの 30fps など、処理が軽いのに間隔だけ長いときは、画質を下げても速くならないので下げない'),
    h('h4', {}, '背景'),
    chipRow(
      'f-bg-switch',
      'ジャンルがすぐ切り替わるコースの背景',
      [
        { id: 'keep' as const, label: '色はそのまま', note: '空・地面・道の色と景色は最初のジャンル。小物だけ変える' },
        { id: 'follow' as const, label: '色も変える', note: '前の作り（ゆっくり混ぜる）' },
      ],
      s.bgSwitch.mode,
      (v) => (s.bgSwitch.mode = v),
      'ユーザー決定 2026-12-10「毎問切り替えのときは空・地面の色はそのまま、小物だけ変える」',
    ),
    numField('f-bg-every', '「すぐ切り替わる」とみなす間隔（この問数ごと以下）', () => s.bgSwitch.every, (v) => (s.bgSwitch.every = v), 1, 20, `問（初期 ${db.every}。毎問はいつも含む）`, '今のプリセットは5問・10問ごとなので、初期値では色も変わる'),
    h('h4', {}, '音・操作'),
    h('div', { class: 'field' }, h('label', { for: 'f-sfx-volume-dev' }, '効果音の音量（初期 1＝今までの大きさ。タイトル画面にもつまみ）'), h('div', { class: 'ctl' }, sfxVol, sfxLabel), prov('BGM の音量は上の BGM の欄（別のつまみ。ユーザー決定 2026-12-10）')),
    h('p', { class: 'note' }, `ボタンの大きさ：${s.buttonSize === 'large' ? '大きい' : 'ふつう'}・振動：${s.vibrate ? 'ON' : 'OFF'}（タイトル画面で切り替える）`),
  );
}

/**
 * 待ち画面で、ほかの参加者の動物を見せるか（画面だけの設定。上の「この値を使う」に関係なくいつも効く。仮：ランクマッチは隠す・ルームは見せる）
 */
function waitAnimalsRows(s: Settings, refresh: () => void, rerender: () => void): HTMLElement {
  const d = defaultWaitAnimals();
  const row = (k: keyof WaitAnimalSettings, label: string) =>
    h(
      'div',
      { class: 'odev-row' },
      h('p', { class: 'odev-label' }, label),
      h(
        'div',
        { class: 'toggles', role: 'radiogroup', 'aria-label': label, id: `f-wait-animals-${k}` },
        ...WAIT_ANIMAL_REVEALS.map((x) =>
          h(
            'button',
            {
              type: 'button',
              role: 'radio',
              'aria-checked': String(s.waitAnimals[k] === x.id),
              'data-v': x.id,
              class: `chip${s.waitAnimals[k] === x.id ? ' on' : ''}`,
              title: x.note,
              onclick: () => ((s.waitAnimals[k] = x.id), refresh(), rerender()),
            },
            x.label,
            h('small', {}, d[k] === x.id ? `${x.note}（既定）` : x.note),
          ),
        ),
      ),
      h('div', { class: 'meta' }, h('span', { class: 'st provisional' }, '仮値'), 'ユーザーの感想（2026-12-09）からの仮の決め方。自分の動物はいつも見せる。画面で隠すだけ'),
    );
  return h(
    'div',
    { id: 'f-wait-animals' },
    h('h4', {}, '待ち画面の動物の見せ方（この画面だけ。いつも効く）'),
    row('ranked', 'ランクマッチ（端末だけのときも）'),
    row('room', 'プライベートルームの待合室'),
  );
}

/** 開発者画面：通信の対戦（ランクマッチ・プライベートルーム）に渡す値。空欄・「既定」はサーバーの既定 */
function onlineDevGroup(s: Settings, refresh: () => void, rerender: () => void): HTMLElement {
  const od = s.onlineDev;
  const d = defaultOnlineConfig();
  const set = (k: keyof DevPrefs, v: DevPrefs[keyof DevPrefs] | undefined) => {
    const next = { ...od.prefs } as Record<string, unknown>;
    if (v === undefined) delete next[k];
    else next[k] = v;
    od.prefs = next as DevPrefs;
    refresh();
    rerender();
  };
  const meta = (k: keyof DevPrefs) => h('div', { class: 'meta' }, h('span', { class: `st ${ONLINE_PARAM_STATUS[k].status}` }, ONLINE_PARAM_STATUS[k].status === 'proposal' ? '提案' : '仮値'), ONLINE_PARAM_STATUS[k].note);
  const chips = (k: 'laneShowOut' | 'laneShowRunning' | 'laneStyle' | 'rankedBotDisplay' | 'inputWindow' | 'turnstile' | 'rankedBotJoin' | 'rankedBotSwap' | 'rankedBotTiming' | 'botCheck', label: string, xs: readonly string[], labels: Record<string, string> = ONLINE_ENUM_LABEL) =>
    h(
      'div',
      { class: 'odev-row' },
      h('p', { class: 'odev-label' }, label),
      h(
        'div',
        { class: 'toggles', role: 'radiogroup', 'aria-label': label, id: `f-odev-${k}` },
        h('button', { type: 'button', role: 'radio', 'aria-checked': String(od.prefs[k] === undefined), class: `chip${od.prefs[k] === undefined ? ' on' : ''}`, onclick: () => set(k, undefined) }, '既定', h('small', {}, labels[d[k]] ?? d[k])),
        ...xs.map((x) =>
          h('button', { type: 'button', role: 'radio', 'aria-checked': String(od.prefs[k] === x), 'data-v': x, class: `chip${od.prefs[k] === x ? ' on' : ''}`, onclick: () => set(k, x as never) }, labels[x] ?? x, h('small', {}, x)),
        ),
      ),
      meta(k),
    );
  // 整数の値（ms・1分あたりの回数）。sec は秒で入れて ms で持つ
  const num = (k: 'inputSlackMs' | 'inputWindowMinMs' | 'codeFailPerMin' | 'ipCreatePerMin' | 'ipJoinPerMin' | 'ipQueuePerMin' | 'botCheckMinDecisions' | 'botCheckFastMs' | 'botCheckStreak' | 'gateLead', label: string, lo: number, hi: number, unit: string) => {
    const cur = od.prefs[k];
    const input = h('input', { type: 'number', id: `f-odev-${k}`, min: lo, max: hi, step: 1, value: cur === undefined ? '' : String(cur), placeholder: `既定 ${d[k]}`, inputmode: 'numeric' }) as HTMLInputElement;
    input.addEventListener('change', () => {
      const t = input.value.trim();
      const n = Number(t);
      set(k, t === '' || !Number.isFinite(n) ? undefined : Math.round(Math.min(hi, Math.max(lo, n))));
    });
    return h('div', { class: 'field' }, h('label', { for: `f-odev-${k}` }, label), h('div', { class: 'ctl' }, input, h('span', { class: 'unit' }, `${unit}（空欄＝既定）`)), meta(k));
  };
  const sec = (k: 'spectateDelayMs' | 'rankedWaitMs' | 'rankedExtendMs' | 'rankedExtendBelowMs' | 'rankedMaxWaitMs' | 'codeFailBlockMs' | 'rankedBotFirstMs' | 'rankedBotEndMs' | 'rankedBotGapMs' | 'rankedBotRefillMs', label: string, lo: number, hi: number) => {
    const cur = od.prefs[k];
    const input = h('input', { type: 'number', id: `f-odev-${k}`, min: lo, max: hi, step: 1, value: cur === undefined ? '' : String(cur / 1000), placeholder: `既定 ${d[k] / 1000}`, inputmode: 'numeric' }) as HTMLInputElement;
    input.addEventListener('change', () => {
      const t = input.value.trim();
      const n = Number(t);
      set(k, t === '' || !Number.isFinite(n) ? undefined : Math.round(Math.min(hi, Math.max(lo, n)) * 1000));
    });
    return h('div', { class: 'field' }, h('label', { for: `f-odev-${k}` }, label), h('div', { class: 'ctl' }, input, h('span', { class: 'unit' }, '秒（空欄＝既定）')), meta(k));
  };
  // 小数の値（0〜1 など）
  const frac = (k: 'rankedBotJitter' | 'rankedBotCurve' | 'rankedBotClump' | 'botCheckFastShare' | 'botCheckMaxSpread', label: string, lo: number, hi: number, step: number) => {
    const cur = od.prefs[k];
    const input = h('input', { type: 'number', id: `f-odev-${k}`, min: lo, max: hi, step, value: cur === undefined ? '' : String(cur), placeholder: `既定 ${d[k]}`, inputmode: 'decimal' }) as HTMLInputElement;
    input.addEventListener('change', () => {
      const t = input.value.trim();
      const n = Number(t);
      set(k, t === '' || !Number.isFinite(n) ? undefined : Math.min(hi, Math.max(lo, n)));
    });
    return h('div', { class: 'field' }, h('label', { for: `f-odev-${k}` }, label), h('div', { class: 'ctl' }, input, h('span', { class: 'unit' }, `${lo}〜${hi}（空欄＝既定）`)), meta(k));
  };
  const on = h('input', { type: 'checkbox', id: 'f-odev-on', checked: od.on }) as HTMLInputElement;
  on.addEventListener('change', () => ((od.on = on.checked), refresh(), rerender()));
  const cap = od.prefs.laneCapRunners;
  const wl = od.prefs.watchLateDefault;
  const lastFixed = od.prefs.rankedBotLastFixed;
  return h(
    'div',
    { class: 'dev-group', id: 'dev-online' },
    h('h3', {}, '通信の対戦（ランクマッチ・プライベートルーム）'),
    h('div', { class: 'field' }, h('label', { for: 'f-odev-on' }, 'この値を使う（次に部屋・待ち行列に入るときから）'), h('div', { class: 'ctl' }, on)),
    h('p', { class: 'note' }, '手元の通信先（wrangler.jsonc）が ALLOW_DEV_PREFS=1 のときだけ効く（公開するときは効かない）。見え方はその人だけ、待ち時間・席の見せ方はその部屋の最初の人の値。通信がつながらないときの端末だけのランクマッチも、待ち時間・席の見せ方はこの値'),
    waitAnimalsRows(s, refresh, rerender),
    od.on
      ? h(
          'div',
          {},
          h('h4', {}, '相手の見え方'),
          chips('laneShowOut', '脱落して観戦しているとき', LANE_SHOW_OUT),
          sec('spectateDelayMs', '観戦の遅れ', 0, 60),
          chips('laneShowRunning', '走っているとき', LANE_SHOW_RUNNING),
          chips('laneStyle', '横位置の作り方', LANE_STYLES),
          h(
            'div',
            { class: 'odev-row' },
            h('p', { class: 'odev-label' }, 'まだ走っている人が通っていないゲートの手前で止める'),
            h(
              'div',
              { class: 'toggles', id: 'f-odev-laneCapRunners' },
              ...([undefined, true, false] as const).map((v) =>
                h('button', { type: 'button', class: `chip${cap === v ? ' on' : ''}`, onclick: () => set('laneCapRunners', v) }, v === undefined ? '既定' : v ? '止める' : '止めない', v === undefined ? h('small', {}, d.laneCapRunners ? '止める' : '止めない') : null),
              ),
            ),
            meta('laneCapRunners'),
          ),
          h('h4', {}, 'ランクマッチの待ち時間・席の見せ方'),
          sec('rankedWaitMs', '待ち時間（最初）', 1, 300),
          sec('rankedExtendBelowMs', 'この秒数未満のときに人が来たら延ばす', 0, 300),
          sec('rankedExtendMs', '残りが少ないときに人が来たら足す秒数', 0, 120),
          sec('rankedMaxWaitMs', '待ち時間の上限（最初の人から）', 1, 600),
          chips('rankedBotDisplay', 'ゴースト・CPU を明かす', BOT_DISPLAYS),
          h('h4', {}, '待ち中にゴースト・CPU が入ってくる（R-41。docs/online-design.md 17章）'),
          chips('rankedBotJoin', '入り方', BOT_JOINS),
          sec('rankedBotFirstMs', '最初の人が来てから、1人目が入るまで', 0, 300),
          sec('rankedBotEndMs', '締め切りの何秒前までに埋めるか', 0, 300),
          chips('rankedBotTiming', '入るタイミング', BOT_TIMINGS),
          frac('rankedBotClump', 'ばらばらのときの かたまり具合（小さいほど、続けて入る・しばらく来ないがはっきり）', 0.1, 5, 0.1),
          frac('rankedBotJitter', 'ほぼ一定のときのずらし幅', 0, 1, 0.05),
          h(
            'div',
            { class: 'odev-row' },
            h('p', { class: 'odev-label' }, '最後の1人は締め切りの20秒前に固定（上の「締め切りの何秒前までに埋めるか」の時刻。入るタイミングが「ばらばら」のときだけ。ばらつかせるのはその前の人）'),
            h(
              'div',
              { class: 'toggles', id: 'f-odev-rankedBotLastFixed' },
              ...([undefined, true, false] as const).map((v) =>
                h(
                  'button',
                  { type: 'button', class: `chip${lastFixed === v ? ' on' : ''}`, 'data-v': String(v), onclick: () => set('rankedBotLastFixed', v) },
                  v === undefined ? '既定' : v ? '固定する' : '固定しない',
                  v === undefined ? h('small', {}, d.rankedBotLastFixed ? '固定する' : '固定しない') : null,
                ),
              ),
            ),
            meta('rankedBotLastFixed'),
          ),
          frac('rankedBotCurve', '入り方の曲がり（1より小さいと、はじめに多く入る）', 0.1, 3, 0.05),
          sec('rankedBotGapMs', '続けて入るときの間隔', 0, 60),
          sec('rankedBotRefillMs', '人が抜けて空いた席に bot が入るまで', 0, 60),
          chips('rankedBotSwap', '人が来たときに抜ける bot', BOT_SWAPS),
          h('p', { class: 'note' }, '通信先ではその部屋の最初の人の値。空き席があれば人はそこに入って人数が増え、8席埋まっているときだけ入れ替える。つながらないときの端末だけのランクマッチも、入れ替え・空いた席の埋め直し以外はこの値'),
          h('p', { class: 'note' }, '順位のルール（rankTie・survivor）は、上の「対戦の順位のルール（比べる用）」の値を通信先にも渡す（部屋ごと）'),
          h('h4', {}, 'ゲートを配る先の長さ（Q-46 ⑤・19章）'),
          num('gateLead', '見え始めより何ゲート先まで配るか（大きいほど待ちが出にくく、先の答えが早く届く）', 0, 10, 'ゲート'),
          h('p', { class: 'note' }, '対戦中はシードを送らず、少し先のゲートだけ配る。届くのが遅れたら、そのゲートの手前で待つ（「通信をつなぎ直しています…」と出る）'),
          h('h4', {}, '入力の時刻の幅（後出しの許し。16.8③）'),
          chips('inputWindow', '幅の決め方', INPUT_WINDOWS),
          num('inputSlackMs', '往復時間の半分に足す余裕', 0, 250, 'ms'),
          num('inputWindowMinMs', '幅の下限', 0, 250, 'ms'),
          h('h4', {}, 'プライベートルームの入り方（16.8②）'),
          h(
            'div',
            { class: 'odev-row' },
            h('p', { class: 'odev-label' }, '部屋を作ったとき、途中から見る（観戦席の途中参加）を許しておく'),
            h(
              'div',
              { class: 'toggles', id: 'f-odev-watchLateDefault' },
              ...([undefined, true, false] as const).map((v) =>
                h('button', { type: 'button', class: `chip${wl === v ? ' on' : ''}`, onclick: () => set('watchLateDefault', v) }, v === undefined ? '既定' : v ? '許す' : '許さない', v === undefined ? h('small', {}, d.watchLateDefault ? '許す' : '許さない') : null),
              ),
            ),
            meta('watchLateDefault'),
          ),
          num('codeFailPerMin', '合言葉の間違い（接続元ごと・1分あたり）', 1, 1000, '回'),
          sec('codeFailBlockMs', '超えたら断る長さ', 0, 3600),
          h('h4', {}, '接続元（IP）ごとの回数制限（1分あたり。16.8④）'),
          num('ipCreatePerMin', '部屋を作る', 1, 1000, '回'),
          num('ipJoinPerMin', '部屋・試合につなぐ（つなぎ直しも数える）', 1, 1000, '回'),
          num('ipQueuePerMin', 'ランクマッチに並ぶ', 1, 1000, '回'),
          h('h4', {}, 'Turnstile（人か機械かの確認。16.8④）'),
          chips('turnstile', 'いつ確かめるか', TURNSTILE_MODES, TURNSTILE_LABEL),
          h('p', { class: 'note' }, '「確かめない」にすると、この画面ではウィジェットも出さない。サイトキーは通信先の設定（手元は Cloudflare 公開のテスト用キーで、いつも通る）'),
          h('h4', {}, 'bot らしい走りの印（Q-53 ⑥・18章）'),
          h('p', { class: 'note' }, '対戦が終わったあと、通信先が人の席ごとに調べてログに残すだけ（罰しない）。印は本人にも相手にも出さない。値はどれも仮で、通信先が ALLOW_DEV_PREFS のときだけ効く'),
          chips('botCheck', '調べるか', BOT_CHECK_MODES, BOT_CHECK_LABEL),
          num('botCheckMinDecisions', '「早すぎる」「毎回同じ」の印に要る、測れたゲートの数', 1, 1000, 'ゲート'),
          num('botCheckFastMs', '前のゲートを通ってから、これより早く動いたら「早すぎる」', 0, 2000, 'ms'),
          frac('botCheckFastShare', '「早すぎる」ゲートの割合がこれ以上で印', 0, 1, 0.05),
          frac('botCheckMaxSpread', '決める時間のばらつき（中央値からのずれの中央値 ÷ 中央値）がこれ未満で「毎回同じ」の印', 0, 1, 0.01),
          num('botCheckStreak', '続けて正解した数がこれ以上で印（0 で見ない）', 0, 10_000, '問'),
        )
      : null,
  );
}
