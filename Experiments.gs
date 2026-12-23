/** =====================================================================
 *  Experiments.gs ― 試行・比較ツール（教師専用・GASエディタから実行）
 *  回答シートには書き込まず、結果は別のシートに出力する。
 *
 *  GASエディタから実行：runModelComparison（モデル比較） / runPhase1Trial（新しいAIコーチの試行）
 *  実行前に、このファイルの COMPARE_CONFIG / PHASE1_CONFIG を書き換える。
 *  ===================================================================== */

/* =====================================================================
 *  モデル比較テスト（教師専用・GASエディタから実行）
 *  回答シートには書き込まず、「モデル比較」シートに結果を出力する
 * ===================================================================== */

/** 比較の設定（ここを書き換えてから runModelComparison を実行） */
var COMPARE_CONFIG = {
  TARGET_DATE:  '',               // 'yyyy/MM/dd'。空なら最新の提出日
  MODEL_A:      'gpt-4o-mini',    // 現行モデル
  MODEL_B:      'gpt-6-luna',     // 移行候補
  MAX_STUDENTS: 10                // 比較する人数（多すぎると時間がかかる）
};

/** 先生コメント素案の禁止ワード（プロンプトと同じもの） */
var DRAFT_FORBIDDEN_WORDS = ['期待しています', '素晴らしいですね', 'すごいですね', '頑張ってください'];

/** GASエディタから実行する入口 */
function runModelComparison() {
  var msg = compareModels_(
    COMPARE_CONFIG.TARGET_DATE,
    COMPARE_CONFIG.MODEL_A,
    COMPARE_CONFIG.MODEL_B,
    COMPARE_CONFIG.MAX_STUDENTS
  );
  Logger.log(msg);
  return msg;
}

