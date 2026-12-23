/** =====================================================================
 *  TeacherReview.gs ― 赤ペン確認（教師専用）
 *  画面の「赤ペン確認」タブから呼ばれる：getTeacherReviewQueue（一覧） / saveTeacherReview（保存）
 *  下線・確認スタンプは「教師チェック」シートに保存する（回答本文は変更しない）。
 *  ===================================================================== */

/* =====================================================================
 *  教師の赤ペン確認
 *  - 回答本文は変更せず、下線の位置と確認スタンプを「教師チェック」シートに保存する
 *  - 下線は本文のUTF-16オフセット（ブラウザーのRangeと同じ単位）で保存する
 *  - 回答本文が後から変わった場合は、古い下線・スタンプは表示しない（スナップショットで照合）
 *  - 「教師チェック」シートは先生だけが見る前提（確認者のメールアドレスを含む）
 * ===================================================================== */

var SHEET_TEACHER_REVIEWS = '教師チェック';
var REVIEW_FIELDS = ['learned', 'understood', 'difficult', 'selfEval'];
var MAX_REVIEW_HIGHLIGHTS = 100;
var MAX_TEACHER_COMMENT_CHARS = 5000;

/** 赤ペンの対象になる本文 */
function reviewText_(row) {
  return {
    learned:    String(row[COL.LEARNED]    || ''),
    understood: String(row[COL.UNDERSTOOD] || ''),
    difficult:  String(row[COL.DIFFICULT]  || ''),
    selfEval:   String(row[COL.SELF_EVAL]  || '')
  };
}

/** 提出ID（行番号に依存しないため、回答シートを並べ替えても同じ提出に紐づく） */
function reviewRecordId_(row) {
  var ts = row[COL.TIMESTAMP];
  return JSON.stringify([
    ts instanceof Date ? ts.toISOString() : String(ts),
    String(row[COL.EMAIL] || '').trim().toLowerCase(),
    normalizeClass_(row[COL.CLASS_NO]),
    getNameByClass_(row)
  ]);
}

/** 教師チェックを { 提出ID: { row, data } } の形で読み込む（シートがなければ空） */
function loadTeacherReviews_(ss) {
  var map = Object.create(null);
  var sheet = ss.getSheetByName(SHEET_TEACHER_REVIEWS);
  if (!sheet) return map;
  var values = sheet.getDataRange().getValues();
  for (var i = 1; i < values.length; i++) {
    if (!values[i][0]) continue;
    try {
      map[String(values[i][0])] = { row: i + 1, data: JSON.parse(values[i][1]) };
    } catch (e) {
      // 1行の破損で生徒の画面全体が使えなくならないよう、その行だけ飛ばしてログに残す
      console.error('[review] 教師チェックの保存データを読み取れません（行 ' + (i + 1) + '）：' + e.message);
    }
  }
  return map;
}

/** 行に対応する赤ペンの状態（本文が保存時から変わっていれば無効） */
function reviewForRow_(row, reviews) {
  var entry = reviews[reviewRecordId_(row)];
  var saved = entry ? entry.data : null;
  var same = !!(saved && saved.snapshot === JSON.stringify(reviewText_(row)));
  return {
    highlights: same && Array.isArray(saved.highlights) ? saved.highlights : [],
    stamped:    Boolean(same && saved.stamped),
    reviewedAt: same ? String(saved.reviewedAt || '') : '',
    revision:   saved ? Number(saved.revision) || 0 : 0
  };
}

/** 生徒に返す形（更新番号など先生用の情報は除く） */
function publicReview_(r) {
  return { highlights: r.highlights, stamped: r.stamped, reviewedAt: r.reviewedAt };
}

/** 【教師専用】赤ペン確認の一覧。未確認→確認済みの順、各グループ内は提出順 */
function getTeacherReviewQueue(targetDate, classNo) {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  if (targetDate && !isValidDateKey_(targetDate)) throw new Error('日付の指定が正しくありません。');
  var targetClass = normalizeClass_(classNo);
  if (targetClass && CLASS_LIST.indexOf(targetClass) === -1) throw new Error('クラスを選択してください。');

  var ss = getSpreadsheet_();
  // 【高速化】日付を指定したときは、その日の行だけを読む
  var data = targetDate ? readDateBlock_(targetDate).rows : getAnswerData_().slice(1);
  var reviews = loadTeacherReviews_(ss);
  var out = [];
  for (var i = 0; i < data.length; i++) {
    var row = data[i];
    if (!row[COL.TIMESTAMP] || !row[COL.EMAIL]) continue;
    var dateKey = toDateKey_(row[COL.TIMESTAMP]);
    var cls = rowClass_(row);
    if (targetDate && dateKey !== targetDate) continue;
    if (targetClass && cls !== targetClass) continue;
    var text = reviewText_(row);
    out.push({
      recordId: reviewRecordId_(row),
      snapshot: JSON.stringify(text),
      date: dateKey,
      classNo: cls,
      name: getNameByClass_(row),
      text: text,
      teacherComment: String(row[COL.TEACHER_COMMENT] || ''),
      review: reviewForRow_(row, reviews)
    });
  }
  // Array.prototype.sort は安定ソートなので、同じグループ内は提出順のまま
  out.sort(function(a, b) { return Number(a.review.stamped) - Number(b.review.stamped); });
  return out;
}

/**
 * 提出IDから回答シートの行を探す
 * 【高速化】提出IDに含まれる日時から、その日の行だけを読んで探す（見つからなければ全体を探す）
 */
