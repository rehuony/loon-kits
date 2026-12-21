/**
 * Daily check-in for the China Mobile app's "签到赢好礼" activity, for Loon.
 *
 * - Request phase: saves the login envelope from the app's autoLogin request body, and the
 *   check-in device id (constid) from the check-in page's doPrize request.
 * - Cron phase: refreshes the session with the saved envelope, exchanges it for a check-in
 *   token, checks in, then queries the points balance.
 *
 * Ported from MaYIHEI/paperclip app/cmcc/cmcc.js r10 (commit f015e4c685, 2026-10-28).
 * Changes from upstream: Loon only, calling Loon's native APIs instead of Env.js; AES through
 * $crypto.aes; $httpClient auto-cookie turned off; a failed points query no longer hides the
 * check-in result; paperclip's widget and summary features removed.
 *
 * Copyright (c) 2026 MaYIHEI
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

const TITLE = "China Mobile Check-in";
const STORE_ACCOUNTS = "cmcc_checkin_accounts"; // JSON array of login envelopes (JSON strings), one per account
const STORE_CONSTID = "cmcc_checkin_constid";

const HOST_LOGIN = "client.app.coc.10086.cn";
const HOST_BIZ = "clientaccess.10086.cn";
const HOST_H5 = "h5.bj.10086.cn";
const PATH_AUTOLOGIN = "/biz-orange/LN/uamrandcodelogin/autoLogin";
const PATH_SCORE = "/biz-orange/BN/scoreQueryService/getScoreQuery";
const PATH_BIGNET = "/leadeon-abilityopen-biz/BN/obtainToken/getBigNetToken";
const PATH_UNITOKEN = "/ActivityUnifyLogin/uniTokenValidateH5";
const PATH_DOPRIZE = "/ActSignIn2023/doPrize/JT/ActSignIn2023JT";

const SIGN_SOURCE_ID = "026033";
const SIGN_PAGE = "https://h5.bj.10086.cn/cmcc_app/checkin/index.html";
const H5_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const SIGN_SALT = "Leadeon/SecurityOrganization";
const ACCOUNT_INTERVAL_MS = 2000; // pause between accounts so rapid logins do not trip risk control
const REQUEST_TIMEOUT_MS = 15000;

// AES-128-CBC keys and IVs built into the app: one pair each for login requests, login responses,
// business requests, business responses and the x-token header
const KEYS = {
  loginRequest: { key: "tVkdaRWRY0ZkV1Vr", iv: "VjFSQ1ZtVkQxRTlQ" },
  loginResponse: { key: "RYV0hCV1lV25KYVJ", iv: "VjFSQ1ZtVkQxRTlQ" },
  bizRequest: { key: "bAIgvwAuA4tbDr9d", iv: "9791027341711819" },
  bizResponse: { key: "GS7VelkJl5IT1uwQ", iv: "9791027341711819" },
  token: { key: "bAIgvwAuA4tbDr9d", iv: "9791027341711819" },
};

// RSA-1024 public key (exponent 65537) used to encrypt cellNum
const RSA_MODULUS = BigInt(
  "0x968e9acf9e59b4e2e1bb24266ee39043788a45f788ecdc5c971f4964c3267cf20afd3b7f029b68a9a9b65d77d0306b8319df0c174f3dd82ef3894a6c38e23634f6095a81901ad7e6650911c0910f12c7de50a6fcee3ae3563cc5985c46a965db2af49e94f69b62f67ff3d5c0f79782572375e5f8b44aa43c0ca6d48e8a969beb"
);

const DEBUG = typeof $argument === "object" && $argument !== null && $argument.debug === true;

// ==================== Request: save credentials ====================

function capture() {
  try {
    if ($request.method === "OPTIONS") return;
    if (/uam(?:onekey|randcode)login\/autoLogin/.test($request.url)) {
      saveLoginEnvelope(aesDecrypt($request.body || "", KEYS.loginRequest));
    } else if (/ActSignIn2023\/doPrize/.test($request.url)) {
      const match = $request.url.match(/[?&]constid=([^&]+)/);
      const constid = match && decodeURIComponent(match[1]);
      if (constid && constid !== $persistentStore.read(STORE_CONSTID)) {
        $persistentStore.write(constid, STORE_CONSTID);
        $notification.post(TITLE, "Check-in ID saved", "The next scheduled run checks in automatically");
      }
    }
  } catch (error) {
    log("capture failed: " + errorText(error));
    $notification.post(TITLE, "Capture failed", errorText(error));
  } finally {
    $done({});
  }
}

function saveLoginEnvelope(envelope) {
  const login = JSON.parse(envelope);
  if (!login.xk) throw new Error("Login credentials have no xk field");
  const accounts = loadAccounts();
  const saved = accounts.find((item) => phoneOf(item) === login.tel);
  // The app logs in again on every cold start; stay quiet when nothing changed
  if (saved && JSON.parse(saved).xk === login.xk) {
    log("login envelope unchanged, skipped");
    return;
  }
  const next = accounts.filter((item) => phoneOf(item) !== login.tel);
  next.push(envelope);
  $persistentStore.write(JSON.stringify(next), STORE_ACCOUNTS);
  $notification.post(TITLE, "Login credentials saved", `${maskPhone(login.tel)} saved; ${next.length} ${next.length === 1 ? "account" : "accounts"} in total`);
}

// ==================== Cron: refresh, check in, query points ====================

async function checkin() {
  const accounts = loadAccounts();
  if (!accounts.length) {
    $notification.post(TITLE, "No login credentials", "Close the China Mobile app from the app switcher, reopen it, then check in once on the 签到赢好礼 page");
    return;
  }
  const results = [];
  for (let i = 0; i < accounts.length; i++) {
    if (i > 0) await wait(ACCOUNT_INTERVAL_MS);
    results.push(await checkinAccount(accounts[i]));
  }
  const allSigned = results.every((result) => result.sign && result.sign.ok);
  const subtitle = (allSigned ? "Check-in done" : "Some accounts not checked in") + (results.length > 1 ? ` (${results.length} accounts)` : "");
  $notification.post(TITLE, subtitle, results.map(describeResult).join("\n"));
}

async function checkinAccount(envelope) {
  const phone = phoneOf(envelope);
  try {
    const cookie = await refreshSession(envelope);
    const sign = await signIn(cookie, envelope);
    const points = await queryPoints(cookie, envelope).catch((error) => ({ error: errorText(error) }));
    return { phone, sign, points };
  } catch (error) {
    return { phone, error: errorText(error) };
  }
}

// Logs in silently with the saved envelope and returns the new session cookie
async function refreshSession(envelope) {
  const login = JSON.parse(envelope);
  login.reqBody = Object.assign({}, login.reqBody, {
    cellNum: encryptCellNum(login.tel),
    sysTime: String(Math.floor(Date.now() / 1000)),
  });
  const body = JSON.stringify(login);
  // Choose the session id and sign with it, so a stale session cannot break the signature
  const sessionId = randomUuid();
  const headers = signedHeaders(HOST_LOGIN, PATH_AUTOLOGIN, body, sessionId, "14");
  headers.Cookie = "JSESSIONID=" + sessionId;
  const response = await http("post", {
    url: "https://" + HOST_LOGIN + PATH_AUTOLOGIN,
    headers,
    body: aesEncrypt(body, KEYS.loginRequest),
  });
  const result = parseJson(tryDecrypt(response.data, [KEYS.loginResponse]));
  log(`autoLogin ${result.retCode || response.status} ${result.retDesc || ""}`);
  if (result.retCode !== "000000") throw new Error(`Session refresh failed${result.retDesc ? ": " + result.retDesc : ""} [${result.retCode || response.status}]`);
  const cookie = pickSessionCookie(response.headers);
  if (!cookie) throw new Error("Session refresh returned no session cookie");
  return cookie;
}

async function signIn(cookie, envelope) {
  const constid = $persistentStore.read(STORE_CONSTID);
  if (!constid) return { skipped: true };

  const login = JSON.parse(envelope);
  const tokenBody = JSON.stringify(
    Object.assign({}, login, {
      reqBody: { sourceid: SIGN_SOURCE_ID, appId: "", url: SIGN_PAGE + "#/index", cellNum: login.tel },
    })
  );
  const tokenHeaders = signedHeaders(HOST_LOGIN, PATH_BIGNET, tokenBody, sessionIdOf(cookie), "14");
  tokenHeaders.Cookie = cookie;
  const tokenResponse = await http("post", {
    url: "https://" + HOST_LOGIN + PATH_BIGNET,
    headers: tokenHeaders,
    body: aesEncrypt(tokenBody, KEYS.loginRequest),
  });
  const tokenResult = parseJson(tryDecrypt(tokenResponse.data, [KEYS.bizResponse, KEYS.loginResponse]));
  log(`getBigNetToken ${tokenResult.retCode || tokenResponse.status}`);
  const ssoToken = tokenResult.rspBody && tokenResult.rspBody.token;
  if (!ssoToken) throw new Error(`Could not get the check-in token [${tokenResult.retCode || tokenResponse.status}]`);

  const h5Headers = { "User-Agent": H5_UA, Referer: SIGN_PAGE };
  const h5Response = await http("get", {
    url: "https://" + HOST_H5 + PATH_UNITOKEN + "?token=" + encodeURIComponent(ssoToken),
    headers: h5Headers,
  });
  const h5Token = parseJson(unwrapBase64Json(h5Response.data)).token;
  if (!h5Token) throw new Error("Could not sign in to the check-in page");

  const query = `?token=${encodeURIComponent(h5Token)}&type=sign&constid=${encodeURIComponent(constid)}&transactionid=${Date.now()}`;
  const prizeResponse = await http("post", {
    url: "https://" + HOST_H5 + PATH_DOPRIZE + query,
    headers: Object.assign({ "Content-Type": "application/json" }, h5Headers),
    body: "",
  });
  const prize = parseJson(unwrapBase64Json(prizeResponse.data));
  log("doPrize " + JSON.stringify(prize).slice(0, 140));
  if (prize.result === 0) {
    const first = (prize.prizelist && prize.prizelist[0]) || {};
    return { ok: true, prize: first.prizeName || first.prizeDesc || "" };
  }
  // errmsg is the server's Chinese text, e.g. "您今天已经签到过了"
  if (prize.result === -114 || /已经?签到|重复签到/.test(prize.errmsg || "")) return { ok: true, already: true };
  return { ok: false, message: prize.errmsg || prize.resultDesc || "result=" + prize.result };
}

async function queryPoints(cookie, envelope) {
  const login = JSON.parse(envelope);
  const body = JSON.stringify(Object.assign({}, login, { reqBody: { cellNum: login.tel } }));
  const headers = signedHeaders(HOST_BIZ, PATH_SCORE, body, sessionIdOf(cookie), "2");
  headers.Cookie = cookie;
  const response = await http("post", {
    url: "https://" + HOST_BIZ + PATH_SCORE,
    headers,
    body: aesEncrypt(body, KEYS.bizRequest),
  });
  const result = parseJson(tryDecrypt(response.data, [KEYS.bizResponse]));
  log(`getScoreQuery ${result.retCode || response.status} ${result.retDesc || ""}`);
  if (result.retCode !== "000000") return { error: `${result.retDesc || ""} [${result.retCode || response.status}]` };
  return { value: result.rspBody && result.rspBody.pointValue };
}

function describeResult(result) {
  const who = maskPhone(result.phone) || "Account";
  if (result.error) return `${who}: ${result.error}`;
  let text;
  if (result.sign.skipped) text = "No check-in ID; check in once by hand on the 签到赢好礼 page";
  else if (result.sign.already) text = "Already checked in today";
  else if (result.sign.ok) text = result.sign.prize ? `Checked in, won ${result.sign.prize}` : "Checked in";
  else text = `Check-in failed: ${result.sign.message}`;
  if (result.points && result.points.value != null) text += `; ${result.points.value} points`;
  return `${who}: ${text}`;
}

// ==================== Request signing ====================

function signedHeaders(host, path, body, sessionId, qen) {
  const login = JSON.parse(body);
  const time = String(Date.now());
  const nonce = randomDigits(8);
  const token = aesEncrypt(`${login.xk || ""}_${path}_${time}_${nonce}`, KEYS.token);
  return {
    "Content-Type": "application/Json",
    // Follow the app and iOS versions captured with the envelope; the server rejects old app versions
    "User-Agent": `ChinaMobile/${login.cv || "12.5.6"} (iPhone; iOS ${login.sv || "26.1"}; Scale/3.00)`,
    "x-qen": qen,
    "x-time": time,
    "x-nonce": nonce,
    xs: md5Hex(`https://${host}${path}_${body}_${SIGN_SALT}`),
    "x-token": token,
    "x-sign": md5Hex(`${token}_${time}_${nonce}_${sessionId}`),
  };
}

// cellNum = RSA/PKCS#1 v1.5 encryption of "leadeon" + phone number + local time (yyyyMMddHHmmss)
function encryptCellNum(phone) {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
  const message = utf8Encode("leadeon" + phone + stamp);
  const block = [0, 2];
  while (block.length < 128 - message.length - 1) block.push(1 + Math.floor(Math.random() * 255));
  block.push(0, ...message);
  const encrypted = modPow(BigInt("0x" + toHex(block)), 65537n, RSA_MODULUS).toString(16).padStart(256, "0");
  const bytes = new Uint8Array(128);
  for (let i = 0; i < 128; i++) bytes[i] = parseInt(encrypted.substr(i * 2, 2), 16);
  return base64Encode(bytes);
}

// ==================== Loon runtime helpers ====================

function http(method, options) {
  // The script manages session cookies itself; auto-cookie would mix sessions between accounts
  const request = Object.assign({ timeout: REQUEST_TIMEOUT_MS, "auto-cookie": false }, options);
  return new Promise((resolve, reject) => {
    $httpClient[method](request, (error, response, data) => {
      // Loon's JavaScriptCore has no URL class, so take the path with a regex
      if (error) reject(new Error(`Request ${request.url.replace(/^https?:\/\/[^/]+/, "").split("?")[0]} failed: ${error}`));
      else resolve({ status: response.status, headers: response.headers || {}, data });
    });
  });
}

function loadAccounts() {
  const raw = $persistentStore.read(STORE_ACCOUNTS);
  if (!raw) return [];
  try {
    const accounts = JSON.parse(raw);
    return Array.isArray(accounts) ? accounts.filter(Boolean) : [];
  } catch (error) {
    return [];
  }
}

function pickSessionCookie(headers) {
  let raw = "";
  for (const name in headers) {
    if (name.toLowerCase() === "set-cookie") raw = [].concat(headers[name]).join("; ");
  }
  return ["JSESSIONID", "UID", "ticketID"]
    .map((name) => {
      const match = raw.match(new RegExp(name + "=([^;,\\s]+)"));
      return match ? `${name}=${match[1]}` : "";
    })
    .filter(Boolean)
    .join("; ");
}

function sessionIdOf(cookie) {
  const match = cookie.match(/JSESSIONID=([^;]+)/);
  return match ? match[1] : "";
}

function phoneOf(envelope) {
  try {
    return JSON.parse(envelope).tel || "";
  } catch (error) {
    return "";
  }
}

function maskPhone(phone) {
  return phone && phone.length === 11 ? phone.slice(0, 3) + "****" + phone.slice(7) : phone || "";
}

function parseJson(text) {
  try {
    return JSON.parse(text || "{}") || {};
  } catch (error) {
    return {};
  }
}

// The H5 endpoints sometimes wrap their JSON in Base64
function unwrapBase64Json(text) {
  const value = String(text || "");
  if (/^\s*[{[]/.test(value)) return value;
  try {
    const decoded = utf8Decode(base64Decode(value));
    if (/^\s*[{[]/.test(decoded)) return decoded;
  } catch (error) {
    // Not Base64; use the text as it is
  }
  return value;
}

function log(message) {
  if (DEBUG) console.log(message);
}

function errorText(error) {
  return String((error && error.message) || error);
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomDigits(length) {
  let digits = "";
  for (let i = 0; i < length; i++) digits += Math.floor(Math.random() * 10);
  return digits;
}

function randomUuid() {
  const hex = (length) => Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  return [hex(8), hex(4), hex(4), hex(4), hex(12)].join("-");
}

// ==================== Encoding and crypto ====================

function aesEncrypt(text, { key, iv }) {
  const { ciphertext } = $crypto.aes.encrypt(utf8Encode(text), { mode: "cbc", key: utf8Encode(key), iv: utf8Encode(iv), padding: "pkcs7" });
  return base64Encode(ciphertext);
}

function aesDecrypt(base64, { key, iv }) {
  return utf8Decode($crypto.aes.decrypt(base64Decode(base64), { mode: "cbc", key: utf8Encode(key), iv: utf8Encode(iv), padding: "pkcs7" }));
}

// Tries each key pair in turn and returns the first result that decrypts to JSON
function tryDecrypt(base64, keySets) {
  for (const keys of keySets) {
    try {
      const text = aesDecrypt(base64 || "", keys);
      if (/^\s*[{[]/.test(text)) return text;
    } catch (error) {
      // try the next key pair
    }
  }
  return "";
}

function utf8Encode(text) {
  const bytes = [];
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
  }
  return new Uint8Array(bytes);
}

function utf8Decode(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; ) {
    const byte = bytes[i++];
    let code;
    if (byte < 0x80) code = byte;
    else if (byte < 0xe0) code = ((byte & 31) << 6) | (bytes[i++] & 63);
    else if (byte < 0xf0) code = ((byte & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
    else code = ((byte & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
    text += String.fromCodePoint(code);
  }
  return text;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64Encode(bytes) {
  let text = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    text += BASE64_ALPHABET[(n >> 18) & 63] + BASE64_ALPHABET[(n >> 12) & 63] + BASE64_ALPHABET[(n >> 6) & 63] + BASE64_ALPHABET[n & 63];
  }
  if (i < bytes.length) {
    const hasSecond = i + 1 < bytes.length;
    const n = (bytes[i] << 16) | ((hasSecond ? bytes[i + 1] : 0) << 8);
    text += BASE64_ALPHABET[(n >> 18) & 63] + BASE64_ALPHABET[(n >> 12) & 63] + (hasSecond ? BASE64_ALPHABET[(n >> 6) & 63] : "=") + "=";
  }
  return text;
}

function base64Decode(text) {
  const clean = String(text).replace(/[^A-Za-z0-9+/]/g, "");
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    buffer = (buffer << 6) | BASE64_ALPHABET.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

function toHex(bytes) {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
  return hex;
}

function modPow(base, exponent, modulus) {
  let result = 1n;
  base %= modulus;
  while (exponent > 0n) {
    if (exponent & 1n) result = (result * base) % modulus;
    exponent >>= 1n;
    base = (base * base) % modulus;
  }
  return result;
}

// Loon has no MD5 API; a direct implementation of RFC 1321
function md5Hex(text) {
  const message = utf8Encode(text);
  const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const constants = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
  const paddedLength = Math.ceil((message.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLength = message.length * 8;
  view.setUint32(paddedLength - 8, bitLength >>> 0, true);
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 4294967296) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  for (let offset = 0; offset < paddedLength; offset += 64) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      f = (f + a + constants[i] + view.getUint32(offset + g * 4, true)) >>> 0;
      const shift = shifts[(i >> 4) * 4 + (i % 4)];
      a = d;
      d = c;
      c = b;
      b = (b + ((f << shift) | (f >>> (32 - shift)))) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const digest = new Uint8Array(16);
  const out = new DataView(digest.buffer);
  [a0, b0, c0, d0].forEach((word, index) => out.setUint32(index * 4, word, true));
  return toHex(digest);
}

// ==================== Entry ====================

if (typeof $request !== "undefined" && $request) {
  capture();
} else {
  checkin()
    .catch((error) => $notification.post(TITLE, "Check-in error", errorText(error)))
    .finally(() => $done());
}