function compareModels_(targetDate, modelA, modelB, maxStudents) {
  if (!isTeacherUser_()) throw new Error('権限がありません。');

  var ss = getSpreadsheet_();
  var data = ss.getSheetByName(SHEET_ANSWERS).getDataRange().getValues();

  // 対象日（未指定なら最新の提出日）
  if (!targetDate) {
    for (var d = 1; d < data.length; d++) {
      var k = toDateKey_(data[d][COL.TIMESTAMP]);
      if (k && k > targetDate) targetDate = k;
    }
  }
  if (!isValidDateKey_(targetDate)) throw new Error('対象日が正しくありません：' + targetDate);

  // 対象の行
  var rows = [];
  for (var i = 1; i < data.length && rows.length < maxStudents; i++) {
    if (toDateKey_(data[i][COL.TIMESTAMP]) === targetDate) rows.push(data[i]);
  }
  if (rows.length === 0) throw new Error(targetDate + ' の提出がありません。');

  var coachContext = getLessonContext_(ss, targetDate, '技術科の授業');
  var draftContext = getLessonContext_(ss, targetDate, '本時の詳細は未設定です。');

  // 比較ケース：各生徒 × {AIコーチ, 先生素案}
  var cases = [];
  rows.forEach(function(row) {
    cases.push({ row: row, type: 'AIコーチ',
                 messages: buildAiCoachMessages_(buildStudentInput_(row, '未入力'), coachContext), temperature: 0.6 });
    cases.push({ row: row, type: '先生素案',
                 messages: buildTeacherDraftMessages_(buildStudentInput_(row, ''), draftContext), temperature: 0.5 });
  });

  // モデルごとに並列実行して所要時間を計測
  var runModel = function(model) {
    var requests = cases.map(function(c) {
      return buildOpenAiRequest_(c.messages, { model: model, temperature: c.temperature });
    });
    var t0 = Date.now();
    var responses = UrlFetchApp.fetchAll(requests);
    var sec = (Date.now() - t0) / 1000;
    var outputs = responses.map(function(res) {
      try { return parseOpenAiResponse_(res); } catch (e) { return '【エラー】' + e.message; }
    });
    return { sec: sec, outputs: outputs };
  };
  var resultA = runModel(modelA);
  var resultB = runModel(modelB);

  // 禁止ワードの検出（先生素案のみ）
  var checkForbidden = function(type, text) {
    if (type !== '先生素案') return '';
    return DRAFT_FORBIDDEN_WORDS.filter(function(w) { return text.indexOf(w) !== -1; }).join('、');
  };

  // 結果シートに出力（氏名は出さない）
  var sheet = ss.getSheetByName('モデル比較') || ss.insertSheet('モデル比較');
  sheet.clear();
  sheet.getRange(1, 1, 2, 6).setValues(safeValues_([
    ['対象日', targetDate, '実行日時', new Date(), '人数', rows.length],
    ['A：' + modelA + ' 一括処理時間(秒)', resultA.sec, 'B：' + modelB + ' 一括処理時間(秒)', resultB.sec, '', '']
  ]));

  var header = ['No', 'クラス', '種別', '学習内容', '分かったこと', '難しかったこと', '自己評価',
                'A：' + modelA, 'A文字数', 'A禁止ワード',
                'B：' + modelB, 'B文字数', 'B禁止ワード'];
  var body = cases.map(function(c, idx) {
    var a = resultA.outputs[idx];
    var b = resultB.outputs[idx];
    return [
      Math.floor(idx / 2) + 1,
      normalizeClass_(c.row[COL.CLASS_NO]),
      c.type,
      c.row[COL.LEARNED], c.row[COL.UNDERSTOOD], c.row[COL.DIFFICULT], c.row[COL.SELF_EVAL],
      a, a.length, checkForbidden(c.type, a),
      b, b.length, checkForbidden(c.type, b)
    ];
  });
  sheet.getRange(4, 1, 1, header.length).setValues(safeValues_([header])).setFontWeight('bold');
  sheet.getRange(5, 1, body.length, header.length).setValues(safeValues_(body)).setWrap(true).setVerticalAlignment('top');
  sheet.setFrozenRows(4);
  [4, 5, 6, 8, 11].forEach(function(col) { sheet.setColumnWidth(col, col >= 8 ? 320 : 180); });

  return targetDate + ' の ' + rows.length + ' 名分（' + cases.length + ' 件）を比較しました。' +
         'A ' + resultA.sec + '秒 / B ' + resultB.sec + '秒。「モデル比較」シートを確認してください。';
}

/* =====================================================================
 *  【フェーズ1】単元テーマの推定＋新しいAIコーチ（試行）
 *  - 回答シートには書き込まない。結果は「フェーズ1試行」シートに出力する
 *  - 単元テーマの推定・用語集・新しいAIコーチは Theme.gs / Glossary.gs / AiCoach.gs にあり、
 *    フェーズ2（遅延生成）でもそのまま使う
 * ===================================================================== */

/** 試行の設定（ここを書き換えてから runPhase1Trial を実行） */
var PHASE1_CONFIG = {
  TARGET_DATE: ''   // 'yyyy/MM/dd'。空なら最新の提出日
};

/* ---------------------------------------------------------------------
 *  フェーズ1の試行（GASエディタから runPhase1Trial を実行）
 * --------------------------------------------------------------------- */

function runPhase1Trial() {
  var msg = phase1Trial_(PHASE1_CONFIG.TARGET_DATE);
  Logger.log(msg);
  return msg;
}

