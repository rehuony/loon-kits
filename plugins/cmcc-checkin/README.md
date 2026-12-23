# China Mobile Check-in

Checks in every day on the China Mobile app's 签到有礼 page, claims the prize, queries the points balance and sends the result as a notification. Several phone numbers are supported; capture the login credentials once for each.

## Usage

1. Install and trust Loon's MitM certificate, then on an iPhone or iPad tap [Install](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2Frehuony%2Floon-kits%2Fmain%2Fplugins%2Fcmcc-checkin%2Fcmcc-checkin.lpx), or add the plugin URL in Loon by hand: `https://raw.githubusercontent.com/rehuony/loon-kits/main/plugins/cmcc-checkin/cmcc-checkin.lpx`.
2. Close the China Mobile app from the app switcher, open it again and log in as usual, with Face ID or Touch ID if you use it. An app that is already running does not log in again, so there is nothing to capture. The notification Login credentials saved means it worked.
3. Turn off Capture credentials in the plugin settings. From then on the scheduled task checks in every day.
4. Use the prizes yourself in the app under 我的 › 我的卡券 before they expire. China Mobile asks for an SMS code to use one, so the plugin leaves them alone.
5. If check-in starts failing, for example after a China Mobile app update, turn Capture credentials back on and repeat steps 2 and 3. No notification appears when the app sends the same login as the saved one.

## Arguments

| Argument | Default | Description |
|---|---|---|
| Capture credentials `captureEnabled` | On | Enables the capture script. Turn it off once capture is done; the MitM host stays in place |
| Check-in time `cronExpression` | `20 8 * * *` | Cron expression with 5 or 6 fields. Several runs a day are safe: the task checks in only once and claims prizes an earlier run missed |
| Debug log `debug` | Off | Writes each endpoint's return code to the script log, never credentials |

## Source

Ported from `app/cmcc/cmcc.js` r10 in the GitHub repository `MaYIHEI/paperclip` (commit `f015e4c685`, 2026-10-28), MIT licence; the original copyright notice is kept in the script header. Later versions of that repository obfuscate the keys and signing code, so it is not known whether they changed the endpoints.

Changes from the original:

- Loon only, calling Loon's native APIs instead of `Env.js`.
- AES through `$crypto.aes`, which requires Loon 3.5.1(988) or later.
- Check-in on the national 签到有礼 page on `wx.10086.cn` instead of `h5.bj.10086.cn`, including the prizes it unlocks; no check-in ID has to be captured.
- Logins with Face ID or Touch ID (`fingerprintLogin`) are captured as well as `autoLogin`.
- `$httpClient` automatic cookies turned off, so sessions of different accounts never mix, and certificate checks turned on, since the script sends login credentials.
- A failed points query no longer affects the check-in result.
- Removed the original's unused capture rule for the points endpoint and the MitM for `clientaccess.10086.cn`.
- Removed paperclip's widget, check-in summary and BoxJs code.

The icon `icon.png` is the China Mobile app's App Store icon, fetched 2026-12-21, 120×120.

## Verification

- Local tests: `test/cmcc-checkin.test.mjs` covers credential capture for one and two phone numbers, a successful check-in with its prize, an existing check-in for today, a prize left over from an earlier run, a failed prize claim, a failed points query, a refused check-in, a failed login and missing credentials. The fake server recomputes the signatures with Node's `crypto`; the RSA-encrypted phone number is checked for length only.
- Device: the login, sign-in, check-in and prize requests follow the China Mobile app 12.5.9's own traffic, captured on an iPhone on 2026-12-23. The plugin itself has not run on a device yet.
