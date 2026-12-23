/** =====================================================================
 *  WebApp.gs ― Webアプリ（画面とデータの受け渡し）
 *  doGet（画面の表示）と、画面から呼ばれる読み込み処理：
 *  個人の記録（getUserRecords）、クラスの広場（getClassReflectionsForStudents / getPlazaAvailableDates）、
 *  提出日の一覧（getTeacherAvailableDates）。
 *  ===================================================================== */

/* =====================================================================
 *  Webアプリ
 * ===================================================================== */

function doGet(e) {
  // 【セキュリティ】ログインしていない／公開設定が危険な場合は画面を出さない
  try {
    getActiveEmail_();
  } catch (err) {
    return HtmlService.createHtmlOutput(
      '<p style="font-family:sans-serif;padding:2rem;text-align:center;">' +
      escapeHtml_(err.message) + '<br>学校のGoogleアカウントでログインしてから開いてください。</p>'
    ).setTitle('Re:Point');
  }

  var template = HtmlService.createTemplateFromFile('index');
  template.isTeacher = isTeacherUser_();
  // 【高速化】最初の画面に個人の記録を埋め込み、表示までのサーバーとの往復を1回減らす
  // （取得に失敗したときは null にして、これまでどおり画面側から読み込む）
  var initial = null;
  try { initial = getUserRecords(); } catch (err) { initial = null; }
  template.initialRecordsJson = jsonForScript_(initial);
  template.classList = CLASS_LIST;
  return template.evaluate()
    .setTitle('Re:Point')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * ログイン中のユーザーのレコードを返す（個人用：名前あり）
 */
function getUserRecords() {
  var target = getActiveEmail_();
  if (!isTeacherUser_()) assertVerifiedEmailForm_();
  return userRecordsFor_(target);
}

/** 【高速化】指定した生徒の記録（キャッシュがあればキャッシュから） */
function userRecordsFor_(email) {
  var key = userCacheKey_(email);
  var cached = cacheGetJson_(key);
  if (cached) return cached;
  var startedAt = Date.now();
  var out = buildUserRecords_(email);
  cachePutJson_(key, out, startedAt);
  return out;
}

/**
 * 指定した生徒の記録をシートから作る
 * 【高速化】まずB列（メールアドレス）だけを読み、その生徒の行がある範囲だけをA〜R列で読む
 */
function buildUserRecords_(target) {
  var sheet = getAnswerSheet_();
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var emails = sheet.getRange(2, colNo_(COL.EMAIL), last - 1, 1).getValues();
  var first = -1, end = -1;
  for (var k = 0; k < emails.length; k++) {
    if (String(emails[k][0] || '').trim().toLowerCase() === target) {
      if (first < 0) first = k;
      end = k;
    }
  }
  if (first < 0) return [];
  var block = sheet.getRange(first + 2, 1, end - first + 1, answerWidth_()).getValues();
  var reviews = loadTeacherReviews_(getSpreadsheet_());
  var tz = memo_.tz || (memo_.tz = Session.getScriptTimeZone());
  var out = [];

  for (var i = 0; i < block.length; i++) {
    var row = block[i];
    var rowEmail = (row[COL.EMAIL] || '').toString().trim().toLowerCase();
    if (rowEmail !== target) continue;

    var ts = row[COL.TIMESTAMP];
    out.push({
      timestamp: ts instanceof Date
        ? Utilities.formatDate(ts, tz, 'yyyy/MM/dd HH:mm')
        : String(ts),
      dateKey:        toDateKey_(ts),
      classNo:        rowClass_(row),
      name:           getNameByClass_(row),
      learned:        String(row[COL.LEARNED]         || ''),
      understood:     String(row[COL.UNDERSTOOD]      || ''),
      difficult:      String(row[COL.DIFFICULT]       || ''),
      selfEval:       String(row[COL.SELF_EVAL]       || ''),
      aiCoach:        String(row[COL.AI_COACH]        || ''),
      status:         String(row[COL.GEN_STATUS]      || ''),
      teacherComment: String(row[COL.TEACHER_COMMENT] || ''),
      teacherReview:  publicReview_(reviewForRow_(row, reviews))
    });
  }
  return out;
}

/* =====================================================================
 *  クラスの広場
 * ===================================================================== */

/**
 * 生徒が指定日に提出した行から、その日のクラスを求める
 * （その日に提出していなければ ''。複数提出がある場合は最後の提出を採用）
 */
function findOwnClassOnDate_(email, targetDate) {
  var found = '';
  userRecordsFor_(email).forEach(function(r) {
    if (r.dateKey === targetDate) found = r.classNo;
  });
  return found;
}

/** 広場に表示する欄（自己評価は広場に出さないため、その下線も返さない） */
var PLAZA_REVIEW_FIELDS = ['learned', 'understood', 'difficult'];

/** 広場に表示するAIコーチ欄の文言 */
function plazaCoachText_(row) {
  var status = String(row[COL.GEN_STATUS] || '');
  if (status === GEN_STATUS.PENDING) return 'コメント準備中';
  if (status === GEN_STATUS.ERROR) return '（コメントはありません）';
  return String(row[COL.AI_COACH] || '作成中...');
}

/**
 * 【広場用】指定日・指定クラスの振り返りを「完全匿名」で取得する
 *  - 生徒：自分が提出した日だけ閲覧可。クラスは自分の提出から自動決定（引数 classNo は無視）
 *  - 教師：任意の日付・クラスを閲覧可（classNo 必須）
 */
function getClassReflectionsForStudents(targetDate, classNo) {
  if (!isValidDateKey_(targetDate)) throw new Error('日付の指定が正しくありません。');

  var email = getActiveEmail_();
  var isTeacher = isTeacherUser_();
  if (!isTeacher) assertVerifiedEmailForm_();
  var targetClass;

  if (isTeacher) {
    targetClass = normalizeClass_(classNo);
    if (CLASS_LIST.indexOf(targetClass) === -1) throw new Error('クラスを選択してください。');
  } else {
    targetClass = findOwnClassOnDate_(email, targetDate);
    if (!targetClass) throw new Error('この日の広場は表示できません（自分が提出した日だけ見ることができます）。');
  }

  // 【高速化】日付×クラスごとにキャッシュする（クラス全員が同時に開いてもシートは1回だけ読む）
  var key = plazaCacheKey_(targetDate, targetClass);
  var out = cacheGetJson_(key);
  if (!out) {
    var startedAt = Date.now();
    out = buildPlazaRecords_(targetDate, targetClass);
    cachePutJson_(key, out, startedAt);
  }

  // 【匿名性】並び順をランダムにしてから番号を付ける（提出順や毎回同じ番号から個人を特定されないように）
  shuffle_(out).forEach(function(r, idx) { r.name = '生徒 ' + (idx + 1); });

  return { date: targetDate, classNo: targetClass, records: out };
}

/** 広場の記録をシートから作る（氏名・メールアドレスは含めない） */
function buildPlazaRecords_(targetDate, targetClass) {
  var block = readDateBlock_(targetDate);
  var reviews = block.rows.length ? loadTeacherReviews_(getSpreadsheet_()) : {};
  var out = [];
  for (var i = 0; i < block.rows.length; i++) {
    var row = block.rows[i];
    if (toDateKey_(row[COL.TIMESTAMP]) !== targetDate) continue;
    if (rowClass_(row) !== targetClass) continue;

    // 氏名・メールアドレスは返さない
    out.push({
      learned:        String(row[COL.LEARNED]         || '未入力'),
      understood:     String(row[COL.UNDERSTOOD]      || '未入力'),
      difficult:      String(row[COL.DIFFICULT]       || '未入力'),
      aiCoach:        plazaCoachText_(row),
      // 広場では先生コメントは出さず、赤線の位置だけを共有する
      // （提出ID・確認者・本文スナップショット・確認日時は返さない）
      teacherReview: {
        highlights: reviewForRow_(row, reviews).highlights.filter(function(h) {
          return PLAZA_REVIEW_FIELDS.indexOf(h.field) !== -1;
        })
      }
    });
  }
  return out;
}

/**
 * 【広場用：日付取得】生徒は自分が提出した日だけ、教師は全提出日
 */
function getPlazaAvailableDates() {
  var target = getActiveEmail_();
  var isTeacher = isTeacherUser_();
  if (isTeacher) return allSubmissionDates_();
  assertVerifiedEmailForm_();
  // 【高速化】生徒の提出日は、自分の記録（キャッシュ）から求める
  var datesObj = {};
  userRecordsFor_(target).forEach(function(r) { if (r.dateKey) datesObj[r.dateKey] = true; });
  return Object.keys(datesObj).sort(function(a, b) { return a > b ? -1 : 1; });
}

/** すべての提出日（新しい順）。【高速化】A列だけを読み、結果をキャッシュする */
function allSubmissionDates_() {
  var cached = cacheGetJson_(DATES_CACHE_KEY);
  if (cached) return cached;
  var startedAt = Date.now();
  var sheet = getAnswerSheet_();
  var last = sheet.getLastRow();
  var datesObj = {};
  if (last >= 2) {
    sheet.getRange(2, 1, last - 1, 1).getValues().forEach(function(r) {
      var key = toDateKey_(r[0]);
      if (key) datesObj[key] = true;
    });
  }
  var out = Object.keys(datesObj).sort(function(a, b) { return a > b ? -1 : 1; });
  cachePutJson_(DATES_CACHE_KEY, out, startedAt);
  return out;
}


/**
 * 【教師専用】分析ログ用：すべての提出された日付を取得する
 */
function getTeacherAvailableDates() {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  return allSubmissionDates_();
}