function phase1Trial_(targetDate) {
  if (!isTeacherUser_()) throw new Error('権限がありません。');

  var ss = getSpreadsheet_();
  var data = ss.getSheetByName(SHEET_ANSWERS).getDataRange().getValues();

  if (!targetDate) {
    for (var d = 1; d < data.length; d++) {
      var k = toDateKey_(data[d][COL.TIMESTAMP]);
      if (k && k > targetDate) targetDate = k;
    }
  }
  if (!isValidDateKey_(targetDate)) throw new Error('対象日が正しくありません：' + targetDate);

  var lessonRecord = getLessonRecord_(ss, targetDate);
  var model = getModel_();
  var glossary = loadGlossary_(ss);

  // 対象日に提出があるクラス
  var classes = CLASS_LIST.map(function(c) {
    return { classNo: c, rows: collectClassRows_(data, targetDate, c) };
  }).filter(function(g) { return g.rows.length > 0; });
  if (classes.length === 0) throw new Error(targetDate + ' の提出がありません。');

  // ① 前回の授業のテーマ（本番では「単元テーマ」シートから読む。試行ではその場で推定する）
  classes.forEach(function(g) {
    g.prevDate = findPreviousDate_(data, targetDate, g.classNo);
    g.prevRows = g.prevDate ? collectClassRows_(data, g.prevDate, g.classNo) : [];
  });
  var prevTargets = classes.filter(function(g) { return g.prevRows.length > 0; });
  var prevRes = UrlFetchApp.fetchAll(prevTargets.map(function(g) {
    return buildThemeRequest_({ rows: g.prevRows, lessonRecord: getLessonRecord_(ss, g.prevDate), previousTheme: '' }, model);
  }));
  prevTargets.forEach(function(g, i) {
    var r = parseThemeResponse_(prevRes[i]);
    g.prevTheme = r.confidence === 'high' ? r.theme : '';
  });

  // ② 今日のテーマを推定
  var t0 = Date.now();
  var themeRes = UrlFetchApp.fetchAll(classes.map(function(g) {
    return buildThemeRequest_({ rows: g.rows, lessonRecord: lessonRecord, previousTheme: g.prevTheme || '' }, model);
  }));
  classes.forEach(function(g, i) {
    g.inferred = parseThemeResponse_(themeRes[i]);
    if (!g.prevTheme) g.inferred.sameUnitAsPrevious = false;   // 前回のテーマがなければ「同じ単元」は無効
    g.ctx = resolveContext_({ fixedTheme: '', inferred: g.inferred, todayCount: g.rows.length, lessonRecord: lessonRecord });
  });

  // ③ 全員分のコメントをまとめて生成
  var cases = [];
  classes.forEach(function(g) {
    g.rows.forEach(function(row) { cases.push({ g: g, row: row }); });
  });
  var coachRes = UrlFetchApp.fetchAll(cases.map(function(c) {
    return buildAiCoachRequestV2_(c.row, c.g.ctx, model, glossary);
  }));
  var sec = Math.round((Date.now() - t0) / 100) / 10;

  // ④ 結果を集計
  var reMijika = /身近|身の回り/;
  var reSelfEval = /自己評価|[ABC]評価|評価[ABC]|[ABC]の(手応え|自己)/;
  var rePraise = /すばらしい|素晴らしい|すごい|大きな発見|大きな一歩|大切な気づき/;
  var reGeneric = /(情報.{0,8}エネルギー|エネルギー.{0,8}情報)/;   // 技術の総称を並べた言い回し
  var stats = { oldMijika: 0, newMijika: 0, oldEval: 0, newEval: 0, oldPraise: 0, newPraise: 0, oldGeneric: 0, newGeneric: 0, over120: 0,
                check: 0, question: 0, error: 0 };

  var body = cases.map(function(c, idx) {
    var oldC = String(c.row[COL.AI_COACH] || '');
    var newC = '', flag = '';
    try {
      var r = parseAiCoachResponse_(coachRes[idx]);
      newC = r.comment;
      flag = buildCheckFlag_(r);
      if (r.hasExplanation) stats.check++;
      if (r.hasQuestion) stats.question++;
    } catch (e) {
      newC = '【エラー】' + e.message;
      stats.error++;
    }
    if (reMijika.test(oldC)) stats.oldMijika++;
    if (reMijika.test(newC)) stats.newMijika++;
    if (reSelfEval.test(oldC)) stats.oldEval++;
    if (reSelfEval.test(newC)) stats.newEval++;
    if (rePraise.test(oldC)) stats.oldPraise++;
    if (rePraise.test(newC)) stats.newPraise++;
    if (reGeneric.test(oldC)) stats.oldGeneric++;
    if (reGeneric.test(newC)) stats.newGeneric++;
    if (newC.length > 120) stats.over120++;
    return [
      idx + 1,
      classLabel_(c.g.classNo),
      c.row[COL.LEARNED], c.row[COL.UNDERSTOOD], c.row[COL.DIFFICULT],
      oldC,
      newC,
      newC.length,
      c.g.ctx.source,
      flag
    ];
  });

  // ⑤ 「フェーズ1試行」シートに出力（氏名・メールアドレスは出さない）
  var sheet = ss.getSheetByName('フェーズ1試行') || ss.insertSheet('フェーズ1試行');
  sheet.clear();

  var summary = [
    ['対象日', targetDate, '実行日時', new Date(), 'モデル', model],
    ['人数', cases.length, '生成時間(秒)', sec, '授業設定の記録', lessonRecord || 'なし'],
    ['「身近・身の回り」（現在→新）', stats.oldMijika + ' → ' + stats.newMijika,
     '自己評価への言及（現在→新）', stats.oldEval + ' → ' + stats.newEval,
     '決まり文句のほめ言葉（現在→新）', stats.oldPraise + ' → ' + stats.newPraise],
    ['要確認', stats.check, '質問あり', stats.question, 'エラー', stats.error],
    ['技術の総称を並べた言い回し（現在→新）', stats.oldGeneric + ' → ' + stats.newGeneric,
     '120字超え（新）', stats.over120, '用語集', glossary.length + '語']
  ];
  sheet.getRange(1, 1, summary.length, 6).setValues(safeValues_(summary));

  var themeHeader = [['クラス', '今日の人数', '前回の日付', '前回のテーマ（推定）', '今日の推定テーマ', '前回と同じ単元', '確かさ', '使う文脈']];
  var themeRows = classes.map(function(g) {
    return [
      classLabel_(g.classNo), g.rows.length, g.prevDate || 'なし', g.prevTheme || 'なし',
      g.inferred.theme || ('（推定できず）' + g.inferred.error),
      g.inferred.sameUnitAsPrevious ? 'はい' : 'いいえ',
      g.inferred.confidence, g.ctx.source
    ];
  });
  var themeTop = summary.length + 2;
  sheet.getRange(themeTop, 1, 1, 8).setValues(themeHeader).setFontWeight('bold');
  sheet.getRange(themeTop + 1, 1, themeRows.length, 8).setValues(safeValues_(themeRows)).setWrap(true).setVerticalAlignment('top');

  var header = [['No', 'クラス', '学習内容', '分かったこと', '難しかったこと',
                 '現在のAIコーチ', '新しいAIコーチ', '文字数', '使った文脈', '確認の目印']];
  var top = themeTop + themeRows.length + 3;
  sheet.getRange(top, 1, 1, header[0].length).setValues(header).setFontWeight('bold');
  sheet.getRange(top + 1, 1, body.length, header[0].length).setValues(safeValues_(body)).setWrap(true).setVerticalAlignment('top');
  sheet.setFrozenRows(0);
  [[3, 160], [4, 200], [5, 200], [6, 300], [7, 300]].forEach(function(w) { sheet.setColumnWidth(w[0], w[1]); });

  return targetDate + '：' + classes.length + 'クラス・' + cases.length + '件を試行しました（' + sec + '秒）。' +
         '「身近・身の回り」' + stats.oldMijika + '→' + stats.newMijika + '件、自己評価への言及 ' + stats.oldEval + '→' + stats.newEval +
         '件、決まり文句のほめ言葉 ' + stats.oldPraise + '→' + stats.newPraise +
         '件、要確認 ' + stats.check + '件、質問あり ' + stats.question + '件、エラー ' + stats.error + '件。「フェーズ1試行」シートを確認してください。';
}
