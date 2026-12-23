/** =====================================================================
 *  Phase2.gs ― 遅延生成（提出の約5分後に、クラスごとにまとめてAIコーチを生成）
 *  GASエディタから実行：setupPhase2（開始） / stopPhase2（停止） / processAllPendingNow / showPhase2Status
 *  トリガーから呼ばれる：processPendingComments（1分ごと）
 *  ===================================================================== */

/* =====================================================================
 *  【フェーズ2】遅延生成（提出の約5分後に、クラスごとにまとめて生成）
 *
 *  使い始め：GASエディタで setupPhase2 を一度実行する
 *    - 回答シートにP〜R列の見出しを付ける
 *    - 「単元テーマ」シートを作る
 *    - 1分ごとの定期実行（processPendingComments）を登録する
 *    - スクリプトプロパティ AI_COACH_MODE を delayed にする
 *  元に戻す：stopPhase2 を実行する（従来の「提出直後に生成」に戻る）
 *
 *  スクリプトプロパティ（任意）
 *    AI_WAIT_MINUTES       … 最初の提出から生成までの待ち時間（既定 5）
 *    THEME_MIN_SUBMISSIONS … 今日の記述だけで推定するのに必要な人数（既定 3）
 *    AI_MAX_RETRY          … エラー時の試行回数の上限（既定 3）
 * ===================================================================== */
var ANSWER_EXTRA_HEADER = ['生成状態', '使った文脈', '確認の目印'];
var MAX_ROWS_PER_RUN = 60;   // 1回の実行で生成する上限（GASの実行時間を守るため）

/** 'delayed'（遅延生成）または 'legacy'（従来どおり提出直後に生成） */
function getCoachMode_() {
  return PropertiesService.getScriptProperties().getProperty('AI_COACH_MODE') === 'delayed' ? 'delayed' : 'legacy';
}

/* ---------------------------------------------------------------------
 *  セットアップ／停止（GASエディタから実行）
 * --------------------------------------------------------------------- */

function setupPhase2() {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  var ss = getSpreadsheet_();
  var msgs = [];

  // ① 回答シートのP〜R列に見出し（既に別の内容があれば中止）
  var ans = ss.getSheetByName(SHEET_ANSWERS);
  var hdrRange = ans.getRange(1, colNo_(COL.GEN_STATUS), 1, 3);
  var hdr = hdrRange.getValues()[0];
  var empty = hdr.every(function(v) { return v === '' || v === null; });
  var same = hdr.join('|') === ANSWER_EXTRA_HEADER.join('|');
  if (!empty && !same) {
    throw new Error('回答シートのP〜R列に既に別の内容があります（' + hdr.join(' / ') + '）。列を確認してください。');
  }
  if (empty) { hdrRange.setValues([ANSWER_EXTRA_HEADER]).setFontWeight('bold'); msgs.push('回答シートにP〜R列の見出しを追加'); }

  // ② 単元テーマシート
  if (!ss.getSheetByName(SHEET_THEME)) { getThemeSheet_(ss); msgs.push('「' + SHEET_THEME + '」シートを作成'); }

  // ③ 1分ごとの定期実行
  var exists = ScriptApp.getProjectTriggers().some(function(t) {
    return t.getHandlerFunction() === 'processPendingComments';
  });
  if (!exists) {
    ScriptApp.newTrigger('processPendingComments').timeBased().everyMinutes(1).create();
    msgs.push('1分ごとの定期実行を登録');
  }

  // ④ モード切り替え
  PropertiesService.getScriptProperties().setProperty('AI_COACH_MODE', 'delayed');
  msgs.push('遅延生成モードに切り替え');

  var msg = 'フェーズ2を開始しました：' + msgs.join('、') + '。';
  Logger.log(msg);
  return msg;
}

function stopPhase2() {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'processPendingComments') ScriptApp.deleteTrigger(t);
  });
  PropertiesService.getScriptProperties().setProperty('AI_COACH_MODE', 'legacy');
  var pending = countByStatus_(GEN_STATUS.PENDING);
  var msg = '従来モード（提出直後に生成）に戻しました。' +
            (pending ? '待機中の行が ' + pending + ' 件残っています。processAllPendingNow を実行すると生成できます。' : '');
  Logger.log(msg);
  return msg;
}

/** 待ち時間を無視して、待機中の行をすべて今すぐ生成する（動作確認用・停止前の処理用） */
function processAllPendingNow() {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  var msg = processPendingComments_(true);
  Logger.log(msg);
  return msg;
}

/** 生成状態の件数（確認用） */
function countByStatus_(status) {
  var data = getAnswerData_();
  var n = 0;
  for (var i = 1; i < data.length; i++) if (String(data[i][COL.GEN_STATUS]) === status) n++;
  return n;
}

