/** =====================================================================
 *  FormSubmit.gs ― フォーム送信時の処理
 *  トリガーから呼ばれる：onFormSubmit（フォーム送信時トリガーに登録する関数）
 *  提出回数の上限チェックと、従来モード（提出直後にAIコーチを生成）の処理。
 *  ===================================================================== */

/* ---------------------------------------------------------------------
 *  提出回数の上限（API費用の増加・連続提出による負荷を防ぐ）
 *  スクリプトプロパティ AI_DAILY_LIMIT_PER_USER（既定 5）
 * --------------------------------------------------------------------- */

var DAILY_LIMIT_SCAN_ROWS = 2000;

/** 同じ生徒の、同じ日の提出が上限を超えているか（row は回答シート上の行番号・1始まり） */
function isOverDailyLimit_(sheet, rowNo) {
  var limit = getIntProp_('AI_DAILY_LIMIT_PER_USER', 5);
  if (limit <= 0) return false;
  // 【高速化】回答は時刻順に並ぶので、直近の行だけを読む（1日の提出数より十分多い範囲）
  var start = Math.max(2, rowNo - DAILY_LIMIT_SCAN_ROWS);
  var values = sheet.getRange(start, 1, rowNo - start + 1, colNo_(COL.EMAIL)).getValues();
  var me = values[values.length - 1];
  var email = String(me[COL.EMAIL] || '').trim().toLowerCase();
  var day = toDateKey_(me[COL.TIMESTAMP]);
  if (!email || !day) return false;
  var n = 0;
  for (var i = 0; i < values.length - 1; i++) {   // 今回の行（最後の行）は数えない
    if (String(values[i][COL.EMAIL] || '').trim().toLowerCase() === email &&
        toDateKey_(values[i][COL.TIMESTAMP]) === day) n++;
  }
  return n >= limit;   // 今回より前に limit 回提出していたら超過
}

/** 生徒に見せるエラー時の定型文 */
var STUDENT_ERROR_TEXT = 'コメントを準備できませんでした。先生からのコメントを待ってね。';
var STUDENT_LIMIT_TEXT = '今日の振り返りはたくさん提出されているため、AIコーチのコメントはお休みします。';

/**
 * フォーム送信時（AIコーチ回答）
 * 授業の文脈（lessonContext）を自動取得してAIに渡す
 */
function onFormSubmit(e) {
  // 【セキュリティ】トリガー以外（ブラウザからの google.script.run など）から呼ばれた場合は何もしない
  if (!e || !e.range || typeof e.range.getSheet !== 'function' || !Array.isArray(e.values)) return;

  var sheet = e.range.getSheet();
  if (sheet.getName() !== SHEET_ANSWERS) return;
  try {
    handleFormSubmit_(e, sheet);
  } finally {
    // 【高速化】提出した生徒の記録・その日の広場・日付一覧のキャッシュを消す
    invalidateRowsCache_(sheet.getRange(e.range.getRow(), 1, 1, colNo_(COL.CLASS_NO)).getValues());
  }
}

function handleFormSubmit_(e, sheet) {
  var row  = e.range.getRow();
  var data = e.values; // 文字列の配列（列の並びはシートと同じ）

  // 【費用対策】同じ生徒の1日の提出が上限を超えたら、AIを呼ばない
  if (isOverDailyLimit_(sheet, row)) {
    sheet.getRange(row, colNo_(COL.AI_COACH)).setValue(STUDENT_LIMIT_TEXT);
    sheet.getRange(row, colNo_(COL.GEN_STATUS), 1, 3).setValues([[GEN_STATUS.DONE, '', '提出回数の上限']]);
    return;
  }

  // 【フェーズ2】遅延生成モード：ここではAIを呼ばず「待機」にするだけ
  if (getCoachMode_() === 'delayed') {
    sheet.getRange(row, colNo_(COL.GEN_STATUS)).setValue(GEN_STATUS.PENDING);
    PropertiesService.getScriptProperties().setProperty('AI_PENDING', String(Date.now()));
    return;
  }

  // 従来モード（setupPhase2 を実行するまではこちら）
  var targetDate = '';
  if (data[COL.TIMESTAMP]) {
    try {
      targetDate = toDateKey_(new Date(data[COL.TIMESTAMP]));
    } catch (err) {
      targetDate = toDateKey_(data[COL.TIMESTAMP]);
    }
  }

  var lessonContext = getLessonContext_(getSpreadsheet_(), targetDate, '技術科の授業');
  var studentInput = buildStudentInput_(data, '未入力');

  try {
    var comment = sanitizeComment_(generateAiCommentWithContext_(studentInput, lessonContext));
    if (!comment) throw new Error('コメントが空でした');
    sheet.getRange(row, colNo_(COL.AI_COACH)).setValue(safeCell_(comment));
  } catch (err) {
    // 【情報漏えい対策】生徒に見えるM列には定型文だけを書き、詳しいエラーはR列（先生用）とログに残す
    console.error('[onFormSubmit] 行 ' + row + '：' + err.message);
    sheet.getRange(row, colNo_(COL.AI_COACH)).setValue(STUDENT_ERROR_TEXT);
    sheet.getRange(row, colNo_(COL.CHECK_FLAG)).setValue(safeCell_('エラー：' + err.message));
  }
}
