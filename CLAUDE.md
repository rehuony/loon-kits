# loon-kits

Plugins, scripts and other resources for Loon on iOS and iPadOS. Read `docs/loon-plugin-reference.md` before writing or changing a plugin: it covers the plugin format, Rewrite and Script syntax, the script runtime API and common pitfalls.

## Layout

```text
.
├── CLAUDE.md                     project rules (this file)
├── README.md                     overview: features, scope and the plugin list
├── docs/                         reference material
├── plugins/
│   └── <plugin-id>/
│       ├── <plugin-id>.lpx       entry plugin
│       ├── README.md             usage, arguments, upstream source, verification status
│       ├── icon.png              plugin icon, only when #!icon is set
│       ├── scripts/              scripts run by Loon
│       ├── jq/                   files for *.json.jq_file, only when used
│       └── mock/                 bodies for *.mock_file, only when used
├── test/
│   ├── support/                  shared test helpers
│   ├── plugins.test.mjs          layout and convention check for every plugin
│   └── <plugin-id>.test.mjs      behaviour tests for one plugin
└── package.json
```

- One plugin per directory. `<plugin-id>` is lowercase kebab-case and names the service and the job, e.g. `cmcc-checkin`. The entry file is `<plugin-id>.lpx`.
- A plugin directory holds only what ships with the plugin, plus its README. Tests live in `test/`.
- Scripts are plain JavaScript shipped as written: no build step, no `import` or `require`, one self-contained file per script. If helpers start to repeat across plugins, propose a build step before adding one.
- A new top-level directory (rule sets, full configs, …) is agreed with the user and added to this layout first.

## Repository

The repository is `rehuony/loon-kits` on GitHub, public so that Loon can download its files without signing in. `main` is the release branch: Loon loads every plugin, script and icon from it.

| Use | URL |
|---|---|
| Raw files: plugin downloads, `script()` paths, `#!icon` | `https://raw.githubusercontent.com/rehuony/loon-kits/main/<path>` |
| Browsable pages: `#!homepage` | `https://github.com/rehuony/loon-kits/tree/main/<path>` |
| One-tap install in a plugin README | `https://www.nsloon.com/openloon/import?plugin=<URL-encoded raw URL of the .lpx>` |

- `<path>` starts at the repository root, e.g. `plugins/<plugin-id>/scripts/<name>.js`.
- Scripts: `script("https://raw.githubusercontent.com/rehuony/loon-kits/main/plugins/<plugin-id>/scripts/<name>.js")`. Relative script paths are not used: Loon does not document how it resolves them for plugins installed from a URL.
- The install link is a universal link that opens Loon's import screen on iOS; GitHub strips `loon://` links from Markdown, so READMEs use this form.
- A change reaches users only once it is pushed to `main`; Loon caches remote scripts until the user updates the plugin's resources.

## External resources

Files in other repositories can move or disappear, so nothing here depends on them.

- Everything a plugin or a README loads lives in this repository: scripts, jq and mock files, icons and images. Plugins reference these files through the raw URL in Repository, Markdown through relative paths. Copy or port what is needed instead of linking to another repository or a CDN mirror of one.
- Credit upstream sources in plain text, with no link: host, `owner/repo`, path and commit.
- Official pages that are not repositories may be linked, such as the App Store page in `#!openUrl` or the Loon website.

## Language

- Everything in this repository is English: code, comments, identifiers, logs, test names, commit messages, README files, `docs/`, and the text users see in Loon (`#!name`, `#!desc`, `[Argument]` `tag`/`desc`, script tags, notifications and error messages that reach a notification).
- A target app's own labels stay as the app shows them where users have to find them, e.g. 签到赢好礼. Text from a server, such as prize names or error descriptions, is shown as received.
- `[Argument]` `tag=` and `desc=` values contain no ASCII commas, since commas separate the fields.

## Plugins

- New syntax only: Rewrite needs 3.5.1(978), Script 3.5.1(983). Set `#!loon_version` to the highest minimum build among the features used; the reference doc lists them.
- Metadata, in this order: `#!name`, `#!desc`, `#!author`, `#!homepage`, `#!icon` (optional), `#!openUrl` (optional), `#!tag`, `#!system`, `#!system_version`, `#!loon_version`, `#!date`.
  - `#!author` ends with the maintainer, `rehuony`, after any upstream author.
  - `#!homepage` is `https://github.com/rehuony/loon-kits/tree/main/plugins/<plugin-id>`.
  - `#!icon` and `#!openUrl` go together: a plugin that works with an app sets both, any other plugin sets neither. `#!icon` is `https://raw.githubusercontent.com/rehuony/loon-kits/main/plugins/<plugin-id>/icon.png` (see Icons), `#!openUrl` is the app's App Store page, `https://apps.apple.com/app/id<app-id>`.
  - `#!system` is `iOS,iPadOS`; this repository does not target tvOS or macOS.
  - `#!date` is the date of the last behaviour change, `YYYY-MM-DD`.
