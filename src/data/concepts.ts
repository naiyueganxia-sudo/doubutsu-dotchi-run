import type { Difficulty } from './types.ts';

/**
 * 問題データ（生き物・食べもの・みのまわり・しぜん、難読寄りの漢字）。
 *
 * 1行 = 1概念：[ID, 漢字, よみ（ひらがな）, 漢字の難易度, 追加情報]
 * - カタカナはよみから自動生成する（index.ts）
 * - 読みは一般的なもの1つだけ
 * - 絵文字は意味が1つに定まるものだけ。曖昧なもの（🦅🦆🍄）は ea（曖昧フラグ）を付けて出題に使わない。
 *   Unicode 12 以降の新しい絵文字（🦦🦥🦪🧄🧅🫏🪼 など）は端末で出ないことがあるので付けない
 * - 柿／牡蠣（どちらも「かき」）は同音の検証用に意図して入れている
 * - 蛸／章魚（たこ）、烏／鴉（からす）は同義（別表記）の検証用
 */
export interface RawExtra {
  /** 絵文字 */
  e?: string;
  /** 絵文字が曖昧（出題に使わない） */
  ea?: true;
  /** 絵文字の難易度（省略時 1） */
  ed?: Difficulty;
  /** 追加タグ（すみか・用途・部首） */
  t?: readonly string[];
  /** 持っていないと明示するタグ */
  not?: readonly string[];
  /** 同義の概念ID */
  syn?: readonly string[];
  /** 関連する概念ID */
  rel?: readonly string[];
  /** 手動の紛らわしい不正解候補 [ID, 難易度]（逆向きは自動で登録） */
  conf?: readonly (readonly [string, Difficulty])[];
}

export type RawConcept = readonly [id: string, kanji: string, hira: string, kanjiDiff: Difficulty, extra?: RawExtra];

export interface RawGroup {
  domain: string;
  kind: string;
  items: readonly RawConcept[];
}

