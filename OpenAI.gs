/** =====================================================================
 *  OpenAI.gs ― OpenAI API の呼び出し
 *  リクエストの組み立てと応答の解析。モデル名などはスクリプトプロパティで設定する。
 *  ===================================================================== */

/* =====================================================================
 *  OpenAI API 共通
 *  スクリプトプロパティ：
 *    OPENAI_API_KEY          … APIキー（必須）
 *    OPENAI_MODEL            … 使用モデル（未設定なら gpt-4o-mini）
 *    OPENAI_REASONING_EFFORT … 推論モデルの推論の強さ（未設定なら low）
 * ===================================================================== */

var OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
var DEFAULT_MODEL = 'gpt-4o-mini';
var DEFAULT_REASONING_EFFORT = 'low';

/** 使用モデル名（スクリプトプロパティ OPENAI_MODEL） */
function getModel_() {
  return PropertiesService.getScriptProperties().getProperty('OPENAI_MODEL') || DEFAULT_MODEL;
}

/** 推論モデル（GPT-5系以降・oシリーズ）かどうか */
function isReasoningModel_(model) {
  return /^(gpt-([5-9]|\d{2,})|o\d)/.test(model);
}

/**
 * APIリクエストを組み立てる（UrlFetchApp.fetchAll にそのまま渡せる形）
 * opts: { model, temperature, reasoningEffort, jsonMode }
 *  - 推論モデル：reasoning_effort を指定し、temperature は送らない
 *  - 従来モデル：temperature を指定
 *  - jsonMode：true なら JSON 形式で返させる（メッセージ内に「JSON」の語が必要）
 */
function buildOpenAiRequest_(messages, opts) {
  opts = opts || {};
  var props = PropertiesService.getScriptProperties();
  var apiKey = props.getProperty('OPENAI_API_KEY');
  if (!apiKey) throw new Error('OPENAI_API_KEYが設定されていません。');

  var model = opts.model || getModel_();
  var body = { model: model, messages: messages };
  if (isReasoningModel_(model)) {
    body.reasoning_effort = opts.reasoningEffort
      || props.getProperty('OPENAI_REASONING_EFFORT')
      || DEFAULT_REASONING_EFFORT;
  } else if (opts.temperature !== undefined) {
    body.temperature = opts.temperature;
  }
  if (opts.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  return {
    url: OPENAI_ENDPOINT,
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + apiKey },
    payload: JSON.stringify(body),
    muteHttpExceptions: true   // エラー時も応答本文を読んで原因を表示するため
  };
}

/** APIの応答から本文を取り出す（エラーなら理由付きで例外を投げる） */
function parseOpenAiResponse_(res) {
  var code = res.getResponseCode();
  var text = res.getContentText();
  var json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error('APIの応答を解析できません（HTTP ' + code + '）');
  }
  if (code !== 200) {
    var msg = (json.error && json.error.message) ? json.error.message : text.substring(0, 200);
    throw new Error('APIエラー（HTTP ' + code + '）：' + msg);
  }
  var content = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
  if (!content) throw new Error('APIの応答が空でした。');
  return String(content).trim();
}

/** 1件呼び出す */
function callOpenAI_(messages, opts) {
  var res = UrlFetchApp.fetchAll([buildOpenAiRequest_(messages, opts)])[0];
  return parseOpenAiResponse_(res);
}
