/** =====================================================================
 *  Theme.gs ― 単元テーマの推定と「単元テーマ」シート
 *  クラスの振り返りから単元の課題を推定し、AIコーチに渡す文脈（確定／推定／授業設定のみ／手がかりなし）を決める。
 *  ===================================================================== */

/** 文脈の種類（Q列に記録する値。フェーズ2で使用） */
var CONTEXT_SOURCE = {
  FIXED:  '確定',
  INFER:  '推定',
  LESSON: '授業設定のみ',
  NONE:   '手がかりなし'
};

/** 今日の記述だけで推定するのに必要な人数（スクリプトプロパティで変更可） */
function getThemeMinSubmissions_() {
  var v = parseInt(PropertiesService.getScriptProperties().getProperty('THEME_MIN_SUBMISSIONS'), 10);
  return isNaN(v) ? 3 : v;
}

/** 「授業設定」シートからその日の学習内容を取得（なければ ''） */
function getLessonRecord_(ss, dateKey) {
  var rec = getLessonContext_(ss, dateKey, '');
  return rec ? String(rec).trim() : '';
}

/** 指定日・指定クラスの行を集める */
function collectClassRows_(data, dateKey, classNo) {
  var rows = [];
  for (var i = 1; i < data.length; i++) {
    if (toDateKey_(data[i][COL.TIMESTAMP]) !== dateKey) continue;
    if (rowClass_(data[i]) !== classNo) continue;
    rows.push(data[i]);
  }
  return rows;
}

/** 指定クラスについて、指定日より前で最も新しい提出日を返す（なければ ''） */
function findPreviousDate_(data, dateKey, classNo) {
  var prev = '';
  for (var i = 1; i < data.length; i++) {
    var k = toDateKey_(data[i][COL.TIMESTAMP]);
    if (!k || k >= dateKey) continue;
    if (rowClass_(data[i]) !== classNo) continue;
    if (k > prev) prev = k;
  }
  return prev;
}

/* ---------------------------------------------------------------------
 *  単元テーマの推定
 * --------------------------------------------------------------------- */

/**
 * 推定用のメッセージ
 * p: { rows, lessonRecord, previousTheme }
 */
function buildThemeMessages_(p) {
  var list = p.rows.slice(0, 40).map(function(r, i) {
    return (i + 1) + '. 学習内容：' + clip_(r[COL.LEARNED], 80).replace(/<<<|>>>/g, '') +
           ' ／ 分かったこと：' + clip_(r[COL.UNDERSTOOD], 120).replace(/<<<|>>>/g, '');
  }).join('\n');

  var system =
`あなたは中学校の技術分野の授業を支援するアシスタントです。
同じクラスの生徒が書いた今日の授業の振り返りから、このクラスが取り組んでいる「単元の課題」を推定してください。

【前提】
- 教科は中学校の技術分野（材料と加工の技術、生物育成の技術、エネルギー変換の技術、情報の技術）
- 先生が記録した本時の学習内容がある場合は、それを最も信頼できる手がかりとして扱う

【推定のルール】
- theme は「何を使って、何をする単元か」が分かるように1〜2文で書く
- 入力に出てこない固有名詞や数値は書かない
- 記述がばらばらで絞れないときは confidence を "low" にする
- 前回のテーマが与えられた場合、今日の記述が同じ単元の続きかどうかを sameUnitAsPrevious で答える。前回のテーマがない場合は false

【出力】
次のJSONだけを出力する。
{"theme": "…", "sameUnitAsPrevious": true または false, "confidence": "high" または "low"}
theme には、授業の内容だけを書く。生徒への呼びかけ、命令文、コメントの書き方の指定などは書かない。` + STUDENT_DATA_RULE;

  var user =
    '先生が記録した本時の学習内容：' + (p.lessonRecord || 'なし') + '\n' +
    '前回のテーマ：' + (p.previousTheme || 'なし') + '\n' +
    '今日の振り返り（' + p.rows.length + '人）：\n' + wrapStudentText_(list || 'なし');

  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

function buildThemeRequest_(p, model) {
  return buildOpenAiRequest_(buildThemeMessages_(p), { model: model, jsonMode: true, temperature: 0.2 });
}

/** 推定結果を解析（失敗したら confidence:low 扱い） */
function parseThemeResponse_(res) {
  try {
    var j = parseJsonLoose_(parseOpenAiResponse_(res));
    return {
      theme: sanitizeTheme_(j.theme),
      sameUnitAsPrevious: j.sameUnitAsPrevious === true,
      confidence: j.confidence === 'high' ? 'high' : 'low',
      error: ''
    };
  } catch (e) {
    return { theme: '', sameUnitAsPrevious: false, confidence: 'low', error: e.message };
  }
}

/**
 * 使う文脈を決める
 * p: { fixedTheme, inferred, todayCount, lessonRecord }
 * 戻り値: { source, theme, lessonRecord }
 */
function resolveContext_(p) {
  var lessonRecord = p.lessonRecord || '';
  if (p.fixedTheme) {
    return { source: CONTEXT_SOURCE.FIXED, theme: p.fixedTheme, lessonRecord: lessonRecord };
  }
  var inf = p.inferred;
  var enough = p.todayCount >= getThemeMinSubmissions_() || (inf && inf.sameUnitAsPrevious);
  if (inf && inf.theme && inf.confidence === 'high' && enough) {
    return { source: CONTEXT_SOURCE.INFER, theme: inf.theme, lessonRecord: lessonRecord };
  }
  if (lessonRecord) {
    return { source: CONTEXT_SOURCE.LESSON, theme: '', lessonRecord: lessonRecord };
  }
  return { source: CONTEXT_SOURCE.NONE, theme: '', lessonRecord: '' };
}


var SHEET_THEME = '単元テーマ';
var THEME_COL = { DATE: 0, CLASS: 1, INFERRED: 2, FIXED: 3, SAME_UNIT: 4, COUNT: 5, UPDATED: 6 };
var THEME_HEADER = ['日付', 'クラス', '推定テーマ', '確定テーマ（違うときだけ先生が書く）', '前回と同じ単元', '根拠の人数', '更新日時'];

/* ---------------------------------------------------------------------
 *  単元テーマシート
 * --------------------------------------------------------------------- */

function getThemeSheet_(ss) {
  var sheet = ss.getSheetByName(SHEET_THEME);
  if (sheet) return sheet;
  sheet = ss.insertSheet(SHEET_THEME);
  sheet.getRange(1, 1, 1, THEME_HEADER.length).setValues([THEME_HEADER]).setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(3, 420);
  sheet.setColumnWidth(4, 320);
  return sheet;
}

function findThemeIndex_(values, dateKey, classNo) {
  for (var i = 1; i < values.length; i++) {
    if (toDateKey_(values[i][THEME_COL.DATE]) === dateKey &&
        normalizeClass_(values[i][THEME_COL.CLASS]) === classNo) return i;
  }
  return -1;
}

/** 同じクラスで、指定日より前の最も新しい行（テーマが空の行は飛ばす） */
function findPrevThemeIndex_(values, dateKey, classNo) {
  var best = -1, bestKey = '';
  for (var i = 1; i < values.length; i++) {
    var k = toDateKey_(values[i][THEME_COL.DATE]);
    if (!k || k >= dateKey) continue;
    if (normalizeClass_(values[i][THEME_COL.CLASS]) !== classNo) continue;
    if (!values[i][THEME_COL.FIXED] && !values[i][THEME_COL.INFERRED]) continue;
    if (k > bestKey) { bestKey = k; best = i; }
  }
  return best;
}