const BASE_GROUPS: readonly RawGroup[] = [
  {
    domain: 'いきもの',
    kind: '哺乳類',
    items: [
      ['iruka', '海豚', 'いるか', 2, { e: '🐬', t: ['海'], conf: [['fugu', 3]] }],
      ['kujira', '鯨', 'くじら', 1, { e: '🐋', t: ['海', '部首:魚'], conf: [['shachi', 2], ['same', 2]] }],
      ['kaba', '河馬', 'かば', 2, { e: '🦛', ed: 2, conf: [['fugu', 3]] }],
      ['rakuda', '駱駝', 'らくだ', 3, { e: '🐫', conf: [['kirin', 2]] }],
      ['kirin', '麒麟', 'きりん', 2, { e: '🦒' }],
      ['risu', '栗鼠', 'りす', 3],
      ['tora', '虎', 'とら', 1, { e: '🐅' }],
      ['kuma', '熊', 'くま', 1, { e: '🐻' }],
      ['kitsune', '狐', 'きつね', 2, { e: '🦊', t: ['部首:犭'], conf: [['tanuki', 3]] }],
      ['tanuki', '狸', 'たぬき', 2, { t: ['部首:犭'] }],
      ['inoshishi', '猪', 'いのしし', 2, { e: '🐗', t: ['部首:犭'] }],
      ['usagi', '兎', 'うさぎ', 2, { e: '🐇' }],
      ['nezumi', '鼠', 'ねずみ', 2, { e: '🐁' }],
      ['saru', '猿', 'さる', 1, { e: '🐒', t: ['部首:犭'] }],
      ['koumori', '蝙蝠', 'こうもり', 3, { e: '🦇', t: ['部首:虫'] }],
      ['shachi', '鯱', 'しゃち', 3, { t: ['海', '部首:魚'] }],
      ['harinezumi', '針鼠', 'はりねずみ', 2, { e: '🦔', ed: 2 }],
      // DATA_VERSION 2：難易度1（やさしい）を追加
      ['inu', '犬', 'いぬ', 1, { e: '🐕' }],
      ['neko', '猫', 'ねこ', 1, { e: '🐈', t: ['部首:犭'], conf: [['tora', 2]] }],
      ['uma', '馬', 'うま', 1, { e: '🐎' }],
      ['ushi', '牛', 'うし', 1, { e: '🐄' }],
      ['hitsuji', '羊', 'ひつじ', 1, { e: '🐑' }],
      ['zou', '象', 'ぞう', 1, { e: '🐘' }],
      ['shika', '鹿', 'しか', 1, { e: '🦌' }],
      ['buta', '豚', 'ぶた', 1, { e: '🐖', conf: [['inoshishi', 2]] }],
      // DATA_VERSION 3：ミックスの幅を広げる追加
      ['ookami', '狼', 'おおかみ', 2, { e: '🐺', t: ['部首:犭'], conf: [['inu', 2]] }],
      ['hyou', '豹', 'ひょう', 2, { e: '🐆', conf: [['tora', 2]] }],
      ['sai', '犀', 'さい', 3, { e: '🦏', conf: [['kaba', 2]] }],
      ['shimauma', '縞馬', 'しまうま', 2, { e: '🦓' }],
      ['yagi', '山羊', 'やぎ', 2, { e: '🐐' }],
      ['shirokuma', '白熊', 'しろくま', 1],
      ['azarashi', '海豹', 'あざらし', 3, { t: ['海'], conf: [['iruka', 2]] }],
      ['mogura', '土竜', 'もぐら', 3, { conf: [['nezumi', 2]] }],
    ],
  },
  {
    domain: 'いきもの',
    kind: '鳥類',
    items: [
      ['washi', '鷲', 'わし', 2, { e: '🦅', ea: true, t: ['部首:鳥'], conf: [['taka', 3]] }],
      ['taka', '鷹', 'たか', 2, { t: ['部首:鳥'] }],
      ['kamo', '鴨', 'かも', 2, { e: '🦆', ea: true, t: ['部首:鳥'], conf: [['ahiru', 3]] }],
      ['ahiru', '家鴨', 'あひる', 3],
      ['niwatori', '鶏', 'にわとり', 1, { e: '🐓', t: ['部首:鳥'] }],
      ['tsuru', '鶴', 'つる', 2, { t: ['部首:鳥'] }],
      ['fukurou', '梟', 'ふくろう', 3, { e: '🦉', t: ['部首:木'] }],
      ['kujaku', '孔雀', 'くじゃく', 2, { e: '🦚', ed: 2 }],
      ['hakuchou', '白鳥', 'はくちょう', 1, { e: '🦢' }],
      ['karasu', '烏', 'からす', 2, { syn: ['karasu_alt'] }],
      ['karasu_alt', '鴉', 'からす', 3, { t: ['部首:鳥'], syn: ['karasu'] }],
      ['uguisu', '鶯', 'うぐいす', 3, { t: ['部首:鳥'] }],
      ['hato', '鳩', 'はと', 2, { e: '🕊️', t: ['部首:鳥'] }],
      // DATA_VERSION 2：難易度1を追加
      ['suzume', '雀', 'すずめ', 1],
      ['shichimenchou', '七面鳥', 'しちめんちょう', 1, { e: '🦃', conf: [['niwatori', 2]] }],
      ['bunchou', '文鳥', 'ぶんちょう', 1],
      // DATA_VERSION 3
      ['tsubame', '燕', 'つばめ', 2, { conf: [['suzume', 2]] }],
      ['hibari', '雲雀', 'ひばり', 3],
      ['kamome', '鴎', 'かもめ', 2, { t: ['部首:鳥'], conf: [['kamo', 3]] }],
      ['sagi', '鷺', 'さぎ', 3, { t: ['部首:鳥'], conf: [['tsuru', 3]] }],
      ['toki', '朱鷺', 'とき', 3],
      ['kitsutsuki', '啄木鳥', 'きつつき', 3],
      ['dachou', '駝鳥', 'だちょう', 2],
    ],
  },
  {
    domain: 'いきもの',
    kind: '魚類',
    items: [
      ['fugu', '河豚', 'ふぐ', 2, { e: '🐡', t: ['海', '食材'], rel: ['iruka', 'kaba'] }],
      ['maguro', '鮪', 'まぐろ', 2, { t: ['海', '部首:魚', '食材'], conf: [['katsuo', 2]] }],
      ['katsuo', '鰹', 'かつお', 2, { t: ['海', '部首:魚', '食材'] }],
      ['sake', '鮭', 'さけ', 1, { t: ['部首:魚', '食材'] }],
      ['saba', '鯖', 'さば', 2, { t: ['海', '部首:魚', '食材'], conf: [['aji', 2]] }],
      ['aji', '鯵', 'あじ', 2, { t: ['海', '部首:魚', '食材'] }],
      ['tai', '鯛', 'たい', 1, { t: ['海', '部首:魚', '食材'] }],
      ['hirame', '鮃', 'ひらめ', 3, { t: ['海', '部首:魚', '食材'], conf: [['karei', 3]] }],
      ['karei', '鰈', 'かれい', 3, { t: ['海', '部首:魚', '食材'] }],
      ['unagi', '鰻', 'うなぎ', 2, { t: ['川', '部首:魚', '食材'] }],
      ['koi', '鯉', 'こい', 1, { t: ['川', '部首:魚'] }],
      ['ayu', '鮎', 'あゆ', 2, { t: ['川', '部首:魚', '食材'] }],
      ['same', '鮫', 'さめ', 2, { e: '🦈', t: ['海', '部首:魚'], conf: [['wani', 2]] }],
      ['ankou', '鮟鱇', 'あんこう', 3, { t: ['海', '部首:魚', '食材'] }],
      ['okoze', '虎魚', 'おこぜ', 3, { t: ['海'] }],
      ['kingyo', '金魚', 'きんぎょ', 1, { not: ['食材', '海'] }],
      // DATA_VERSION 3
      ['iwashi', '鰯', 'いわし', 2, { t: ['海', '部首:魚', '食材'], conf: [['aji', 3]] }],
      ['sanma', '秋刀魚', 'さんま', 2, { t: ['海', '食材'] }],
      ['buri', '鰤', 'ぶり', 2, { t: ['海', '部首:魚', '食材'], conf: [['katsuo', 3]] }],
      ['tara', '鱈', 'たら', 2, { t: ['海', '部首:魚', '食材'], conf: [['tai', 3]] }],
      ['namazu', '鯰', 'なまず', 3, { t: ['川', '部首:魚'], conf: [['koi', 3]] }],
      ['tachiuo', '太刀魚', 'たちうお', 2, { t: ['海', '食材'] }],
      ['kinmedai', '金目鯛', 'きんめだい', 2, { t: ['海', '食材'] }],
      ['anago', '穴子', 'あなご', 2, { t: ['海', '食材'], conf: [['unagi', 3]] }],
    ],
  },
  {
    domain: 'いきもの',
    kind: '海の生き物',
    items: [
      ['tako', '蛸', 'たこ', 2, { e: '🐙', t: ['海', '部首:虫', '食材'], syn: ['tako_alt'], conf: [['ika', 2]] }],
      ['tako_alt', '章魚', 'たこ', 3, { t: ['海', '食材'], syn: ['tako'] }],
      ['ika', '烏賊', 'いか', 2, { e: '🦑', t: ['海', '食材'] }],
      ['kurage', '海月', 'くらげ', 2, { t: ['海'] }],
      ['hitode', '海星', 'ひとで', 2, { t: ['海'], not: ['食材'] }],
      ['ebi', '海老', 'えび', 1, { e: '🦐', t: ['食材'] }],
      ['kani', '蟹', 'かに', 2, { e: '🦀', t: ['部首:虫', '食材'] }],
      ['kaki_shell', '牡蠣', 'かき', 3, { t: ['海', '食材'], rel: ['kaki'] }],
      ['hotate', '帆立', 'ほたて', 2, { t: ['海', '食材'] }],
      ['shijimi', '蜆', 'しじみ', 3, { t: ['部首:虫', '食材'] }],
      ['namako', '海鼠', 'なまこ', 3, { t: ['海', '食材'] }],
      ['awabi', '鮑', 'あわび', 3, { t: ['海', '部首:魚', '食材'] }],
      // DATA_VERSION 2：難易度1を追加
      ['kurumaebi', '車海老', 'くるまえび', 1, { t: ['海', '食材'] }],
      ['amaebi', '甘海老', 'あまえび', 1, { t: ['海', '食材'] }],
      ['akagai', '赤貝', 'あかがい', 1, { t: ['海', '食材'] }],
      // DATA_VERSION 3
      ['uni', '雲丹', 'うに', 3, { t: ['海', '食材'] }],
      ['sazae', '栄螺', 'さざえ', 3, { t: ['海', '食材'], conf: [['hamaguri', 3]] }],
      ['hamaguri', '蛤', 'はまぐり', 3, { t: ['海', '部首:虫', '食材'], conf: [['shijimi', 3]] }],
      ['iseebi', '伊勢海老', 'いせえび', 2, { t: ['海', '食材'] }],
      ['yadokari', '寄居虫', 'やどかり', 3, { t: ['海'], conf: [['kani', 2]] }],
    ],
  },
  {
    domain: 'いきもの',
    kind: '虫',
    items: [
      ['chou', '蝶', 'ちょう', 2, { e: '🦋', t: ['部首:虫'], conf: [['ga', 3]] }],
      ['ari', '蟻', 'あり', 2, { e: '🐜', t: ['部首:虫'] }],
      ['hachi', '蜂', 'はち', 2, { e: '🐝', t: ['部首:虫'] }],
      ['ka', '蚊', 'か', 2, { e: '🦟', ed: 2, t: ['部首:虫'], conf: [['ga', 3]] }],
      ['ga', '蛾', 'が', 2, { t: ['部首:虫'] }],
      ['kumo', '蜘蛛', 'くも', 2, { e: '🕷️', t: ['部首:虫'] }],
      ['koorogi', '蟋蟀', 'こおろぎ', 3, { e: '🦗', ed: 2, t: ['部首:虫'] }],
      ['tentoumushi', '天道虫', 'てんとうむし', 2, { e: '🐞' }],
      ['katatsumuri', '蝸牛', 'かたつむり', 3, { e: '🐌' }],
      ['tonbo', '蜻蛉', 'とんぼ', 3, { t: ['部首:虫'] }],
      ['kamakiri', '蟷螂', 'かまきり', 3, { t: ['部首:虫'] }],
      // DATA_VERSION 2：難易度1を追加（🐛 は毛虫・青虫・芋虫のどれとも取れるので付けない）
      ['suzumushi', '鈴虫', 'すずむし', 1, { conf: [['koorogi', 3]] }],
      ['kemushi', '毛虫', 'けむし', 1],
      ['aomushi', '青虫', 'あおむし', 1],
      ['hotaru', '蛍', 'ほたる', 1, { t: ['部首:虫'] }],
      // DATA_VERSION 3（🐝 は蜂に付けているので、蜜蜂は入れない）
      ['semi', '蝉', 'せみ', 2, { t: ['部首:虫'] }],
      ['kabutomushi', '兜虫', 'かぶとむし', 2, { conf: [['kuwagatamushi', 3]] }],
      ['kuwagatamushi', '鍬形虫', 'くわがたむし', 3],
      ['batta', '飛蝗', 'ばった', 3, { conf: [['koorogi', 3]] }],
      ['suzumebachi', '雀蜂', 'すずめばち', 2],
      ['imomushi', '芋虫', 'いもむし', 1],
      ['dangomushi', '団子虫', 'だんごむし', 1],
    ],
  },
  {
    domain: 'いきもの',
    kind: 'は虫類・両生類',
    items: [
      ['hebi', '蛇', 'へび', 1, { e: '🐍', t: ['部首:虫'] }],
      ['tokage', '蜥蜴', 'とかげ', 3, { e: '🦎', t: ['部首:虫'], conf: [['yamori', 3]] }],
      ['kaeru', '蛙', 'かえる', 2, { e: '🐸', t: ['部首:虫'] }],
      ['kame', '亀', 'かめ', 1, { e: '🐢' }],
      ['wani', '鰐', 'わに', 2, { e: '🐊', t: ['部首:魚'] }],
      ['yamori', '守宮', 'やもり', 3, { conf: [['imori', 3]] }],
      ['imori', '井守', 'いもり', 3],
      ['sanshouuo', '山椒魚', 'さんしょううお', 3, { conf: [['imori', 2]] }],
      // DATA_VERSION 2：難易度1を追加
      ['umigame', '海亀', 'うみがめ', 1, { t: ['海'] }],
      ['aodaishou', '青大将', 'あおだいしょう', 1, { conf: [['hebi', 2]] }],
      ['amagaeru', '雨蛙', 'あまがえる', 2],
      // DATA_VERSION 3
      ['mamushi', '蝮', 'まむし', 3, { t: ['部首:虫'], conf: [['hebi', 3]] }],
      ['suppon', '鼈', 'すっぽん', 3, { conf: [['kame', 3]] }],
      ['umihebi', '海蛇', 'うみへび', 1, { t: ['海'] }],
      ['tonosamagaeru', '殿様蛙', 'とのさまがえる', 2],
    ],
  },
  {
    domain: 'たべもの',
    kind: '果物',
    items: [
      ['kaki', '柿', 'かき', 1, { t: ['部首:木'], rel: ['kaki_shell'] }],
      ['ringo', '林檎', 'りんご', 2, { e: '🍎', t: ['部首:木'] }],
      ['budou', '葡萄', 'ぶどう', 2, { e: '🍇', t: ['部首:艹'] }],
      ['ichigo', '苺', 'いちご', 2, { e: '🍓', t: ['部首:艹'] }],
      ['mikan', '蜜柑', 'みかん', 2, { e: '🍊' }],
      ['remon', '檸檬', 'れもん', 3, { e: '🍋', t: ['部首:木'], conf: [['ringo', 2]] }],
      ['momo', '桃', 'もも', 1, { e: '🍑', t: ['部首:木'] }],
      ['suika', '西瓜', 'すいか', 2, { e: '🍉' }],
      ['ichijiku', '無花果', 'いちじく', 3],
      ['biwa', '枇杷', 'びわ', 3, { t: ['部首:木'] }],
      ['kuri', '栗', 'くり', 1, { e: '🌰', t: ['部首:木'] }],
      ['ume', '梅', 'うめ', 1, { t: ['部首:木'] }],
      // DATA_VERSION 2：難易度1を追加（🍐 は洋ナシなので付けない）
      ['nashi', '梨', 'なし', 1, { t: ['部首:木'] }],
      // DATA_VERSION 3
      ['anzu', '杏', 'あんず', 2, { t: ['部首:木'], conf: [['ume', 3]] }],
      ['sumomo', '李', 'すもも', 3, { t: ['部首:木'], conf: [['momo', 3]] }],
      ['yuzu', '柚子', 'ゆず', 2, { conf: [['mikan', 2]] }],
      ['kinkan', '金柑', 'きんかん', 2],
      ['kurumi', '胡桃', 'くるみ', 3, { conf: [['kuri', 2]] }],
    ],
  },
  {
    domain: 'たべもの',
    kind: '野菜',
    items: [
      ['kabocha', '南瓜', 'かぼちゃ', 2],
      ['kyuuri', '胡瓜', 'きゅうり', 2, { e: '🥒' }],
      ['nasu', '茄子', 'なす', 2, { e: '🍆' }],
      ['ninjin', '人参', 'にんじん', 1, { e: '🥕' }],
      ['tamanegi', '玉葱', 'たまねぎ', 2],
      ['daikon', '大根', 'だいこん', 1],
      ['gobou', '牛蒡', 'ごぼう', 3],
      ['negi', '葱', 'ねぎ', 2, { t: ['部首:艹'] }],
      ['hakusai', '白菜', 'はくさい', 1],
      ['shiitake', '椎茸', 'しいたけ', 2, { e: '🍄', ea: true }],
      ['jagaimo', '馬鈴薯', 'じゃがいも', 3, { e: '🥔' }],
      ['toumorokoshi', '玉蜀黍', 'とうもろこし', 3, { e: '🌽' }],
      ['wasabi', '山葵', 'わさび', 3],
      // DATA_VERSION 2：難易度1を追加
      ['edamame', '枝豆', 'えだまめ', 1],
      ['komatsuna', '小松菜', 'こまつな', 1],
      ['satoimo', '里芋', 'さといも', 1],
      ['mizuna', '水菜', 'みずな', 1],
      ['shungiku', '春菊', 'しゅんぎく', 1],
      // DATA_VERSION 3
      ['shouga', '生姜', 'しょうが', 2, { conf: [['wasabi', 2]] }],
      ['renkon', '蓮根', 'れんこん', 2],
      ['takenoko', '筍', 'たけのこ', 3],
      ['kabu', '蕪', 'かぶ', 3, { t: ['部首:艹'], conf: [['daikon', 3]] }],
      ['daizu', '大豆', 'だいず', 1],
      ['azuki', '小豆', 'あずき', 2],
      ['tougarashi', '唐辛子', 'とうがらし', 2, { e: '🌶️' }],
      ['hourensou', '菠薐草', 'ほうれんそう', 3, { t: ['部首:艹'], conf: [['komatsuna', 3]] }],
      ['satsumaimo', '薩摩芋', 'さつまいも', 2],
      ['rakkasei', '落花生', 'らっかせい', 2, { e: '🥜' }],
    ],
  },
  // DATA_VERSION 3：新しい大分類「みのまわり」「しぜん」（ミックスの幅を広げる）
  // 上位語が正解にもなりうる組（🚑 に「自動車」、🚅 に「電車」、🐝 に「蜜蜂」など）は作らない
  {
    domain: 'みのまわり',
    kind: '乗り物',
    items: [
      ['jitensha', '自転車', 'じてんしゃ', 1, { e: '🚲' }],
      ['shinkansen', '新幹線', 'しんかんせん', 1, { e: '🚅', conf: [['chikatetsu', 2]] }],
      ['hikouki', '飛行機', 'ひこうき', 1, { e: '✈️' }],
      ['kyuukyuusha', '救急車', 'きゅうきゅうしゃ', 1, { e: '🚑' }],
      ['shoubousha', '消防車', 'しょうぼうしゃ', 1, { e: '🚒' }],
      ['fune', '船', 'ふね', 1, { e: '🚢', conf: [['sensuikan', 2]] }],
      ['kisha', '汽車', 'きしゃ', 2, { e: '🚂' }],
      ['chikatetsu', '地下鉄', 'ちかてつ', 1, { e: '🚇' }],
      ['ichirinsha', '一輪車', 'いちりんしゃ', 1],
      ['jinrikisha', '人力車', 'じんりきしゃ', 2],
      ['sensuikan', '潜水艦', 'せんすいかん', 2],
      ['sori', '橇', 'そり', 3, { e: '🛷' }],
    ],
  },
  {
    domain: 'みのまわり',
    kind: '道具',
    items: [
      ['kasa', '傘', 'かさ', 1, { e: '☂️' }],
      ['hasami', '鋏', 'はさみ', 3, { e: '✂️', conf: [['kagi', 2]] }],
      ['enpitsu', '鉛筆', 'えんぴつ', 1, { e: '✏️' }],
      ['megane', '眼鏡', 'めがね', 2, { e: '👓' }],
      ['kagi', '鍵', 'かぎ', 2, { e: '🔑' }],
      ['houki', '箒', 'ほうき', 3, { e: '🧹' }],
      ['chouchin', '提灯', 'ちょうちん', 3, { e: '🏮', conf: [['rousoku', 3]] }],
      ['uchiwa', '団扇', 'うちわ', 3],
      ['sensu', '扇子', 'せんす', 2],
      ['fuurin', '風鈴', 'ふうりん', 2, { e: '🎐' }],
      ['rousoku', '蝋燭', 'ろうそく', 3, { e: '🕯️' }],
      ['denwa', '電話', 'でんわ', 1, { e: '☎️' }],
      ['jishaku', '磁石', 'じしゃく', 2, { e: '🧲' }],
      ['bouenkyou', '望遠鏡', 'ぼうえんきょう', 2, { e: '🔭' }],
      ['kenbikyou', '顕微鏡', 'けんびきょう', 2, { e: '🔬' }],
      ['denkyuu', '電球', 'でんきゅう', 1, { e: '💡' }],
    ],
  },
  {
    domain: 'みのまわり',
    kind: 'からだ',
    items: [
      ['me', '目', 'め', 1, { e: '👁️' }],
      ['mimi', '耳', 'みみ', 1, { e: '👂' }],
      ['hana', '鼻', 'はな', 1, { e: '👃' }],
      ['kuchi', '口', 'くち', 1, { e: '👄' }],
      ['te', '手', 'て', 1, { e: '✋' }],
      ['ashi', '足', 'あし', 1, { e: '🦶' }],
      ['ha', '歯', 'は', 1, { e: '🦷' }],
      ['shita', '舌', 'した', 2, { e: '👅' }],
      ['nou', '脳', 'のう', 2, { e: '🧠', t: ['部首:月'] }],
      ['yubi', '指', 'ゆび', 1],
      ['mayu', '眉', 'まゆ', 2, { conf: [['mabuta', 3]] }],
      ['mabuta', '瞼', 'まぶた', 3],
      ['hiza', '膝', 'ひざ', 3, { t: ['部首:月'], conf: [['hiji', 3]] }],
      ['hiji', '肘', 'ひじ', 3, { t: ['部首:月'] }],
      ['kakato', '踵', 'かかと', 3, { conf: [['hiza', 2]] }],
      ['heso', '臍', 'へそ', 3, { t: ['部首:月'] }],
    ],
  },
  {
    domain: 'しぜん',
    kind: '天気・自然',
    items: [
      ['ame', '雨', 'あめ', 1, { e: '🌧️', t: ['部首:雨'] }],
      ['yuki', '雪', 'ゆき', 1, { e: '❄️', t: ['部首:雨'] }],
      ['kaminari', '雷', 'かみなり', 1, { t: ['部首:雨'], conf: [['inazuma', 3]] }],
      ['niji', '虹', 'にじ', 2, { e: '🌈' }],
      ['taiyou', '太陽', 'たいよう', 1, { e: '☀️' }],
      ['mikazuki', '三日月', 'みかづき', 1, { e: '🌙' }],
      ['hoshi', '星', 'ほし', 1, { e: '⭐' }],
      ['taifuu', '台風', 'たいふう', 1, { e: '🌀', conf: [['tatsumaki', 3]] }],
      ['tatsumaki', '竜巻', 'たつまき', 2, { e: '🌪️' }],
      ['kiri', '霧', 'きり', 2, { e: '🌫️', t: ['部首:雨'] }],
      ['kazan', '火山', 'かざん', 1, { e: '🌋' }],
      ['nami', '波', 'なみ', 1, { e: '🌊' }],
      ['inazuma', '稲妻', 'いなずま', 2],
      ['fubuki', '吹雪', 'ふぶき', 2],
      ['nadare', '雪崩', 'なだれ', 3],
      ['kagerou', '陽炎', 'かげろう', 3],
    ],
  },
  {
    domain: 'しぜん',
    kind: '植物',
    items: [
      ['sakura', '桜', 'さくら', 1, { e: '🌸', t: ['部首:木'] }],
      ['himawari', '向日葵', 'ひまわり', 2, { e: '🌻', conf: [['tanpopo', 3]] }],
      ['tanpopo', '蒲公英', 'たんぽぽ', 3],
      ['ajisai', '紫陽花', 'あじさい', 3],
      ['bara', '薔薇', 'ばら', 3, { e: '🌹', t: ['部首:艹'] }],
      ['yuri', '百合', 'ゆり', 2],
      ['tsubaki', '椿', 'つばき', 2, { t: ['部首:木'], conf: [['sakura', 2]] }],
      ['kiku', '菊', 'きく', 2, { t: ['部首:艹'] }],
      ['asagao', '朝顔', 'あさがお', 1],
      ['take', '竹', 'たけ', 1, { conf: [['matsu', 2]] }],
      ['matsu', '松', 'まつ', 1, { t: ['部首:木'] }],
      ['yashi', '椰子', 'やし', 3, { e: '🌴' }],
      ['saboten', '仙人掌', 'さぼてん', 3, { e: '🌵' }],
      ['ine', '稲', 'いね', 2, { e: '🌾' }],
    ],
  },
];


