# China Mobile Check-in

Checks in every day on the China Mobile app's 签到赢好礼 page, queries the points balance and sends the result as a notification. Several phone numbers are supported; capture the login credentials once for each.

## Usage

1. Install and trust Loon's MitM certificate, then on an iPhone or iPad tap [Install](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2Frehuony%2Floon-kits%2Fmain%2Fplugins%2Fcmcc-checkin%2Fcmcc-checkin.lpx), or add the plugin URL in Loon by hand: `https://raw.githubusercontent.com/rehuony/loon-kits/main/plugins/cmcc-checkin/cmcc-checkin.lpx`.
2. Close the China Mobile app from the app switcher and open it again. An app that is already running does not log in again, so there is nothing to capture. The notification Login credentials saved means it worked.
3. Open 签到赢好礼 in the app and check in once by hand. The notification Check-in ID saved means it worked.
4. Turn off Capture credentials in the plugin settings. From then on the scheduled task checks in every day.
5. If check-in starts failing after a China Mobile app update, turn Capture credentials back on and repeat steps 2 and 3.

## Arguments

| Argument | Default | Description |
|---|---|---|
| Capture credentials `captureEnabled` | On | Enables the two capture scripts. Turn it off once capture is done; the MitM hosts stay in place |
| Check-in time `cronExpression` | `20 8 * * *` | Cron expression with 5 or 6 fields |
| Debug log `debug` | Off | Writes each endpoint's return code to the script log, never credentials |

## Source

Ported from `app/cmcc/cmcc.js` r10 in the GitHub repository `MaYIHEI/paperclip` (commit `f015e4c685`, 2026-10-28), MIT licence; the original copyright notice is kept in the script header. Later versions of that repository obfuscate the keys and signing code, so it is not known whether they changed the endpoints.

Changes from the original:

- Loon only, calling Loon's native APIs instead of `Env.js`.
- AES through `$crypto.aes`, which requires Loon 3.5.1(988) or later.
- `$httpClient` automatic cookies turned off, so sessions of different accounts never mix.
- A failed points query no longer affects the check-in result.
- Removed the original's unused capture rule for the points endpoint and the MitM for `clientaccess.10086.cn`.
- Removed paperclip's widget, check-in summary and BoxJs code.

The icon `icon.png` is the China Mobile app's App Store icon, fetched 2026-12-21, 120×120.

## Verification

- Local tests: `test/cmcc-checkin.test.mjs` covers credential capture, a successful check-in, an existing check-in for today, a failed session refresh and missing credentials. The fake server recomputes the signatures with Node's `crypto`; the RSA-encrypted phone number is checked for length only.
- Device: not checked yet.
