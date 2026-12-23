/** =====================================================================
 *  TeacherTools.gs ― 教師専用の一括処理
 *  画面の「クラス全体分析」タブから呼ばれる：
 *  getClassSummary（AI分析） / generateTeacherDraftsBulk（先生コメント素案をO列に作成） / bulkReEvaluate（AIコーチの再生成）
 *  ===================================================================== */

/* =====================================================================
 *  教師専用
 * ===================================================================== */

/**
 * 【教師専用】O列に文脈付きで先生コメント素案を作成
 */
function generateTeacherDraftsBulk(targetDate) {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  if (!isValidDateKey_(targetDate)) throw new Error('日付の指定が正しくありません。');

  var ss = getSpreadsheet_();
  var lessonContext = getLessonContext_(ss, targetDate, '本時の詳細は未設定です。');

  var sheet = getAnswerSheet_();
  var block = readDateBlock_(targetDate);   // 【高速化】その日の行だけを読む
  var count = 0;

  for (var i = 0; i < block.rows.length; i++) {
    if (toDateKey_(block.rows[i][COL.TIMESTAMP]) !== targetDate) continue;
    try {
      var draft = generateAiTeacherDraftWithContext_(buildStudentInput_(block.rows[i], ''), lessonContext);
      sheet.getRange(block.start + i, colNo_(COL.TEACHER_DRAFT)).setValue(safeCell_(sanitizeComment_(draft)));
      count++;
    } catch (e) {}
  }
  return count + ' 名分の素案作成完了。文脈：' + String(lessonContext).substring(0, 20) + '...';
}

function getClassSummary(targetDate) {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  if (!isValidDateKey_(targetDate)) throw new Error('日付の指定が正しくありません。');
  var ss = getSpreadsheet_();
  var data = readDateBlock_(targetDate).rows;   // 【高速化】その日の行だけを読む
  var classReflections = [];
  for (var i = 0; i < data.length; i++) {
    if (toDateKey_(data[i][COL.TIMESTAMP]) === targetDate) {
      classReflections.push({
        understood: String(data[i][COL.UNDERSTOOD] || ''),
        difficult:  String(data[i][COL.DIFFICULT]  || '')
      });
    }
  }
  if (classReflections.length === 0) return null;
  var currentCount = classReflections.length;
  var logSheet = ss.getSheetByName('分析ログ') || ss.insertSheet('分析ログ');
  if (logSheet.getLastRow() === 0) logSheet.appendRow(['対象日', '人数', '分析結果', '実行日時']);
  var logData = logSheet.getDataRange().getValues();
  var cachedAdvice = null;
  var logRowIndex = -1;
  for (var j = 1; j < logData.length; j++) {
    if (toDateKey_(logData[j][0]) === targetDate) {
      if (logData[j][1] === currentCount) cachedAdvice = logData[j][2];
      logRowIndex = j + 1;
      break;
    }
  }
  var advice = cachedAdvice || generateClassAdvice_(targetDate, classReflections);
  if (!cachedAdvice) {
    if (logRowIndex > 0) logSheet.getRange(logRowIndex, 2, 1, 3).setValues([[currentCount, safeCell_(advice), new Date()]]);
    else logSheet.appendRow([safeCell_(targetDate), currentCount, safeCell_(advice), new Date()]);
  }
  return { date: targetDate, count: currentCount, reflections: classReflections, advice: advice, isCached: !!cachedAdvice };
}

/**
 * 【教師専用】生徒向けAIコーチ回答（M列）を一括再生成
 */
function bulkReEvaluate(targetDate) {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  if (!isValidDateKey_(targetDate)) throw new Error('日付の指定が正しくありません。');

  var ss = getSpreadsheet_();
  var lessonContext = getLessonContext_(ss, targetDate, '技術科の授業');

  var sheet = getAnswerSheet_();
  var block = readDateBlock_(targetDate);   // 【高速化】その日の行だけを読む
  var count = 0, changed = [];
  try {
    for (var i = 0; i < block.rows.length; i++) {
      if (toDateKey_(block.rows[i][COL.TIMESTAMP]) !== targetDate) continue;
      try {
        var comment = sanitizeComment_(generateAiCommentWithContext_(buildStudentInput_(block.rows[i], ''), lessonContext));
        if (!comment) continue;
        sheet.getRange(block.start + i, colNo_(COL.AI_COACH)).setValue(safeCell_(comment));
        changed.push(block.rows[i]);
        count++;
      } catch (e) {}
    }
  } finally {
    invalidateRowsCache_(changed);
  }
  return count + ' 件の再評価が完了しました。';
}