/** 動作確認用：待機・エラーの件数をログに出す */
function showPhase2Status() {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  var msg = 'モード：' + getCoachMode_() +
            ' ／ 待機 ' + countByStatus_(GEN_STATUS.PENDING) + '件' +
            ' ／ エラー ' + countByStatus_(GEN_STATUS.ERROR) + '件' +
            ' ／ 待機の印：' + (PropertiesService.getScriptProperties().getProperty('AI_PENDING') ? 'あり' : 'なし');
  Logger.log(msg);
  return msg;
}

/* ---------------------------------------------------------------------
 *  定期実行の本体（1分ごと）
 * --------------------------------------------------------------------- */

/**
 * 定期実行（1分ごと）の入口。トリガーにはこの関数名が登録されている。
 * 【セキュリティ】
 *  - ブラウザから google.script.run で呼ばれても、引数は一切使わない（待ち時間の無視はできない）
 *  - 先生以外のログインユーザーが呼んだ場合は何もしない
 *    （時間主導トリガーでの実行時は、ログインユーザーが空またはスクリプトの所有者になる）
 */
function processPendingComments() {
  var active = '';
  try { active = (Session.getActiveUser().getEmail() || '').trim().toLowerCase(); } catch (e) {}
  if (active && !isTeacherUser_()) {
    var owner = '';
    try { owner = (Session.getEffectiveUser().getEmail() || '').trim().toLowerCase(); } catch (e) {}
    if (active !== owner) return '権限がありません。';
  }
  return processPendingComments_(false);
}

/**
 * 待機中の行を、日付×クラスごとにまとめて生成する（内部用）
 * force が true のときは待ち時間を無視する（processAllPendingNow から）
 */
