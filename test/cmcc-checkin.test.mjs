import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { runLoonScript } from "./support/loon-runtime.mjs";

const SCRIPT = fileURLToPath(new URL("../plugins/cmcc-checkin/scripts/cmcc-checkin.js", import.meta.url));
const STORE_ACCOUNTS = "cmcc_checkin_accounts";
const STORE_CONSTID = "cmcc_checkin_constid";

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
const ENVELOPE = JSON.stringify({ tel: PHONE, xk: "xk-1", cv: "12.6.0", sv: "26.1", reqBody: { cellNum: "old", note: "中文字段" } });

// The server can recompute xs, x-token and x-sign with the upstream algorithm.
function assertSigned(req, host, path, body) {
  const sessionId = /JSESSIONID=([^;]+)/.exec(req.headers.Cookie)[1];
  const [xk, tokenPath, time, nonce] = decrypt(req.headers["x-token"], KEYS.token).split("_");
  assert.equal(xk, JSON.parse(body).xk);
  assert.equal(tokenPath, path);
  assert.equal(time, req.headers["x-time"]);
  assert.equal(nonce, req.headers["x-nonce"]);
  assert.equal(req.headers.xs, md5(`https://${host}${path}_${body}_Leadeon/SecurityOrganization`));
  assert.equal(req.headers["x-sign"], md5(`${req.headers["x-token"]}_${time}_${nonce}_${sessionId}`));
  assert.equal(req.headers["User-Agent"], "ChinaMobile/12.6.0 (iPhone; iOS 26.1; Scale/3.00)");
}

// Fake China Mobile endpoints, following the request and response formats of the upstream script.
function chinaMobileServer({ loginCode = "000000", prizeResult = { result: 0, prizelist: [{ prizeName: "10 积分" }] } } = {}) {
  return (req) => {
    const url = new URL(req.url);
    assert.equal(req["auto-cookie"], false, "the script manages cookies itself");
    switch (url.host + url.pathname) {
      case "client.app.coc.10086.cn/biz-orange/LN/uamrandcodelogin/autoLogin": {
        const body = decrypt(req.body, KEYS.loginRequest);
        const login = JSON.parse(body);
        assert.equal(login.reqBody.note, "中文字段");
        assert.equal(Buffer.from(login.reqBody.cellNum, "base64").length, 128, "cellNum is an RSA-1024 ciphertext");
        assertSigned(req, url.host, url.pathname, body);
        return {
          headers: { "Set-Cookie": "JSESSIONID=session-1; Path=/; HttpOnly, UID=uid-1; Path=/" },
          body: encrypt(JSON.stringify({ retCode: loginCode, retDesc: loginCode === "000000" ? "成功" : "凭证失效" }), KEYS.loginResponse),
        };
      }
      case "client.app.coc.10086.cn/leadeon-abilityopen-biz/BN/obtainToken/getBigNetToken": {
        const body = decrypt(req.body, KEYS.loginRequest);
        assert.equal(JSON.parse(body).reqBody.sourceid, "026033");
        assert.equal(req.headers.Cookie, "JSESSIONID=session-1; UID=uid-1");
        assertSigned(req, url.host, url.pathname, body);
        return { body: encrypt(JSON.stringify({ retCode: "000000", rspBody: { token: "sso-token" } }), KEYS.loginResponse) };
      }
      case "h5.bj.10086.cn/ActivityUnifyLogin/uniTokenValidateH5":
        assert.equal(url.searchParams.get("token"), "sso-token");
        return { body: Buffer.from(JSON.stringify({ token: "h5-token" })).toString("base64") };
      case "h5.bj.10086.cn/ActSignIn2023/doPrize/JT/ActSignIn2023JT":
        assert.equal(url.searchParams.get("token"), "h5-token");
        assert.equal(url.searchParams.get("constid"), "device+id");
        return { body: JSON.stringify(prizeResult) };
      case "clientaccess.10086.cn/biz-orange/BN/scoreQueryService/getScoreQuery": {
        const body = decrypt(req.body, KEYS.bizRequest);
        assertSigned(req, url.host, url.pathname, body);
        return { body: encrypt(JSON.stringify({ retCode: "000000", rspBody: { pointValue: "735" } }), KEYS.bizResponse) };
      }
      default:
        throw new Error("unexpected request " + req.url);
    }
  };
}

const capturedStore = { [STORE_ACCOUNTS]: JSON.stringify([ENVELOPE]), [STORE_CONSTID]: "device+id" };

test("capture saves the login envelope from the autoLogin body and lets the request through", async () => {
  const request = {
    url: "https://client.app.coc.10086.cn/biz-orange/DN/uamonekeylogin/autoLogin",
    method: "POST",
    headers: {},
    body: encrypt(ENVELOPE, KEYS.loginRequest),
  };
  const first = await runLoonScript(SCRIPT, { request });
  assert.deepEqual(first.done, {});
  assert.equal(first.doneCalls.length, 1);
  assert.deepEqual(JSON.parse(first.store[STORE_ACCOUNTS]), [ENVELOPE]);
  assert.equal(first.notifications[0].subtitle, "Login credentials saved");
  assert.match(first.notifications[0].content, /138\*\*\*\*8000/);

  // The app logs in on every cold start; an unchanged envelope must not notify again.
  const again = await runLoonScript(SCRIPT, { request, store: first.store });
  assert.equal(again.notifications.length, 0);
  assert.deepEqual(again.store, first.store);
});

test("capture saves the constid from the doPrize query string", async () => {
  const result = await runLoonScript(SCRIPT, {
    request: { url: "https://h5.bj.10086.cn/ActSignIn2023/doPrize/JT/ActSignIn2023JT?token=t&constid=device%2Bid", method: "POST", headers: {} },
  });
  assert.equal(result.store[STORE_CONSTID], "device+id");
  assert.equal(result.notifications[0].subtitle, "Check-in ID saved");
  assert.deepEqual(result.done, {});
});

test("cron refreshes the session, checks in and reports points", async () => {
  const result = await runLoonScript(SCRIPT, { store: capturedStore, server: chinaMobileServer() });
  assert.equal(result.doneCalls.length, 1);
  assert.equal(result.requests.length, 5);
  assert.deepEqual(result.notifications, [
    { title: "China Mobile Check-in", subtitle: "Check-in done", content: "138****8000: Checked in, won 10 积分; 735 points" },
  ]);
});

test("cron treats an existing check-in for today as done", async () => {
  const server = chinaMobileServer({ prizeResult: { result: -114, errmsg: "您今天已经签到过了" } });
  const result = await runLoonScript(SCRIPT, { store: capturedStore, server });
  assert.equal(result.notifications[0].subtitle, "Check-in done");
  assert.equal(result.notifications[0].content, "138****8000: Already checked in today; 735 points");
});

test("cron reports a failed session refresh and still finishes", async () => {
  const result = await runLoonScript(SCRIPT, { store: capturedStore, server: chinaMobileServer({ loginCode: "300001" }) });
  assert.equal(result.doneCalls.length, 1);
  assert.equal(result.requests.length, 1);
  assert.equal(result.notifications[0].subtitle, "Some accounts not checked in");
  assert.equal(result.notifications[0].content, "138****8000: Session refresh failed: 凭证失效 [300001]");
});

test("cron without saved credentials asks for capture and sends no request", async () => {
  const result = await runLoonScript(SCRIPT, {});
  assert.equal(result.requests.length, 0);
  assert.equal(result.notifications[0].subtitle, "No login credentials");
  assert.equal(result.doneCalls.length, 1);
});
