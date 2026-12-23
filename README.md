# loon-kits

Plugins and scripts for [Loon](https://nsloon.app) on iPhone and iPad. Each plugin is written and tested for Loon only, and every option lives in Loon's plugin settings, so no script manager is needed.

## Plugins

| Plugin | Description | Install |
|---|---|---|
| <img src="plugins/cmcc-checkin/icon.png" alt="" width="20" height="20"> [China Mobile Check-in](plugins/cmcc-checkin)<br><sub>Loon 3.5.1(988), iOS 15</sub> | Daily check-in, prize claim and points balance | [Install](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2Frehuony%2Floon-kits%2Fmain%2Fplugins%2Fcmcc-checkin%2Fcmcc-checkin.lpx) |

Install links open Loon on an iPhone or iPad. Each plugin's README covers first-run setup, arguments and what has been verified.

## Features

- Loon only. Scripts call Loon's native APIs with no cross-app layer such as Env.js, and each script is a single file you can read as is.
- New syntax. Every Rewrite and Script rule uses the syntax introduced in Loon 3.5.1.
- Settings in Loon. Schedule, capture switch and debug log are plugin arguments, so you never edit a plugin file.
- Minimal MitM. `[MitM]` lists only the hosts a plugin's rewrites and capture scripts actually need.
- Credentials stay on the device. Captured logins are kept in Loon's local storage, separately for each plugin. Logs never contain credentials or full tokens, phone numbers are masked in notifications, and capture can be switched off once it is done.
- Tested scripts. Each shipped script runs in a modelled Loon runtime against a fake server, covering capture, the normal run and the main failures.
- No other repositories. Scripts and icons are kept in this repository, so nothing breaks when someone else's repository changes or disappears.
- Clear sources. Ported plugins keep the original author's credit and licence notice, and their README names the upstream repository and commit.

## How it works

Plugins that need a login work in two stages. On first use, Loon decrypts a request the app sends and a capture script saves the credentials on the device. From then on, a scheduled task reads them every day, checks in or queries for you, and sends the result as a notification.

```mermaid
flowchart LR
    subgraph once ["First use"]
        direction TB
        app["Log in or check in<br/>in the app"] --> mitm["Loon decrypts<br/>the request"] --> store[("Credentials saved<br/>in Loon")]
    end
    subgraph daily ["Every day after"]
        direction TB
        cron["Scheduled task<br/>reads credentials"] --> service["Calls the<br/>service"] --> notify["Sends a<br/>notification"]
    end
    once -- "Turn off capture" --> daily
```

When the credentials stop working, for example after an app update, turn capture back on and capture them again as the plugin's README describes.

## Scope

- Devices: Loon on iPhone and iPad. Apple TV and Loon for Mac are not supported.
- Loon: 3.5.1 or later; each plugin's minimum is in the table above.
- MitM certificate: plugins that rewrite HTTPS or capture credentials need Loon's MitM certificate installed and trusted.
- Other apps: Surge, Quantumult X, Stash and similar are not supported. The plugins use Loon's format and syntax, and the scripts are written and tested for Loon's runtime only.

## Getting started

1. Generate and install the MitM certificate in Loon, then trust it fully in iOS Settings › General › About › Certificate Trust Settings.
2. Tap a plugin's Install link in the table above.
3. Follow that plugin's README for first-run setup, such as capturing credentials.

## Notes

- Plugins depend on the service's endpoints and rules. An app update, an endpoint change or new risk controls can break a plugin; when one stops working, capture the credentials again first.
- Automatic check-in is not an official feature of any service. Check that it fits the service's terms before use; the risk, such as a restricted account, is yours.
- The Verification section of each plugin's README lists what the local tests cover and what has been checked on a device, and when.
- This project is not affiliated with Loon's developer or with any service provider.

## Development

Requires Node 22 or later; there are no dependencies.

```bash
npm test
```

Layout, the steps for adding a plugin, and the rules for icons, documentation and tests are in [CLAUDE.md](CLAUDE.md). Loon's plugin format, syntax and script API are in [docs/loon-plugin-reference.md](docs/loon-plugin-reference.md).
