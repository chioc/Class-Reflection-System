/** =====================================================================
 *  Cache.gs ― 表示の高速化（キャッシュ）
 *  個人の記録・広場・提出日一覧のキャッシュと、データが変わったときの自動削除。
 *
 *  GASエディタから実行：setupFastLoading（推奨・一度だけ） / stopFastLoading / clearAllCaches
 *  トリガーから呼ばれる：onSheetEditForCache / onSheetChangeForCache
 *  ===================================================================== */

/* =====================================================================
 *  【高速化】キャッシュ（CacheService）
 *  - 個人の記録・広場（日付×クラス）・提出日の一覧を、サーバー側のキャッシュに置く
 *  - データが変わったら該当するキャッシュを消す（フォーム送信、AIコメントの書き込み、
 *    赤ペンの保存、先生がシートを直接編集したとき など）
 *  - 先生がシートを直接編集したことを知るには、setupFastLoading で編集トリガーを登録する。
 *    登録していない間は、念のためキャッシュの有効時間を2分に短くする。
 *  - キャッシュはスクリプトの内部にだけあり、生徒が直接読むことはできない。
 * ===================================================================== */

var CACHE_TTL_LONG = 6 * 60 * 60;   // 編集トリガーあり：6時間（CacheServiceの上限）
var CACHE_TTL_SHORT = 120;          // 編集トリガーなし：2分
var CACHE_CHUNK_CHARS = 25000;      // 1つの値は100KBまでなので、日本語（1文字最大3バイト）でも収まる長さに分ける
var CACHE_MAX_CHUNKS = 20;

function cacheTtl_() {
  return scriptProps_().FAST_CACHE_TRIGGERS === 'on' ? CACHE_TTL_LONG : CACHE_TTL_SHORT;
}

/** キャッシュの「世代」。並べ替え・行の削除・名簿の変更など、全体に影響する変更で1つ進めて全キャッシュを無効にする */
function cacheGen_() {
  return scriptProps_().CACHE_GEN || '0';
}

function cacheFullKey_(key) {
  return 'v' + cacheGen_() + ':' + key;
}

function userCacheKey_(email) { return 'rec:' + email; }
function plazaCacheKey_(dateKey, cls) { return 'plaza:' + dateKey + '|' + cls; }
var DATES_CACHE_KEY = 'dates:all';

/** キャッシュから読む（なければ null） */
function cacheGetJson_(key) {
  try {
    var cache = CacheService.getScriptCache();
    var full = cacheFullKey_(key);
    var meta = cache.get(full);
    if (!meta) return null;
    var m = JSON.parse(meta);
    var keys = [];
    for (var i = 0; i < m.n; i++) keys.push(full + '#' + m.t + '#' + i);
    var got = cache.getAll(keys);
    var parts = [];
    for (var j = 0; j < keys.length; j++) {
      if (got[keys[j]] === undefined || got[keys[j]] === null) return null;
      parts.push(got[keys[j]]);
    }
    return JSON.parse(parts.join(''));
  } catch (e) {
    console.warn('[cache] 読み込み失敗：' + e.message);
    return null;
  }
}

/**
 * キャッシュに書く
 * startedAt：シートを読み始めた時刻。読んでいる間にデータが更新された（キャッシュが消された）場合は、
 *            古いデータをキャッシュに残さないよう書き込まない。
 */
function cachePutJson_(key, obj, startedAt) {
  try {
    var cache = CacheService.getScriptCache();
    var full = cacheFullKey_(key);
    if (startedAt) {
      var inv = cache.get(full + '#inv');
      if (inv && Number(inv) >= startedAt - 2000) return;
    }
    var s = JSON.stringify(obj);
    var n = Math.max(1, Math.ceil(s.length / CACHE_CHUNK_CHARS));
    if (n > CACHE_MAX_CHUNKS) return;   // 大きすぎるものはキャッシュしない
    var token = Utilities.getUuid().substring(0, 8);
    var map = {};
    for (var i = 0; i < n; i++) map[full + '#' + token + '#' + i] = s.substring(i * CACHE_CHUNK_CHARS, (i + 1) * CACHE_CHUNK_CHARS);
    map[full] = JSON.stringify({ t: token, n: n });
    cache.putAll(map, cacheTtl_());
  } catch (e) {
    console.warn('[cache] 書き込み失敗：' + e.message);
  }
}

/** キャッシュを消す（消した時刻も記録し、読み込み中の古いデータが書き戻されるのを防ぐ） */
function invalidateCache_(keys) {
  if (!keys || !keys.length) return;
  try {
    var cache = CacheService.getScriptCache();
    var fulls = [], stamps = {}, now = String(Date.now());
    keys.forEach(function(k) {
      var f = cacheFullKey_(k);
      if (fulls.indexOf(f) !== -1) return;
      fulls.push(f);
      stamps[f + '#inv'] = now;
    });
    cache.removeAll(fulls);
    cache.putAll(stamps, CACHE_TTL_LONG);
  } catch (e) {
    console.warn('[cache] 削除失敗：' + e.message);
  }
}