/**
 * 紛らわしい組の追加（DATA_VERSION 3）。[ID, ID, 選択肢難易度]。読み込み時に片方の conf に足す（逆向きは buildDataset が補完）。
 * 選択肢難易度 2・3 の候補が無い概念に、見た目・意味が近い相手を付けて、選択肢難易度の調整（adjust:cDiff）を減らす。
 * - 3 = 見た目・意味がかなり近い、2 = やや近い
 * - 同じ漢字を含む組（漢字が出る表現では自動で 3）は、かなだけの表現でも 3 になるよう 3 で登録する
 * - 上位語と下位語の組（海老／伊勢海老、蜂／雀蜂、蛙／雨蛙など）は、絵文字の問題で両方正解に見えるので登録しない
 */
export const EXTRA_CONFUSERS: readonly (readonly [string, string, Difficulty])[] = [
  // 哺乳類
  ['kujira', 'iruka', 3],
  ['shachi', 'iruka', 3],
  ['uma', 'shimauma', 3],
  ['hitsuji', 'yagi', 3],
  ['nezumi', 'risu', 3],
  ['harinezumi', 'nezumi', 3],
  ['ookami', 'kitsune', 3],
  ['zou', 'sai', 2],
  ['shika', 'yagi', 2],
  ['shika', 'kirin', 2],
  ['ushi', 'uma', 2],
  ['usagi', 'risu', 2],
  ['koumori', 'nezumi', 2],
  ['rakuda', 'uma', 2],
  ['saru', 'tanuki', 2],
  // 鳥類
  ['hakuchou', 'ahiru', 3],
  ['kujaku', 'shichimenchou', 3],
  ['bunchou', 'suzume', 3],
  ['hibari', 'suzume', 3],
  ['toki', 'sagi', 3],
  ['uguisu', 'hibari', 2],
  ['fukurou', 'taka', 2],
  ['hakuchou', 'tsuru', 2],
  ['karasu', 'hato', 2],
  ['dachou', 'shichimenchou', 2],
  ['kitsutsuki', 'fukurou', 2],
  ['kamome', 'hakuchou', 2],
  // 魚類
  ['ankou', 'okoze', 3],
  ['kingyo', 'koi', 3],
  ['sanma', 'tachiuo', 3],
  ['kinmedai', 'tai', 3],
  ['ayu', 'sake', 2],
  ['fugu', 'ankou', 2],
  ['sanma', 'iwashi', 2],
  ['maguro', 'buri', 2],
  // 海の生き物
  ['hotate', 'akagai', 3],
  ['awabi', 'sazae', 3],
  ['kurumaebi', 'amaebi', 3],
  ['kaki_shell', 'hotate', 2],
  ['kani', 'ebi', 2],
  ['namako', 'hitode', 2],
  ['kurage', 'namako', 2],
  ['uni', 'hitode', 2],
  // 虫
  ['kamakiri', 'batta', 3],
  ['semi', 'suzumushi', 3],
  ['aomushi', 'imomushi', 3],
  ['kemushi', 'aomushi', 3],
  ['tonbo', 'chou', 2],
  ['ari', 'kumo', 2],
  ['ka', 'hachi', 2],
  ['hotaru', 'tentoumushi', 2],
  ['katatsumuri', 'dangomushi', 2],
  // は虫類・両生類
  ['amagaeru', 'tonosamagaeru', 3],
  ['wani', 'tokage', 2],
  ['umihebi', 'mamushi', 2],
  ['kaeru', 'imori', 2],
  // 果物
  ['ringo', 'nashi', 3],
  ['biwa', 'anzu', 3],
  ['remon', 'yuzu', 3],
  ['mikan', 'kinkan', 3],
  ['kaki', 'mikan', 2],
  ['budou', 'ichigo', 2],
  // 野菜
  ['jagaimo', 'satoimo', 3],
  ['rakkasei', 'daizu', 3],
  ['azuki', 'daizu', 3],
  ['jagaimo', 'satsumaimo', 2],
  ['gobou', 'renkon', 2],
  ['shungiku', 'mizuna', 2],
  ['takenoko', 'renkon', 2],
  ['kyuuri', 'nasu', 2],
  ['tougarashi', 'ninjin', 2],
  ['hakusai', 'komatsuna', 2],
  ['toumorokoshi', 'edamame', 2],
  // 乗り物
  ['kyuukyuusha', 'shoubousha', 3],
  ['jitensha', 'ichirinsha', 3],
  ['shinkansen', 'kisha', 3],
  ['hikouki', 'shinkansen', 2],
  ['sori', 'jinrikisha', 2],
  // 道具
  ['bouenkyou', 'kenbikyou', 3],
  ['denkyuu', 'rousoku', 3],
  ['uchiwa', 'sensu', 3],
  ['kasa', 'sensu', 2],
  ['enpitsu', 'hasami', 2],
  ['houki', 'kasa', 2],
  ['fuurin', 'chouchin', 2],
  ['kagi', 'jishaku', 2],
  // からだ
  ['te', 'yubi', 3],
  ['ashi', 'kakato', 3],
  ['me', 'mabuta', 3],
  ['me', 'mimi', 2],
  ['mimi', 'hana', 2],
  ['hana', 'kuchi', 2],
  ['kuchi', 'shita', 2],
  ['ha', 'shita', 2],
  ['te', 'ashi', 2],
  // 天気・自然
  ['ame', 'yuki', 3],
  ['taiyou', 'mikazuki', 3],
  ['hoshi', 'mikazuki', 2],
  ['niji', 'taiyou', 2],
  ['nami', 'taifuu', 2],
  ['kazan', 'nadare', 2],
  ['kiri', 'kagerou', 2],
  // 植物
  ['bara', 'tsubaki', 3],
  ['kiku', 'tanpopo', 2],
  ['asagao', 'ajisai', 2],
  ['yuri', 'kiku', 2],
  ['yashi', 'saboten', 2],
  ['ine', 'take', 2],
];