function findReviewRow_(recordId) {
  var dateKey = '';
  try {
    var parsed = JSON.parse(recordId);
    var d = new Date(parsed[0]);
    if (!isNaN(d.getTime())) dateKey = toDateKey_(d);
  } catch (e) {}
  var candidates = [];
  if (dateKey) {
    var block = readDateBlock_(dateKey);
    block.rows.forEach(function(r, i) { candidates.push({ rowNo: block.start + i, row: r }); });
  }
  var matches = candidates.filter(function(c) { return reviewRecordId_(c.row) === recordId; });
  if (matches.length === 0) {
    var all = getAnswerData_();
    for (var i = 1; i < all.length; i++) {
      if (reviewRecordId_(all[i]) === recordId) matches.push({ rowNo: i + 1, row: all[i] });
    }
  }
  if (matches.length === 0) throw new Error('提出が見つかりません。一覧を読み直してください。');
  if (matches.length > 1) throw new Error('提出を一意に特定できません。一覧を読み直してください。');
  return matches[0];
}

/** ブラウザーから届いた下線の範囲を検証して、必要な項目だけに整える */
function validateReviewHighlights_(highlights, text) {
  if (!Array.isArray(highlights) || highlights.length > MAX_REVIEW_HIGHLIGHTS) {
    throw new Error('下線は' + MAX_REVIEW_HIGHLIGHTS + '箇所までです。');
  }
  var clean = highlights.map(function(h) {
    if (!h || REVIEW_FIELDS.indexOf(h.field) === -1 ||
        !Number.isInteger(h.start) || !Number.isInteger(h.end) ||
        h.start < 0 || h.end <= h.start || h.end > text[h.field].length) {
      throw new Error('下線の範囲が正しくありません。');
    }
    return { field: h.field, start: h.start, end: h.end };
  });
  clean.sort(function(a, b) {
    return REVIEW_FIELDS.indexOf(a.field) - REVIEW_FIELDS.indexOf(b.field) || a.start - b.start;
  });
  for (var i = 1; i < clean.length; i++) {
    if (clean[i].field === clean[i - 1].field && clean[i].start < clean[i - 1].end) {
      throw new Error('下線が重なっています。');
    }
  }
  return clean;
}

/**
 * 【教師専用】下線・確認スタンプ・先生コメントを保存する
 *  - expectedRevision / expectedComment で、別の画面での更新を上書きしないようにする
 *  - teacherComment が undefined のときは先生コメントを変更しない
 */
function saveTeacherReview(recordId, snapshot, highlights, stamp, expectedRevision, teacherComment, expectedComment) {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  if (typeof recordId !== 'string' || typeof snapshot !== 'string') throw new Error('提出の指定が正しくありません。');
  if (typeof stamp !== 'boolean') throw new Error('確認状態が正しくありません。');
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) throw new Error('更新番号が正しくありません。');

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ss = getSpreadsheet_();
    var answerSheet = getAnswerSheet_();
    var found = findReviewRow_(recordId);
    var rowNo = found.rowNo;          // 回答シートの行番号（1始まり）
    var row = found.row;

    var text = reviewText_(row);
    if (JSON.stringify(text) !== snapshot) throw new Error('回答が変更されています。一覧を読み直してください。');

    var currentComment = String(row[COL.TEACHER_COMMENT] || '');
    var updateComment = (teacherComment !== undefined && teacherComment !== null);
    if (updateComment) {
      if (typeof teacherComment !== 'string' || teacherComment.length > MAX_TEACHER_COMMENT_CHARS) {
        throw new Error('先生コメントは' + MAX_TEACHER_COMMENT_CHARS + '文字以内で入力してください。');
      }
      if (expectedComment !== currentComment) throw new Error('先生コメントが別の画面で更新されています。一覧を読み直してください。');
    }

    var clean = validateReviewHighlights_(highlights, text);
    var reviews = loadTeacherReviews_(ss);
    var entry = reviews[recordId];
    var revision = entry ? Number(entry.data.revision) || 0 : 0;
    if (revision !== expectedRevision) throw new Error('別の画面で更新されています。一覧を読み直してください。');

    var saved = {
      snapshot: snapshot,
      highlights: clean,
      stamped: stamp,
      reviewedAt: stamp ? new Date().toISOString() : '',
      reviewer: getActiveEmail_(),
      revision: revision + 1
    };

    var sheet = ss.getSheetByName(SHEET_TEACHER_REVIEWS);
    if (!sheet) {
      sheet = ss.insertSheet(SHEET_TEACHER_REVIEWS);
      sheet.getRange(1, 1, 1, 2).setValues([['提出ID', '教師チェックJSON']]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    }
    // 提出IDは「[」、JSONは「{」で始まるため数式にはならないが、念のため safeCell_ を通す
    sheet.getRange(entry ? entry.row : sheet.getLastRow() + 1, 1, 1, 2)
      .setValues(safeValues_([[recordId, JSON.stringify(saved)]]));

    if (updateComment) {
      // リッチテキストとして保存し、先頭が「=」でも数式として実行しない
      var cell = answerSheet.getRange(rowNo, colNo_(COL.TEACHER_COMMENT));
      if (teacherComment) cell.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(teacherComment).build());
      else cell.clearContent();
    }
    SpreadsheetApp.flush();
    // 【高速化】この生徒の記録・広場のキャッシュを消す
    invalidateRowsCache_([row]);

    var one = Object.create(null);
    one[recordId] = { data: saved };
    var result = reviewForRow_(row, one);
    result.teacherComment = updateComment ? teacherComment : currentComment;
    return result;
  } finally {
    lock.releaseLock();
  }
}
