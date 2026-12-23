import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { runLoonScript } from "./support/loon-runtime.mjs";

const SCRIPT = fileURLToPath(new URL("../plugins/cmcc-checkin/scripts/cmcc-checkin.js", import.meta.url));
const STORE_ACCOUNTS = "cmcc_checkin_accounts";

// The same app keys as the script. Node's own crypto is used here so the fake server checks
// the script's hand-written encoding, MD5 and signing independently.
const KEYS = {
  loginRequest: ["tVkdaRWRY0ZkV1Vr", "VjFSQ1ZtVkQxRTlQ"],
  loginResponse: ["RYV0hCV1lV25KYVJ", "VjFSQ1ZtVkQxRTlQ"],
  bizRequest: ["bAIgvwAuA4tbDr9d", "9791027341711819"],
  bizResponse: ["GS7VelkJl5IT1uwQ", "9791027341711819"],
  token: ["bAIgvwAuA4tbDr9d", "9791027341711819"],
};
const encrypt = (text, [key, iv]) => {
  const cipher = createCipheriv("aes-128-cbc", key, iv);
  return Buffer.concat([cipher.update(text, "utf8"), cipher.final()]).toString("base64");
};
const decrypt = (base64, [key, iv]) => {
  const decipher = createDecipheriv("aes-128-cbc", key, iv);
  return Buffer.concat([decipher.update(Buffer.from(base64, "base64")), decipher.final()]).toString("utf8");
};
const md5 = (text) => createHash("md5").update(text, "utf8").digest("hex");

const PHONE = "13800138000";
const LOGIN = { tel: PHONE, xk: "xk-1", cv: "12.5.9", sv: "26.1", t: "old", reqBody: { cellNum: "old", sysTime: "1", note: "中文字段" } };
const SAVED = { [STORE_ACCOUNTS]: JSON.stringify([{ endpoint: "fingerprintLogin", login: LOGIN }]) };
// The app treats this whole value as its session: it is the Cookie header and the page's token
const SESSION = "JSESSIONID=session-1; UID=uid-1; Comment=SessionServer; Path=/; HTTPOnly; ticketID=ticket-1; Secure";
const LOGIN_URL = "https://client.app.coc.10086.cn/biz-orange/LN/uamrandcodelogin/fingerprintLogin";
const PAGE_URL = "https://wx.10086.cn/qwhdhub/qwhdmark/1021122301";

const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date()).replaceAll("-", "");

// The server can recompute t, xs, x-token and x-sign from the request itself.
function assertSigned(req, body) {
  const url = new URL(req.url);
  const sessionId = /JSESSIONID=([^;]+)/.exec(req.headers.Cookie)[1];
  const login = JSON.parse(body);
  assert.equal(login.t, md5(req.headers.Cookie));
  const { "x-token": token, "x-time": time, "x-nonce": nonce } = req.headers;
  assert.equal(decrypt(token, KEYS.token), `${login.xk}_${url.pathname}_${time}_${nonce}`);
  assert.equal(req.headers.xs, md5(`${req.url}_${body}_Leadeon/SecurityOrganization`));
  assert.equal(req.headers["x-sign"], md5(`${token}_${time}_${nonce}_${sessionId}`));
  assert.equal(req.headers["User-Agent"], "ChinaMobile/12.5.9 (iPhone; iOS 26.1; Scale/3.00)");
}

const unlocked = { code: "SUCCESS", msg: "未配置对应奖品", status: "PRIZE_NO_CONFIG", data: { markPrize: null, taskAwardChance: [{ id: 1001, taskType: "accumulate" }] } };
const coupon = { code: "SUCCESS", msg: "成功", status: null, data: { prizeName: "3签500MB日包", pcardId: "card-1" } };