function processPendingComments_(force) {
  force = (force === true);
  var props = PropertiesService.getScriptProperties();
  if (!force && !props.getProperty('AI_PENDING')) return '待機中の提出はありません。';

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return '別の処理が実行中です。';
  try {
    var startedAt = Date.now();
    var ss = getSpreadsheet_();
    var sheet = ss.getSheetByName(SHEET_ANSWERS);
    var data = sheet.getDataRange().getValues();

    // ① 待機中の行を日付×クラスでまとめる
    var groups = {}, order = [], totalPending = 0;
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][COL.GEN_STATUS]) !== GEN_STATUS.PENDING) continue;
      totalPending++;
      var dateKey = toDateKey_(data[i][COL.TIMESTAMP]);
      var cls = rowClass_(data[i]);
      var key = dateKey + '|' + cls;
      if (!groups[key]) { groups[key] = { date: dateKey, cls: cls, rows: [], oldest: Infinity }; order.push(key); }
      groups[key].rows.push(i);
      var t = data[i][COL.TIMESTAMP] instanceof Date ? data[i][COL.TIMESTAMP].getTime() : new Date(data[i][COL.TIMESTAMP]).getTime();
      if (!isNaN(t) && t < groups[key].oldest) groups[key].oldest = t;
    }
    if (totalPending === 0) { clearPendingFlag_(props, startedAt); return '待機中の提出はありません。'; }

    // ② 生成してよいクラスを選ぶ（最初の提出から一定時間たった or その日のテーマが既にある）
    var themeSheet = getThemeSheet_(ss);
    var themeValues = themeSheet.getDataRange().getValues();
    var waitMs = getIntProp_('AI_WAIT_MINUTES', 5) * 60000;
    var now = Date.now();
    var ready = [], rowBudget = MAX_ROWS_PER_RUN;
    order.forEach(function(key) {
      var g = groups[key];
      g.themeIdx = findThemeIndex_(themeValues, g.date, g.cls);
      var hasTheme = g.themeIdx > 0 &&
        (themeValues[g.themeIdx][THEME_COL.FIXED] || themeValues[g.themeIdx][THEME_COL.INFERRED]);
      var ok = force || hasTheme || g.oldest === Infinity || (now - g.oldest >= waitMs);
      if (ok && rowBudget > 0) {
        g.rows = g.rows.slice(0, rowBudget);
        rowBudget -= g.rows.length;
        g.hasTheme = !!hasTheme;
        ready.push(g);
      }
    });
    if (ready.length === 0) return '待ち時間中のクラスがあります（' + totalPending + '件待機）。';

    var model = getModel_();
    var glossary = loadGlossary_(ss);
    ready.forEach(function(g) { g.lessonRecord = getLessonRecord_(ss, g.date); });

    // ③ テーマがまだないクラスは推定する（同じ日・同じクラスの全員分の記述を使う）
    var needInfer = ready.filter(function(g) { return !g.hasTheme; });
    needInfer.forEach(function(g) {
      g.allRows = collectClassRows_(data, g.date, g.cls);
      var pi = findPrevThemeIndex_(themeValues, g.date, g.cls);
      g.prevTheme = pi > 0 ? sanitizeTheme_(themeValues[pi][THEME_COL.FIXED] || themeValues[pi][THEME_COL.INFERRED]) : '';
      g.prevFixed = pi > 0 ? String(themeValues[pi][THEME_COL.FIXED] || '') : '';
    });
    var inferRes = needInfer.length ? UrlFetchApp.fetchAll(needInfer.map(function(g) {
      return buildThemeRequest_({ rows: g.allRows, lessonRecord: g.lessonRecord, previousTheme: g.prevTheme }, model);
    })) : [];
    needInfer.forEach(function(g, k) {
      var r = parseThemeResponse_(inferRes[k]);
      if (!g.prevTheme) r.sameUnitAsPrevious = false;
      var ctx = resolveContext_({ fixedTheme: '', inferred: r, todayCount: g.allRows.length, lessonRecord: g.lessonRecord });
      var carried = (r.sameUnitAsPrevious && g.prevFixed) ? g.prevFixed : '';   // 前回の確定テーマを引き継ぐ
      var vals = [g.date, g.cls, ctx.source === CONTEXT_SOURCE.INFER ? r.theme : '', carried,
                  r.sameUnitAsPrevious ? 'はい' : 'いいえ', g.allRows.length, new Date()];
      if (g.themeIdx > 0) {
        themeSheet.getRange(g.themeIdx + 1, 1, 1, vals.length).setValues(safeValues_([vals]));
        themeValues[g.themeIdx] = vals;
      } else {
        themeSheet.appendRow(vals.map(safeCell_));
        themeValues.push(vals);
        g.themeIdx = themeValues.length - 1;
      }
    });

    // ④ 使う文脈を決める（確定 → 推定 → 授業設定のみ → 手がかりなし）
    ready.forEach(function(g) {
      var tv = themeValues[g.themeIdx] || [];
      var fixed = String(tv[THEME_COL.FIXED] || '');
      var inferred = sanitizeTheme_(tv[THEME_COL.INFERRED]);
      if (fixed)               g.ctx = { source: CONTEXT_SOURCE.FIXED,  theme: fixed,    lessonRecord: g.lessonRecord };
      else if (inferred)       g.ctx = { source: CONTEXT_SOURCE.INFER,  theme: inferred, lessonRecord: g.lessonRecord };
      else if (g.lessonRecord) g.ctx = { source: CONTEXT_SOURCE.LESSON, theme: '',       lessonRecord: g.lessonRecord };
      else                     g.ctx = { source: CONTEXT_SOURCE.NONE,   theme: '',       lessonRecord: '' };
    });

    // ⑤ コメントをまとめて生成し、書き込む
    var cases = [];
    ready.forEach(function(g) { g.rows.forEach(function(i) { cases.push({ g: g, i: i }); }); });
    var res = UrlFetchApp.fetchAll(cases.map(function(c) {
      return buildAiCoachRequestV2_(data[c.i], c.g.ctx, model, glossary);
    }));

    var maxRetry = getIntProp_('AI_MAX_RETRY', 3);
    var done = 0, failed = 0, retry = 0;
    cases.forEach(function(c, k) {
      var rowNo = c.i + 1;
      try {
        var r = parseAiCoachResponse_(res[k]);
        sheet.getRange(rowNo, colNo_(COL.AI_COACH)).setValue(safeCell_(r.comment));
        sheet.getRange(rowNo, colNo_(COL.GEN_STATUS), 1, 3).setValues([[GEN_STATUS.DONE, c.g.ctx.source, buildCheckFlag_(r)]]);
        done++;
      } catch (e) {
        var m = String(data[c.i][COL.CHECK_FLAG] || '').match(/^再試行:(\d+)/);
        var n = (m ? parseInt(m[1], 10) : 0) + 1;
        if (n >= maxRetry) {
          sheet.getRange(rowNo, colNo_(COL.GEN_STATUS), 1, 3).setValues([[GEN_STATUS.ERROR, c.g.ctx.source, safeCell_('エラー：' + e.message)]]);
          failed++;
        } else {
          sheet.getRange(rowNo, colNo_(COL.GEN_STATUS), 1, 3).setValues([[GEN_STATUS.PENDING, '', '再試行:' + n]]);
          retry++;
        }
      }
    });

    // 【高速化】書き込んだ生徒の記録・広場のキャッシュを消す
    invalidateRowsCache_(cases.map(function(c) { return data[c.i]; }));

    // ⑥ 待機中の行がなくなったら「待機あり」の印を消す
    var remaining = totalPending - done - failed;
    if (remaining <= 0) clearPendingFlag_(props, startedAt);

    return ready.length + 'クラス・' + cases.length + '件を処理：生成 ' + done + '件、再試行待ち ' + retry +
           '件、エラー ' + failed + '件。残りの待機 ' + remaining + '件。';
  } finally {
    lock.releaseLock();
  }
}

/** 処理開始より後に新しい提出がなければ「待機あり」の印を消す */
function clearPendingFlag_(props, startedAt) {
  var f = props.getProperty('AI_PENDING');
  if (f && Number(f) <= startedAt) props.deleteProperty('AI_PENDING');
}