/** BASE_GROUPS に EXTRA_CONFUSERS を足す（ID の誤りや、すでに登録済みの組は読み込み時にエラー） */
function withExtraConfusers(groups: readonly RawGroup[], pairs: readonly (readonly [string, string, Difficulty])[]): RawGroup[] {
  const owner = new Map<string, RawConcept>();
  for (const g of groups) for (const it of g.items) owner.set(it[0], it);
  const has = (a: string, b: string) => (owner.get(a)?.[4]?.conf ?? []).some(([id]) => id === b);
  const add = new Map<string, (readonly [string, Difficulty])[]>();
  for (const [a, b, d] of pairs) {
    if (!owner.has(a) || !owner.has(b)) throw new Error(`EXTRA_CONFUSERS: 不明なID ${a} / ${b}`);
    if (has(a, b) || has(b, a) || (add.get(a) ?? []).some(([id]) => id === b) || (add.get(b) ?? []).some(([id]) => id === a))
      throw new Error(`EXTRA_CONFUSERS: ${a} / ${b} は登録済み`);
    add.set(a, [...(add.get(a) ?? []), [b, d]]);
  }
  return groups.map((g) => ({
    ...g,
    items: g.items.map((it): RawConcept => {
      const more = add.get(it[0]);
      if (!more) return it;
      const ex = it[4] ?? {};
      return [it[0], it[1], it[2], it[3], { ...ex, conf: [...(ex.conf ?? []), ...more] }];
    }),
  }));
}

export const RAW_GROUPS: readonly RawGroup[] = withExtraConfusers(BASE_GROUPS, EXTRA_CONFUSERS);

/**
 * 同音だが別の意味の組（同音同表記の検証テスト用に把握しておく）。
 * よみが重複してよいのは、同義（synonyms）かここに載っている組だけ（テストで確認）。
 */
export const KNOWN_HOMOPHONES: readonly (readonly [string, string])[] = [['kaki', 'kaki_shell']];