// Fake China Mobile servers, following the requests and answers captured from the app on 2026-12-23.
function chinaMobileServer({ loginCode = "000000", signedToday = false, waiting = [], mark = unlocked, award = coupon, pointsDown = false } = {}) {
  return (req) => {
    const url = new URL(req.url);
    assert.equal(req["auto-cookie"], false, "the script manages cookies itself");
    assert.equal(req.insecure, false, "credentials go only to servers with a trusted certificate");
    if (url.host === "wx.10086.cn") {
      assert.match(req.headers["User-Agent"], / leadeon\/12\.5\.9\/CMCCIT$/, "the page turns away anything but the app");
      assert.equal(req["auto-redirect"], false, "redirects set cookies the script needs");
    }
    if (url.pathname.startsWith("/qwhdhub/api/")) {
      assert.equal(req.headers.Cookie, "qwhd_center_router=r-1; QWHD_SESSION_TOKEN=page-1");
      assert.equal(req.headers["Login-Check"], "1");
    }
    switch (`${req.method} ${url.host}${url.pathname}`) {
      case "POST client.app.coc.10086.cn/biz-orange/LN/uamrandcodelogin/fingerprintLogin": {
        const body = decrypt(req.body, KEYS.loginRequest);
        const { reqBody } = JSON.parse(body);
        assert.equal(reqBody.note, "中文字段");
        assert.ok(Math.abs(Number(reqBody.sysTime) - Date.now() / 1000) < 60, "sysTime is the current time in seconds");
        assert.equal(Buffer.from(reqBody.cellNum, "base64").length, 128, "cellNum is an RSA-1024 ciphertext");
        assertSigned(req, body);
        const user = { provinceCode: "100", cityCode: "010", carrierOperator: "001" };
        const answer = loginCode === "000000" ? { retCode: loginCode, retDesc: "成功", rspBody: user } : { retCode: loginCode, retDesc: "凭证失效" };
        return { headers: { "Set-Cookie": SESSION }, body: encrypt(JSON.stringify(answer), KEYS.loginResponse) };
      }
      case "GET wx.10086.cn/qwhdhub/qwhdmark/1021122301":
        if (url.searchParams.get("token") === "page-token") return { headers: { "Set-Cookie": "QWHD_SESSION_TOKEN=page-1; Max-Age=1800; path=/; HttpOnly" } };
        return {
          status: 302,
          headers: { Location: `/qwhdsso/login?dlwmh=true&actUrl=${encodeURIComponent(PAGE_URL)}`, "Set-Cookie": "qwhd_center_router=r-1; path=/qwhdhub, qwhd_center_router=r-1; path=/qwhdsso" },
        };
      case "GET wx.10086.cn/qwhdsso/login":
        return { body: "<script>var loginPath = '/appTokenLogin?sid=sid-1'\nvar jwtLoginPath = '/jwtLogin?sid=sid-1';</script>" };
      case "POST wx.10086.cn/qwhdsso/appTokenLogin": {
        assert.equal(url.searchParams.get("sid"), "sid-1");
        assert.equal(req.headers.Cookie, "qwhd_center_router=r-1");
        const { took, ...body } = JSON.parse(req.body);
        assert.deepEqual(body, {
          jwtToken: null,
          token: SESSION,
          provinceCode: "100",
          cityCode: "010",
          userCheckId: Number(PHONE).toString(16),
          carrierOperator: "001",
          appVersionCode: "12.5.9",
        });
        return { body: JSON.stringify({ code: "SUCCESS", msg: "成功", data: { jwt: "jwt", url: `${PAGE_URL}?token=page-token` } }) };
      }
      case "POST wx.10086.cn/qwhdhub/api/mark/mark31/markstatus":
        return {
          body: JSON.stringify({
            code: "SUCCESS",
            data: { markstatus: [{ date: "20200101", status: "1" }, { date: TODAY, status: signedToday ? "1" : "0" }], taskAwardChance: waiting },
          }),
        };
      case "POST wx.10086.cn/qwhdhub/api/mark/mark31/domark":
        assert.deepEqual(JSON.parse(req.body), { date: TODAY });
        return { body: JSON.stringify(mark) };
      case "POST wx.10086.cn/qwhdhub/api/mark/mark31/taskAward/1001":
        return { body: JSON.stringify(award) };
      case "POST clientaccess.10086.cn/biz-orange/BN/scoreQueryService/getScoreQuery":
        assert.equal(req.headers.Cookie, SESSION);
        assertSigned(req, decrypt(req.body, KEYS.bizRequest));
        if (pointsDown) throw new Error("timed out");
        return { body: encrypt(JSON.stringify({ retCode: "000000", rspBody: { pointValue: "735" } }), KEYS.bizResponse) };
      default:
        throw new Error("unexpected request " + req.url);
    }
  };
}

