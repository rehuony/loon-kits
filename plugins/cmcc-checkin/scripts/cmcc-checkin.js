/**
 * Daily check-in for the China Mobile app's "签到有礼" activity, for Loon.
 *
 * - Request phase: saves the login request the app sends when it starts.
 * - Cron phase: logs in with the saved request, signs in to the check-in page with that session,
 *   checks in, claims the waiting prizes, then queries the points balance.
 *
 * Ported from MaYIHEI/paperclip app/cmcc/cmcc.js r10 (commit f015e4c685, 2026-10-28).
 * Changes from upstream: Loon only, calling Loon's native APIs instead of Env.js; AES through
 * $crypto.aes; $httpClient automatic cookies turned off and certificate checks turned on; Face ID
 * and Touch ID logins captured too; check-in on the national 签到有礼 page (wx.10086.cn) instead of
 * h5.bj.10086.cn, with its prizes claimed; a failed points query no longer hides the check-in
 * result; paperclip's widget and summary features removed.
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
const STORE_ACCOUNTS = "cmcc_checkin_accounts"; // JSON array of { endpoint, login }, one per phone number

const HOST_LOGIN = "client.app.coc.10086.cn";
const HOST_BIZ = "clientaccess.10086.cn";
const PATH_LOGIN = "/biz-orange/LN/uamrandcodelogin/"; // followed by the saved endpoint
const PATH_SCORE = "/biz-orange/BN/scoreQueryService/getScoreQuery";
const LOGIN_URL = /\/uam(?:onekey|randcode)login\/(autoLogin|fingerprintLogin)/;

const PAGE_ORIGIN = "https://wx.10086.cn";
const PATH_ACTIVITY = "/qwhdhub/qwhdmark/1021122301"; // 签到有礼
const PATH_SIGN_ON = "/qwhdsso";
const PATH_MARK = "/qwhdhub/api/mark/mark31/";
const PAGE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148/wkwebview";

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

// ==================== Request: save the login ====================

function capture() {
  try {
    const match = LOGIN_URL.exec($request.url);
    if (match && $request.method !== "OPTIONS") saveLogin(match[1], JSON.parse(aesDecrypt($request.body || "", KEYS.loginRequest)));
  } catch (error) {
    log("capture failed: " + errorText(error));
    $notification.post(TITLE, "Capture failed", errorText(error));
  } finally {
    $done({});
  }
}

function saveLogin(endpoint, login) {
  if (!login.tel || !login.xk) throw new Error("The login request has no tel or xk field");
  const accounts = loadAccounts();
  const saved = accounts.find((account) => account.login.tel === login.tel);
  const next = accounts.filter((account) => account !== saved);
  next.push({ endpoint, login });
  $persistentStore.write(JSON.stringify(next), STORE_ACCOUNTS);
  // The app logs in again on every cold start; stay quiet unless the credentials or the app version changed
  if (saved && saved.endpoint === endpoint && saved.login.xk === login.xk && saved.login.cv === login.cv) return;
  $notification.post(TITLE, "Login credentials saved", `${maskPhone(login.tel)} saved; ${next.length} ${next.length === 1 ? "account" : "accounts"} in total`);
}

// ==================== Cron: log in, check in, query points ====================

async function checkin() {
  const accounts = loadAccounts();
  if (!accounts.length) {
    $notification.post(TITLE, "No login credentials", "Turn on Capture credentials, then close the China Mobile app from the app switcher, reopen it and log in");
    return;
  }
  const results = [];
  for (let i = 0; i < accounts.length; i++) {
    if (i > 0) await wait(ACCOUNT_INTERVAL_MS);
    results.push(await checkinAccount(accounts[i]));
  }
  const subtitle = (results.some((result) => result.failed) ? "Some accounts not checked in" : "Check-in done") + (results.length > 1 ? ` (${results.length} accounts)` : "");
  $notification.post(TITLE, subtitle, results.map((result) => `${maskPhone(result.phone)}: ${result.text}`).join("\n"));
}

async function checkinAccount(account) {
  const { login } = account;
  try {
    const session = await logIn(account);
    const page = await openCheckinPage(session, login);
    const outcome = await signIn(page);
    const points = await queryPoints(session.cookie, login).catch((error) => log("points: " + errorText(error)));
    if (points) outcome.push(points + " points");
    return { phone: login.tel, text: outcome.join("; ") };
  } catch (error) {
    return { phone: login.tel, text: errorText(error), failed: true };
  }
}

// Repeats the app's login with fresh time fields and returns the new session
async function logIn({ endpoint, login }) {
  const reqBody = Object.assign({}, login.reqBody, {
    cellNum: encryptCellNum(login.tel),
    sysTime: String(Math.floor(Date.now() / 1000)),
  });
  // Choose the session id and sign with it, so a stale session cannot break the signature
  const cookie = "JSESSIONID=" + randomUuid();
  const { headers, result } = await callApp({
    host: HOST_LOGIN,
    path: PATH_LOGIN + endpoint,
    qen: "14",
    requestKey: KEYS.loginRequest,
    responseKey: KEYS.loginResponse,
    login,
    reqBody,
    cookie,
  });
  if (result.retCode !== "000000") throw new Error(`Login failed: ${result.retDesc || "no answer"} [${result.retCode}]`);
  // The app sends the whole Set-Cookie value back, attributes included, as its Cookie header and as the page's token
  const session = { cookie: headerOf(headers, "set-cookie"), user: result.rspBody || {} };
  if (!sessionIdOf(session.cookie)) throw new Error("Login returned no session cookie");
  return session;
}

// Signs in to the check-in page the way the app's web view does
async function openCheckinPage(session, login) {
  // Without the app's name in the user agent, the page redirects to the app's download page
  const page = { userAgent: `${PAGE_UA} leadeon/${login.cv}/CMCCIT`, cookies: {} };
  const entry = await callPage(page, "get", PATH_ACTIVITY);
  const location = headerOf(entry.headers, "location");
  const signOn = location ? await callPage(page, "get", location) : entry;
  const loginPath = /\bloginPath\s*=\s*["']([^"']+)/.exec(signOn.data || "");
  if (!loginPath) throw new Error(`The check-in page offered no sign-in [HTTP ${signOn.status}]`);
  const response = await callPage(page, "post", PATH_SIGN_ON + loginPath[1], {
    jwtToken: null,
    token: session.cookie,
    provinceCode: session.user.provinceCode,
    cityCode: session.user.cityCode,
    userCheckId: Number(login.tel).toString(16),
    carrierOperator: session.user.carrierOperator,
    appVersionCode: login.cv,
    took: 20,
  });
  const result = parseJson(response.data);
  log(`appTokenLogin ${result.code || response.status}`);
  const url = result.data && result.data.url;
  if (result.code !== "SUCCESS" || !url) throw new Error(`Could not sign in to the check-in page: ${result.msg || "no answer"} [${result.code || response.status}]`);
  await callPage(page, "get", url);
  if (!page.cookies.QWHD_SESSION_TOKEN) throw new Error("The check-in page returned no session cookie");
  return page;
}

// Checks in for today, then claims every waiting prize, including any an earlier run could not claim.
// Returns what happened, as texts for the notification
async function signIn(page) {
  // yyyyMMdd in China time, so a phone abroad checks in for the right day
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, "");
  const status = (await callMark(page, "markstatus", {})).data || {};
  const already = (status.markstatus || []).some((day) => day.date === today && day.status === "1");
  const chances = [].concat(status.taskAwardChance || []);
  const outcome = [already ? "Already checked in today" : "Checked in"];
  if (!already) {
    const mark = await callMark(page, "domark", { date: today });
    const { markPrize, taskAwardChance } = mark.data || {};
    outcome.push(describePrize(mark, markPrize));
    chances.push(...(taskAwardChance || []));
  }
  for (const id of new Set(chances.map((chance) => chance.id))) {
    try {
      const claim = await callMark(page, "taskAward/" + id, {});
      outcome.push(describePrize(claim, claim.data));
    } catch (error) {
      // The check-in counts anyway; the prize is either still waiting for the next run or already issued
      outcome.push("prize claim not confirmed, check 我的卡券: " + errorText(error));
    }
  }
  return outcome.filter(Boolean);
}

// An empty status means the prize was won; PRIZE_NO_CONFIG means the day has no prize of its own
function describePrize({ status, msg }, prize) {
  if (status) return status === "PRIZE_NO_CONFIG" ? "" : "no prize: " + (msg || status);
  return prize ? `won ${prize.prizeName}${prize.pcardId ? " (use it in 我的卡券)" : ""}` : "";
}

async function queryPoints(cookie, login) {
  const { result } = await callApp({
    host: HOST_BIZ,
    path: PATH_SCORE,
    qen: "2",
    requestKey: KEYS.bizRequest,
    responseKey: KEYS.bizResponse,
    login,
    reqBody: { cellNum: login.tel },
    cookie,
  });
  return result.rspBody && result.rspBody.pointValue;
}

// ==================== Requests to the app's servers ====================

// Sends an app request: the saved login's fields around reqBody, encrypted and signed for this cookie
async function callApp({ host, path, qen, requestKey, responseKey, login, reqBody, cookie }) {
  const body = JSON.stringify(Object.assign({}, login, { t: md5Hex(cookie), reqBody }));
  const time = String(Date.now());
  const nonce = randomDigits(8);
  const token = aesEncrypt(`${login.xk}_${path}_${time}_${nonce}`, KEYS.token);
  const response = await http("post", {
    url: "https://" + host + path,
    headers: {
      "Content-Type": "application/Json",
      // Follow the app and iOS versions captured with the login; the server rejects old app versions
      "User-Agent": `ChinaMobile/${login.cv} (iPhone; iOS ${login.sv}; Scale/3.00)`,
      Cookie: cookie,
      "x-qen": qen,
      "x-time": time,
      "x-nonce": nonce,
      xs: md5Hex(`https://${host}${path}_${body}_${SIGN_SALT}`),
      "x-token": token,
      "x-sign": md5Hex(`${token}_${time}_${nonce}_${sessionIdOf(cookie)}`),
    },
    body: aesEncrypt(body, requestKey),
  });
  const result = parseJson(tryDecrypt(response.data, responseKey));
  if (!result.retCode) result.retCode = "HTTP " + response.status;
  log(`${path.split("/").pop()} ${result.retCode} ${result.retDesc || ""}`);
  return { headers: response.headers, result };
}

// Sends a request to the check-in page's server and keeps its cookies in page.cookies
async function callPage(page, method, target, body) {
  const headers = { "User-Agent": page.userAgent, Referer: PAGE_ORIGIN + PATH_ACTIVITY };
  const cookie = Object.keys(page.cookies).map((name) => `${name}=${page.cookies[name]}`).join("; ");
  if (cookie) headers.Cookie = cookie;
  if (body) Object.assign(headers, { "Content-Type": "application/json;charset=UTF-8", Origin: PAGE_ORIGIN, "X-Requested-With": "XMLHttpRequest", "Login-Check": "1" });
  const response = await http(method, {
    url: target.startsWith("/") ? PAGE_ORIGIN + target : target,
    headers,
    body: body && JSON.stringify(body),
    "auto-redirect": false, // a followed redirect would lose the cookies it sets
  });
  for (const [, name, value] of headerOf(response.headers, "set-cookie").matchAll(/\b(qwhd_center_router|QWHD_SESSION_TOKEN)=([^;,\s]+)/g)) page.cookies[name] = value;
  return response;
}

async function callMark(page, name, body) {
  const response = await callPage(page, "post", PATH_MARK + name, body);
  const result = parseJson(response.data);
  log(`${name} ${result.code || response.status} ${result.status || ""}`);
  if (result.code !== "SUCCESS") throw new Error(`${result.msg || result.status || "No answer"} [${name} ${result.code || response.status}]`);
  return result;
}

// cellNum = RSA/PKCS#1 v1.5 encryption of "leadeon" + phone number + local time (yyyyMMddHHmmss)
function encryptCellNum(phone) {
  const message = utf8Encode("leadeon" + phone + localTimestamp());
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
  // The script manages cookies itself; auto-cookie would mix sessions between accounts. Loon accepts
  // untrusted certificates by default, which would let anyone on the network read the login
  const request = Object.assign({ timeout: REQUEST_TIMEOUT_MS, "auto-cookie": false, insecure: false }, options);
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
    return Array.isArray(accounts) ? accounts.filter((account) => account && account.login && account.login.tel) : [];
  } catch (error) {
    return [];
  }
}

function headerOf(headers, name) {
  const key = Object.keys(headers).find((item) => item.toLowerCase() === name);
  return key ? [].concat(headers[key]).join(", ") : "";
}

function sessionIdOf(cookie) {
  const match = cookie.match(/JSESSIONID=([^;,\s]+)/);
  return match ? match[1] : "";
}

function maskPhone(phone) {
  return phone.length === 11 ? phone.slice(0, 3) + "****" + phone.slice(7) : phone;
}

function parseJson(text) {
  try {
    return JSON.parse(text || "{}") || {};
  } catch (error) {
    return {};
  }
}

// Local time as yyyyMMddHHmmss
function localTimestamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return now.getFullYear() + [now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join("");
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

// Returns the decrypted JSON text, or nothing when the answer is not encrypted with these keys
function tryDecrypt(base64, keys) {
  try {
    const text = aesDecrypt(base64 || "", keys);
    return /^\s*[{[]/.test(text) ? text : "";
  } catch (error) {
    return "";
  }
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