- Sections, in this order when present: `[Argument]`, `[General]`, `[Rule]`, `[Rewrite]`, `[Host]`, `[Script]`, `[MitM]`.
- `[MitM]` lists only hosts that a Rewrite or HTTP Script in the plugin needs.
- Scripts that capture credentials take an `enable=` switch argument, so users can turn capture off once it is done.
- Ported plugins credit the upstream author by name in `#!author` and in the script header, keep the upstream licence notice in the script, and record the upstream repository, path and commit in the plugin README.

## Icons

- A plugin that works with an app uses that app's App Store icon; a plugin without an app has no icon. Do not take icons from icon collections, favicons or screenshots, and do not draw them: only the App Store copy can be fetched again identically.
- Fetch it with the app's id, the number in `#!openUrl`:
  1. Read `artworkUrl512` from `https://itunes.apple.com/lookup?id=<app-id>&country=cn`. If `results` is empty, the app is not on the China storefront; retry with the storefront it is sold in, e.g. `country=us`.
  2. Replace the final `512x512bb.jpg` of that URL with `120x120bb.png` and save the download, unchanged, as `plugins/<plugin-id>/icon.png`.
- Record the source and date as a line in the plugin README's `## Source`: The icon `icon.png` is the <app name> app's App Store icon, fetched <YYYY-MM-DD>, 120×120.
- Fetch it again when the app changes its icon, and update that date.

## Scripts

- Call Loon's APIs directly (`$httpClient`, `$persistentStore`, `$notification`, `$crypto`, …). No cross-app wrappers such as `Env.js`.
- Loon runs scripts in JavaScriptCore: there is no `URL`, `TextEncoder`, `atob`/`btoa`, `fetch` or module system. The test sandbox has none of them either.
- Call `$done` exactly once on every path; end async work with `.finally(() => $done())`.
- Read plugin arguments from `$argument` as an object, passed with `script(path, {${a}, ${b}})`.
- `$persistentStore` keys start with the plugin id in snake_case, e.g. `cmcc_checkin_accounts`, so plugins never share keys.
- Set `"auto-cookie": false` on `$httpClient` requests when the script manages cookies itself.
- Never log credentials or full tokens, not even in debug mode. Mask phone numbers in notifications.

## Documentation

Plugin README, `plugins/<plugin-id>/README.md`, has these sections in this order:

1. `# <#!name>` and one paragraph on what the plugin does.
2. `## Usage`: install and first-run steps. Step 1 gives the one-tap install link and the raw plugin URL.
3. `## Arguments`: a table of Argument, Default and Description with one row per `[Argument]` entry, the key in backticks after its tag. Left out when the plugin has no `[Argument]`.
4. `## Source`: upstream host, `owner/repo`, path, commit and licence, with the changes from upstream, or that the plugin is original. Then the icon's source, when there is one.
5. `## Verification`: what the local tests cover, and what has been checked on a device and when.

Root `README.md` is for users:

- `## Plugins` is a table with the columns Plugin, Description and Install, one row per plugin: `| <img src="plugins/<plugin-id>/icon.png" alt="" width="20" height="20"> [<#!name>](plugins/<plugin-id>)<br><sub>Loon <#!loon_version>, iOS <#!system_version></sub> | <what it does, a short phrase> | [Install](<one-tap install link>) |`. Without an icon the first cell starts at the link. Three columns keep the table, and its Install link, within a phone's width.
- The other sections state what holds for every plugin: features, how credential capture works, scope, first steps and notices. When a rule in this file changes, update what they say in the same change.
- Contributor detail stays in this file; the README only points here.

`docs/loon-plugin-reference.md` records Loon's plugin format and runtime as read from the official docs, with the date it was checked. When a plugin needs something it does not cover, check the official docs and add it there first.

## Tests

- Run `npm test` (Node 22+, no dependencies) before finishing any change.
- Every plugin with a script has `test/<plugin-id>.test.mjs`. It runs the shipped script in `test/support/loon-runtime.mjs` against a fake upstream server and covers the capture path, the main success path and the main failure paths.
- `test/plugins.test.mjs` checks every plugin's layout, metadata, repository URLs, icon, argument references, resource paths and README structure, the root README's plugin table, and that README files, `docs/` and plugins link to no code hosting site. When a rule here can be checked mechanically, add it there.
- `test/support/loon-runtime.mjs` models only the Loon APIs that scripts here use. When a script starts using another one, add it there following the reference doc.
- Local tests prove the script logic, not that the upstream service still accepts the requests. Record device checks separately in the plugin README.

## Adding a plugin

1. Create `plugins/<plugin-id>/` with `<plugin-id>.lpx` and its `scripts/` (Plugins, Scripts).
2. For a plugin that works with an app, set `#!openUrl` and fetch `icon.png` (Icons).
3. Write the plugin README and add the plugin's line to the root README (Documentation).
4. Add `test/<plugin-id>.test.mjs` and run `npm test` (Tests).

## Git

- Conventional Commits in English, scoped by plugin id where it applies, e.g. `feat(cmcc-checkin): capture sign-in constid`.