test("capture saves the app's login, lets the request through and only speaks up when something changed", async () => {
  const request = (login) => ({ url: LOGIN_URL, method: "POST", headers: {}, body: encrypt(JSON.stringify(login), KEYS.loginRequest) });
  const first = await runLoonScript(SCRIPT, { request: request(LOGIN) });
  assert.deepEqual(first.done, {});
  assert.equal(first.doneCalls.length, 1);
  assert.deepEqual(first.store, SAVED);
  assert.equal(first.notifications[0].subtitle, "Login credentials saved");
  assert.match(first.notifications[0].content, /138\*\*\*\*8000/);

  // The app logs in on every cold start; the same credentials must not notify again.
  const again = await runLoonScript(SCRIPT, { request: request(LOGIN), store: first.store });
  assert.equal(again.notifications.length, 0);

  // After an app update the server wants the new version, so it replaces the saved login.
  const updated = await runLoonScript(SCRIPT, { request: request({ ...LOGIN, cv: "12.6.0" }), store: first.store });
  assert.equal(updated.notifications.length, 1);
  assert.deepEqual(JSON.parse(updated.store[STORE_ACCOUNTS]).map((account) => account.login.cv), ["12.6.0"]);

  // A second phone number is added next to the first.
  const second = await runLoonScript(SCRIPT, { request: request({ ...LOGIN, tel: "13900139000" }), store: first.store });
  assert.deepEqual(JSON.parse(second.store[STORE_ACCOUNTS]).map((account) => account.login.tel), [PHONE, "13900139000"]);
});

test("cron logs in, checks in, claims the prize and reports points", async () => {
  const result = await runLoonScript(SCRIPT, { store: SAVED, server: chinaMobileServer() });
  assert.equal(result.doneCalls.length, 1);
  assert.deepEqual(result.notifications, [
    { title: "China Mobile Check-in", subtitle: "Check-in done", content: "138****8000: Checked in; won 3签500MB日包 (use it in 我的卡券); 735 points" },
  ]);
});

test("cron does not check in twice on one day", async () => {
  const result = await runLoonScript(SCRIPT, { store: SAVED, server: chinaMobileServer({ signedToday: true }) });
  assert.ok(!result.requests.some((req) => req.url.includes("domark")));
  assert.equal(result.notifications[0].subtitle, "Check-in done");
  assert.equal(result.notifications[0].content, "138****8000: Already checked in today; 735 points");
});

test("cron claims a prize left over from an earlier run", async () => {
  const waiting = unlocked.data.taskAwardChance;
  const result = await runLoonScript(SCRIPT, { store: SAVED, server: chinaMobileServer({ signedToday: true, waiting }) });
  assert.equal(result.notifications[0].content, "138****8000: Already checked in today; won 3签500MB日包 (use it in 我的卡券); 735 points");
});

test("cron still reports the check-in when the prize claim and the points query fail", async () => {
  const award = { code: "FAILED", msg: "发放失败", status: "PRIZE_ISSUE_FAILED", data: null };
  const result = await runLoonScript(SCRIPT, { store: SAVED, server: chinaMobileServer({ award, pointsDown: true }) });
  assert.equal(result.notifications[0].subtitle, "Check-in done");
  assert.equal(result.notifications[0].content, "138****8000: Checked in; prize claim not confirmed, check 我的卡券: 发放失败 [taskAward/1001 FAILED]");
});

test("cron reports a refused check-in as a failure", async () => {
  const mark = { code: "FAILED", msg: "签到失败", status: "NET_ERROR", data: null };
  const result = await runLoonScript(SCRIPT, { store: SAVED, server: chinaMobileServer({ mark }) });
  assert.equal(result.notifications[0].subtitle, "Some accounts not checked in");
  assert.equal(result.notifications[0].content, "138****8000: 签到失败 [domark FAILED]");
});

test("cron reports a failed login and still finishes", async () => {
  const result = await runLoonScript(SCRIPT, { store: SAVED, server: chinaMobileServer({ loginCode: "300001" }) });
  assert.equal(result.doneCalls.length, 1);
  assert.equal(result.requests.length, 1);
  assert.equal(result.notifications[0].subtitle, "Some accounts not checked in");
  assert.equal(result.notifications[0].content, "138****8000: Login failed: 凭证失效 [300001]");
});

test("cron without saved credentials asks for capture and sends no request", async () => {
  const result = await runLoonScript(SCRIPT, {});
  assert.equal(result.requests.length, 0);
  assert.equal(result.notifications[0].subtitle, "No login credentials");
  assert.equal(result.doneCalls.length, 1);
});
