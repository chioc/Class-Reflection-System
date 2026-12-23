/** =====================================================================
 *  Common.gs ― 共通ヘルパー
 *  スプレッドシートの取得、回答シートの読み込み（日付ごとの読み込みを含む）、
 *  日付・クラス・氏名の変換、スクリプトプロパティの読み込みなど、どの機能からも使う処理。
 *  1回の実行の中でスプレッドシートや設定を使い回す仕組み（memo_）もここにある。
 *  ===================================================================== */

/* =====================================================================
 *  共通ヘルパー
 * ===================================================================== */

/** 0始まりインデックス → 1始まりの列番号 */
function colNo_(idx) {
  return idx + 1;
}

/* =====================================================================
 *  【高速化】1回の実行の中での使い回し
 *  GASでは SpreadsheetApp.openById やプロパティの読み込みが1回ごとに時間がかかるため、
 *  同じ実行の中では1度だけ行う。
 * ===================================================================== */
var memo_ = {};

/** スクリプトプロパティ（1回の実行で1度だけ読む） */
function scriptProps_() {
  if (!memo_.props) memo_.props = PropertiesService.getScriptProperties().getProperties();
  return memo_.props;
}

function getSpreadsheet_() {
  if (memo_.ss) return memo_.ss;
  var ssId = scriptProps_().SPREADSHEET_ID;
  if (!ssId) throw new Error('SPREADSHEET_IDが設定されていません。');
  memo_.ss = SpreadsheetApp.openById(ssId);
  return memo_.ss;
}

/** 回答シート */
function getAnswerSheet_() {
  if (memo_.answerSheet) return memo_.answerSheet;
  var sheet = getSpreadsheet_().getSheetByName(SHEET_ANSWERS);
  if (!sheet) throw new Error('シート「' + SHEET_ANSWERS + '」が見つかりません。');
  memo_.answerSheet = sheet;
  return sheet;
}

/** 回答シートの全データ（見出し行を含む） */
function getAnswerData_() {
  return getAnswerSheet_().getDataRange().getValues();
}

/** 回答シートで読む列数（A〜R列。シートの列がそれより多くても余分な列は読まない） */
function answerWidth_() {
  return colNo_(COL.CHECK_FLAG);
}

/**
 * 【高速化】指定日の行だけを読む
 * 1) A列（タイムスタンプ）だけを読んで、その日の最初と最後の行を探す
 * 2) その範囲だけをA〜R列で読む
 * フォームの回答は時刻順に追加されるため、同じ日の行はほぼ連続している。
 * 戻り値：{ start: 最初の行番号（1始まり）, rows: 行データの配列 }
 *   rows には途中に別の日の行が混ざることがあるので、呼び出し側で日付を確認すること。
 */
function readDateBlock_(dateKey) {
  var sheet = getAnswerSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return { start: 2, rows: [] };
  var ts = sheet.getRange(2, 1, last - 1, 1).getValues();
  var first = -1, end = -1;
  for (var i = 0; i < ts.length; i++) {
    if (toDateKey_(ts[i][0]) === dateKey) {
      if (first < 0) first = i;
      end = i;
    }
  }
  if (first < 0) return { start: 2, rows: [] };
  return { start: first + 2, rows: sheet.getRange(first + 2, 1, end - first + 1, answerWidth_()).getValues() };
}

/** セルの値を 'yyyy/MM/dd' の日付キーに変換（変換できなければ ''） */
var DATE_KEY_BUCKET_MS = 15 * 60 * 1000;   // 時差は15分単位なので、15分ごとに結果を使い回せる
function toDateKey_(v) {
  if (v instanceof Date) {
    // 【高速化】Utilities.formatDate は呼び出しに時間がかかるため、15分単位で結果を覚えておく
    var t = v.getTime();
    if (isNaN(t)) return '';
    var bucket = Math.floor(t / DATE_KEY_BUCKET_MS);
    var dk = memo_.dateKeys || (memo_.dateKeys = {});
    if (dk[bucket] === undefined) {
      if (!memo_.tz) memo_.tz = Session.getScriptTimeZone();
      dk[bucket] = Utilities.formatDate(v, memo_.tz, 'yyyy/MM/dd');
    }
    return dk[bucket];
  }
  if (v === null || v === undefined || v === '') return '';
  return v.toString().substring(0, 10).replace(/-/g, '/');
}

/** 'yyyy/MM/dd' 形式かどうか */
function isValidDateKey_(s) {
  return typeof s === 'string' && /^\d{4}\/\d{2}\/\d{2}$/.test(s);
}

/**
 * クラス番号を正規化（"1" / 1 / "１" / "1組" → "1"、"桑の木" はそのまま）
 */
function normalizeClass_(v) {
  if (v === null || v === undefined) return '';
  return String(v)
    .trim()
    .replace(/[０-９]/g, function(c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/組$/, '');
}

/** 行データから氏名を取得（クラスに対応する列を優先） */
function getNameByClass_(row) {
  var col = NAME_COL_BY_CLASS[normalizeClass_(row[COL.CLASS_NO])];
  if (col !== undefined && row[col] && row[col].toString().trim()) {
    return row[col].toString().trim();
  }
  // クラス列と氏名列が食い違っている場合の保険：氏名列のどれかに値があれば使う
  for (var c = COL.NAME_1; c <= COL.NAME_KUWA; c++) {
    if (row[c] && row[c].toString().trim()) return row[c].toString().trim();
  }
  return '';
}

/** 「授業設定」シートから指定日の文脈を取得（シートが無くても落ちない） */
function getLessonContext_(ss, targetDate, defaultText) {
  var configSheet = ss.getSheetByName('授業設定');
  if (!configSheet) return defaultText;
  var configData = configSheet.getDataRange().getValues();
  for (var j = 1; j < configData.length; j++) {
    if (toDateKey_(configData[j][0]) === targetDate) {
      return configData[j][1] || defaultText;
    }
  }
  return defaultText;
}

/** 配列をランダムに並べ替える（広場の匿名番号を提出順と結びつけないため） */
function shuffle_(arr) {
  for (var i = arr.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

/** 文字列を指定の長さで切る */
function clip_(v, max) {
  var s = String(v || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.substring(0, max) + '…' : s;
}

/** JSONを寛容に解析する（コードブロックや前後の文字を取り除く） */
function parseJsonLoose_(text) {
  var s = String(text || '').replace(/```(json)?/g, '');
  var start = s.indexOf('{');
  var end = s.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('JSONが見つかりません');
  return JSON.parse(s.substring(start, end + 1));
}

/** クラス番号 → 表示名 */
function classLabel_(c) {
  return c === '桑の木' ? '桑の木' : c + '組';
}

function getIntProp_(key, def) {
  var v = parseInt(PropertiesService.getScriptProperties().getProperty(key), 10);
  return isNaN(v) ? def : v;
}