/** 行データの配列から、影響を受けるキャッシュ（生徒・広場・日付一覧）を消す */
function invalidateRowsCache_(rows) {
  var keys = [DATES_CACHE_KEY];
  rows.forEach(function(row) {
    var email = String(row[COL.EMAIL] || '').trim().toLowerCase();
    if (email) keys.push(userCacheKey_(email));
    var dk = toDateKey_(row[COL.TIMESTAMP]);
    if (dk) {
      keys.push(plazaCacheKey_(dk, rowClass_(row)));
      var raw = normalizeClass_(row[COL.CLASS_NO]);
      if (raw) keys.push(plazaCacheKey_(dk, raw));
    }
  });
  invalidateCache_(keys);
}

/** 全キャッシュを無効にする（世代を進める） */
function bumpCacheGeneration_() {
  var next = String(Date.now());
  PropertiesService.getScriptProperties().setProperty('CACHE_GEN', next);
  scriptProps_().CACHE_GEN = next;
}

/** 【教師専用・GASエディタから実行】全キャッシュを消す（表示がおかしいときに） */
function clearAllCaches() {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  bumpCacheGeneration_();
  CacheService.getScriptCache().removeAll(['ROSTER_JSON', 'FORM_EMAIL_COLLECTION']);
  var msg = 'キャッシュをすべて消しました。';
  Logger.log(msg);
  return msg;
}

/**
 * 【教師専用・GASエディタから一度実行】高速表示用の編集トリガーを登録する
 * 先生がスプレッドシートを直接編集（先生コメントの入力など）したときに、該当するキャッシュを消せるようになる。
 * 登録後はキャッシュの有効時間が長くなり、表示がより速くなる。
 */
function setupFastLoading() {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  var ss = getSpreadsheet_();
  var handlers = ScriptApp.getProjectTriggers().map(function(t) { return t.getHandlerFunction(); });
  var msgs = [];
  if (handlers.indexOf('onSheetEditForCache') === -1) {
    ScriptApp.newTrigger('onSheetEditForCache').forSpreadsheet(ss).onEdit().create();
    msgs.push('編集トリガーを登録');
  }
  if (handlers.indexOf('onSheetChangeForCache') === -1) {
    ScriptApp.newTrigger('onSheetChangeForCache').forSpreadsheet(ss).onChange().create();
    msgs.push('変更トリガーを登録');
  }
  PropertiesService.getScriptProperties().setProperty('FAST_CACHE_TRIGGERS', 'on');
  scriptProps_().FAST_CACHE_TRIGGERS = 'on';
  bumpCacheGeneration_();
  var msg = '高速表示を有効にしました' + (msgs.length ? '（' + msgs.join('、') + '）' : '') + '。';
  Logger.log(msg);
  return msg;
}

/** 【教師専用・GASエディタから実行】高速表示用のトリガーを外す（キャッシュは2分の短い有効時間に戻る） */
function stopFastLoading() {
  if (!isTeacherUser_()) throw new Error('権限がありません。');
  ScriptApp.getProjectTriggers().forEach(function(t) {
    var h = t.getHandlerFunction();
    if (h === 'onSheetEditForCache' || h === 'onSheetChangeForCache') ScriptApp.deleteTrigger(t);
  });
  PropertiesService.getScriptProperties().setProperty('FAST_CACHE_TRIGGERS', 'off');
  scriptProps_().FAST_CACHE_TRIGGERS = 'off';
  bumpCacheGeneration_();
  var msg = '高速表示用のトリガーを外しました。';
  Logger.log(msg);
  return msg;
}

/**
 * 【セキュリティ】このプロジェクトのトリガーから呼ばれたかを確認する
 * （ブラウザから google.script.run で偽のイベントを渡されても動かないようにする）
 */
function isOwnTriggerEvent_(e) {
  if (!e || typeof e.triggerUid !== 'string' || !e.triggerUid) return false;
  try {
    return ScriptApp.getProjectTriggers().some(function(t) { return t.getUniqueId() === e.triggerUid; });
  } catch (err) {
    return false;
  }
}

/** 編集トリガー：先生がシートを直接編集したら、該当するキャッシュを消す */
function onSheetEditForCache(e) {
  if (!isOwnTriggerEvent_(e) || !e.range || typeof e.range.getSheet !== 'function') return;
  var sheet = e.range.getSheet();
  var name = sheet.getName();
  if (name === SHEET_ANSWERS) {
    var r0 = Math.max(2, e.range.getRow());
    var r1 = e.range.getRow() + e.range.getNumRows() - 1;
    if (r1 < r0) return;
    if (r1 - r0 + 1 > 200) { bumpCacheGeneration_(); return; }   // 大量の編集は全体を無効に
    invalidateRowsCache_(sheet.getRange(r0, 1, r1 - r0 + 1, colNo_(COL.CLASS_NO)).getValues());
  } else if (name === SHEET_ROSTER || name === SHEET_TEACHER_REVIEWS) {
    CacheService.getScriptCache().remove('ROSTER_JSON');
    bumpCacheGeneration_();
  }
}

/** 変更トリガー：行の削除・並べ替えなど、行の位置が変わる変更では全キャッシュを無効にする */
function onSheetChangeForCache(e) {
  if (!isOwnTriggerEvent_(e)) return;
  var t = String(e.changeType || '');
  if (['REMOVE_ROW', 'INSERT_COLUMN', 'REMOVE_COLUMN', 'REMOVE_GRID', 'OTHER'].indexOf(t) !== -1) {
    bumpCacheGeneration_();
  }
}
