/** =====================================================================
 *  Roster.gs ― 名簿（任意）
 *  「名簿」シートがあれば、生徒のクラスは名簿で決める（フォームで別のクラスを選んでも無視）。
 *
 *  GASエディタから実行：setupRosterSheet（名簿シートの下書きを作る）
 *  ===================================================================== */

/* ---------------------------------------------------------------------
 *  名簿（任意）：「名簿」シートがあれば、生徒のクラスは名簿から決める
 *  A列：メールアドレス / B列：クラス（1,2,3,4,桑の木）
 *  名簿がない場合は、従来どおりフォームで選んだクラスを使う
 * --------------------------------------------------------------------- */

var SHEET_ROSTER = '名簿';

/** 名簿を { email: classNo } の形で返す（シートがなければ null）。5分キャッシュ */
function loadRoster_() {
  var cache = CacheService.getScriptCache();
  var cached = cache.get('ROSTER_JSON');
  if (cached) {
    var obj = JSON.parse(cached);
    return obj.__none ? null : obj;
  }
  var sheet = getSpreadsheet_().getSheetByName(SHEET_ROSTER);
  var map = null;
  if (sheet && sheet.getLastRow() > 1) {
    map = {};
    sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues().forEach(function(r) {
      var em = String(r[0] || '').trim().toLowerCase();
      var cls = normalizeClass_(r[1]);
      if (em && CLASS_LIST.indexOf(cls) !== -1) map[em] = cls;
    });
  }
  try {
    cache.put('ROSTER_JSON', JSON.stringify(map || { __none: true }), 300);
  } catch (e) {}   // 名簿が大きすぎてキャッシュできない場合は毎回読む
  return map;
}

/** 【教師専用・GASエディタから実行】名簿シートを作る（既にあれば何もしない） */
function setupRosterSheet() {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  var ss = getSpreadsheet_();
  if (ss.getSheetByName(SHEET_ROSTER)) return '「' + SHEET_ROSTER + '」シートは既にあります。';
  var sheet = ss.insertSheet(SHEET_ROSTER);
  sheet.getRange(1, 1, 1, 2).setValues([['メールアドレス', 'クラス（1,2,3,4,桑の木）']]).setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.setColumnWidth(1, 300);
  // 回答シートにある「メールアドレス→最後に選んだクラス」を下書きとして入れる（先生が確認・修正する）
  var data = getAnswerData_();
  var seen = {};
  for (var i = 1; i < data.length; i++) {
    var em = String(data[i][COL.EMAIL] || '').trim().toLowerCase();
    var cls = normalizeClass_(data[i][COL.CLASS_NO]);
    if (em && CLASS_LIST.indexOf(cls) !== -1) seen[em] = cls;
  }
  var rows = Object.keys(seen).sort().map(function(em) { return [em, seen[em]]; });
  if (rows.length) sheet.getRange(2, 1, rows.length, 2).setValues(safeValues_(rows));
  CacheService.getScriptCache().remove('ROSTER_JSON');
  bumpCacheGeneration_();
  return '「' + SHEET_ROSTER + '」シートを作成しました（' + rows.length + '名分の下書き）。内容を確認・修正してください。';
}

/** 1回の実行の中で名簿を使い回す */
var rosterMemo_ = undefined;

/**
 * 【セキュリティ】行のクラスを決める
 * 「名簿」シートに登録されている生徒は名簿のクラスを使う（フォームで別のクラスを選んでも無視）。
 * 名簿がない・未登録の生徒は、フォームで選んだクラスを使う。
 */
function rowClass_(row) {
  if (rosterMemo_ === undefined) {
    try { rosterMemo_ = loadRoster_(); } catch (e) { rosterMemo_ = null; }
  }
  if (rosterMemo_) {
    var em = String(row[COL.EMAIL] || '').trim().toLowerCase();
    if (rosterMemo_[em]) return rosterMemo_[em];
  }
  return normalizeClass_(row[COL.CLASS_NO]);
}
