# Loon plugin development reference

Sources: the official documentation source `Loon0x00/Loon0x00.github.io` (commit of 2026-12-14, the docs at nsloon.app), the official examples `Loon0x00/LoonExampleConfig`, and the public plugins listed below. New plugins always use the new syntax.

## Version baseline

| Feature | Minimum build |
|---|---|
| `[Argument]` plugin arguments | 733 |
| `#!type = parser` resource parser plugins | 969 (3.5.0) |
| New Rewrite syntax | 978 (3.5.1) |
| New Script syntax (`... then script(...) with ...`) | 983 (3.5.1) |
| `$utils.gzip`, `$crypto.aes.*`, `$dns.query` | 988 |
| `[IP Rewrite]`, `include-tun`, plugin `ipv6-vif` | 1007 |
| `DOMAIN-WILDCARD` rules | 1008 |
| Loon for Mac `loon-cli` / local MCP | Mac 0.6.0 (1029) |

Set `#!loon_version` to the build of the newest feature used, e.g. `#!loon_version = 3.5.1(988)`.

## File types

- `.plugin` / `.lpx`: plain-text plugins with the same format; new plugins usually use `.lpx`.
- `.lpxe`: an encrypted bundle made by the plugin encryption tool, packing the entry plugin with its local scripts, jq and Mock files. The entry plugin sits at the folder root and refers to resources by relative path. As of 2026-12-14 the tool exists only in the documentation source; the site's build configuration excludes it, so it is not published on nsloon.app.
- Section names are case-insensitive: `[MitM]`, `[MITM]` and `[Mitm]` all work.
- Lines starting with `#` are comments.

## Metadata

| Field | Purpose |
|---|---|
| `#!name` / `#!desc` / `#!author` / `#!homepage` / `#!icon` | Display information |
| `#!date` | Version date, shown as written |
| `#!tag` | Category tags, comma-separated |
| `#!system` | `iOS,iPadOS,tvOS,macOS`; empty means all |
| `#!system_version` / `#!loon_version` | Minimum OS version / minimum Loon version |
| `#!type` | `normal` (default) or `parser` |
| `#!source` | SHA-256 of the download URLs the author intends, comma-separated. It only helps users notice a different URL; it is not a signature |
| `#!openUrl` | Link used widely by community plugins and by the official examples, though missing from the field table |

How `#!source` is computed (the URL exactly as written, with no newline, query string included):

```bash
printf '%s' 'https://example.com/plugin.lpx' | shasum -a 256
```

## Sections and syntax

### `[Argument]`

```text
name = input|select|switch, default or choices..., type=string|number|boolean, tag=title, desc=description
```

- For `select` the first choice is the default; a `switch` defaults to `true` or `false`.
- `input,123` is still a string; numbers need `type=number`. Aliases such as `integer`, `float` and `bool` are not accepted.
- Reference an argument as `${name}`. The old `{name}` form works only in old-syntax lines.
- Arguments are bound when the configuration loads; changes take effect after a reload.

### `[General]`

Plugins can only add these keys, which are merged into the main configuration without duplicates: `bypass-tun`, `include-tun`, `skip-proxy`, `real-ip`, `dns-server`, `doh-server`, `doq-server`, `doh3-server`, and `ipv6-vif` (only `off` takes effect; any other value keeps the main configuration's). `include-tun` accepts only IPv4 CIDRs with a prefix length and takes no arguments. When it conflicts with `bypass-tun`, `include-tun` wins for an equal prefix; otherwise the more specific entry wins.

### `[IP Rewrite]` (plugins only)

```ini
10.7.0.1 = reflect   # swap source and destination IP and inject back to the device
10.7.0.2 = reject    # TCP RST or ICMP administratively prohibited
10.7.0.3 = drop      # drop silently
```

Accepts single IPv4 addresses only and takes no arguments. It runs before rules, Rewrite, scripts and MitM, but adds no route itself, so it needs `include-tun`. For an address, the first enabled plugin wins.

### `[Rule]`

- Plugin rules can use only `DIRECT`, the `REJECT` family and `PROXY`; with no policy the default is `DIRECT`. For `PROXY` the user picks a policy group in the plugin settings.
- Priority: local rules > plugin rules > subscription rules; domain rules come before IP rules.
- Common types: `DOMAIN`, `DOMAIN-SUFFIX`, `DOMAIN-KEYWORD`, `DOMAIN-WILDCARD`, `IP-CIDR`/`IP-CIDR6` (add `no-resolve`), `GEOIP`, `IP-ASN`, `URL-REGEX`, `USER-AGENT`, `DEST-PORT`, `AND`/`OR`/`NOT`.
- Reject policies: `REJECT` (404), `REJECT-IMG`, `REJECT-VIDEO`, `REJECT-DICT`, `REJECT-ARRAY`, `REJECT-DROP`. A plain reject hit repeatedly in a short time may be downgraded to DROP automatically; use the `-NO-DROP` variants to prevent that.

### `[Host]`

```ini
example.com = 192.0.2.10
app.example.com = "192.0.2.20,2001:db8::20"
*.example.com = server:"223.5.5.5,https://dns.example.com/dns-query"
alias.example.com = target.example.net
example.com = ip-mode:prefer-v4
```

### `[Rewrite]` (new syntax)

```text
<request|response> if <condition> then <action> [| <action> ...]
```

- Applies only to HTTP and to HTTPS decrypted by MitM, before rules are matched.
- Conditions can use `${url}`, `${request.method}` and `${request.header['name']}`; the `response` stage adds `${response.status}` and `${response.header['name']}`. Plugin arguments can be referenced too. Bodies cannot be read.
- Operators: `==`, `~=` (regex search; add `^$` yourself for a full match), `&&`, `||` and `()`. There is no `!=`, negation or ordering comparison.
- Regex captures: `~= /item\/(\d+)/ as item`, referenced in an action as `${item.1}`. A capturing condition cannot sit in an optional `||` branch.
- Strings: double quotes support `${}` interpolation and escapes; backticks are raw strings, suited to inline JSON or jq.
- Every matching Rewrite of a stage runs, in order, local configuration before plugins. A failing action is skipped; a malformed argument rejects the whole line at load time.

Actions:

| Kind | Action |
|---|---|
| URL | `url.replace(String)`, `redirect(302\|307, String)` |
| Reject | `reject(status[, text])`, `reject_img`, `reject_dict`, `reject_array`, `reject_video` (argument is the status code) |
| Header | `request.header.add/set/del/replace`, `response.header.add/set/del/replace` |
| Body regex | `request.body.replace(/re/, "$1")`, `response.body.replace(...)` |
| JSON | `*.json.add/replace(path, value)`, `*.json.delete(path)`, `*.json.jq(expression)`, `*.json.jq_file(file)` |
| Mock | `request.body.mock(type, content[, base64])`, `response.body.mock(type, content[, status[, base64]])`, `*.mock_file(type, file or URL, ...)` |

- Header, body regex and JSON add/delete/replace accept batches, e.g. `response.json.delete(["data.ads", "data.tracking"])`; the arrays must have equal lengths.
- JSON paths are dot-separated, with array indexes as `[n]`.
- `response.body.mock` builds the response before the request is sent, so it cannot reference `${response.*}` and can only be combined with `response.header.*` in the same line.
- Mock content types: `json, text, text/event-stream, css, html, javascript, plain, png, gif, jpeg, tiff, svg, mp4, form-data`.

### `[Script]` (new syntax)

```text
<request|response> if <condition> then script("path"[, argument]) [with options]
cron "<5 or 6 fields>" then script(...) [with ...]
network-changed then script(...) [with ...]
generic then script(...) [with ...]
```

- The path can be relative or a remote URL, but must be a fixed string without variables.
- Second argument: when omitted, `$argument` is `null`; a string or backtick raw string is passed as is; `{${a}, ${b}}` passes an object whose values keep their declared types (plugins only).
- `with` fields: `enable`, `tag`, `img_url`, `timeout` (20 seconds by default for HTTP, 300 otherwise), `debug`, `requires_body`, `binary_body_mode`. `enable`, `timeout` and `debug` can be bound to plugin arguments. An unknown field invalidates the whole line.
- A Response Script needs a URL condition, and that condition must hold for the whole expression (it cannot sit in an `||` branch).
- For one request only the first matching Request Script runs; the same holds for Response Scripts.
- A Request Script does not run when a Request Body Rewrite or Mock matches; a Response Script does not run when a Response Body Rewrite matches.
- Every Network Changed script runs on each event; Generic scripts run only when triggered by hand.

### `[MitM]`

```ini
hostname = example.com, *.example.org, -private.example.org
```

Only the listed hosts are decrypted, and only for them do Rewrite and HTTP Scripts take effect. Plugins declare only `hostname`; the user configures the CA certificate in the main configuration.

## Script runtime API

| Area | API | Notes |
|---|---|---|
| Finish | `$done(result)` | Call once per run; with async work, call it in the callback |
| Log | `console.log(x)` | One main argument per call |
| Timers | `setTimeout`, `setInterval` | `setInterval` also runs only once and has no reliable clear |
| Context | `$loon`, `$script.name/startTime`, `$argument`, `$environment.params` | `$loon` is a string such as `iPhone15,2 18.0 3.2.0(1000)` |
| Request/response | `$request.{url,method,headers,body,h2_trailers}`, `$response.{status,headers,body,h2_trailers}` | Bodies need `requires_body=true`; binary bodies need `binary_body_mode=true` and arrive as `Uint8Array` |
| Configuration | `$config.getConfig()`, `setSelectPolicy(group, policy)`, `getSubPolicies(group, cb)`, `getSelectedPolicy(group)`, `setRunningModel(0\|1\|2)` | `getConfig` returns a JSON string with fields such as `ssid`, `running_model` and `all_policy_groups` |
| Storage | `$persistentStore.read(key)`, `write(value, key)` | Values are strings; `write(undefined, key)` deletes one key; `remove()` clears the data of every script |
| Notification | `$notification.post(title, subtitle, body, {openUrl, mediaUrl, clipboard}, delayMs)` | `mediaUrl` accepts a URL, a data URI or plain Base64 |
| HTTP | `$httpClient.get/post/put/delete/head/options/patch(opts, (err, resp, data) => {})` | Options: `timeout` (ms, default 5000), `headers`, `body`, `body-base64`, `node` (a node or policy group), `binary-mode`, `auto-redirect` (on by default), `auto-cookie` (on by default; keeps and resends cookies within one script run), `insecure` (on by default: untrusted certificates are accepted, so turn it off when sending credentials), `alpn` |
| Utilities | `$utils.geoip/ipasn/ipaso(ip)`, `$utils.gzip/ungzip(Uint8Array)` | Synchronous; throw on failure |
| Crypto | `$crypto.aes.encrypt/decrypt(data, {mode, key, iv, padding, aad, tag})` | ecb, cbc, ctr and gcm; the GCM tag is returned separately |
| DNS | `$dns.query({domain, protocol, server, timeout}, cb)` | Queries A and AAAA together; errors are `{code, message}` |

What `$done` returns:

- Request Script: `{url, headers, body, h2_trailers, node|policy}`; returning `{response: {status, headers, body}}` answers directly without contacting the upstream.
- Response Script: `{status, headers, body, h2_trailers}`. `{}` means no change. To change headers, copy the original object first so other fields are not lost.
- Generic: `{title, content}`; the official examples also use `{title, htmlMessage}` for rich text.
- Resource parser: `$done(parsed string)`.

Resource parser scripts get three extra globals: `$resource` (the content), `$resourceUrl`, and `$resourceType` (0 configuration, 1 nodes, 2 rules, 3 rewrites, 4 scripts, 5 plugins).

## Patterns in public plugins

| Pattern | Parts | References |
|---|---|---|
| App ad blocking | `[Rule]` REJECTs ad domains and HTTPDNS; `[Rewrite]` handles splash screens with `reject_dict` or `mock` and trims APIs with `json.delete/replace/jq`; complex APIs go to a Response Script; `[MitM]` lists the API hosts | 可莉's 百度贴吧去广告 and HTTPDNS 拦截器; kokoryh/Sparkle `bilibili.lpx` |
| gRPC / Protobuf rewriting | Script with `requires_body=true, binary_body_mode=true`, decoding, editing and re-encoding with a protobuf runtime bundled into the script; static gRPC responses use `response.body.mock("text", base64, 200, true) \| response.header.set("grpc-status", "0")` | Sparkle (TypeScript + esbuild + protobuf-ts) |
| Request tampering or unlocking | `request.body.replace` or `request.header.set` plus a `PROXY` rule | 可莉's TestFlight 地区解锁 |
| Virtual-domain backend | Intercept a fake domain (`sub.store`, `boxjs.com`, `script.hub`) and answer with HTML or JSON from a Request Script via `$done({response})`; data lives in `$persistentStore`, synced by cron, and the real front-end domain goes through `PROXY` | Sub-Store, BoxJs, Script-Hub |
| Cookie capture plus scheduled check-in | A Request Script reads `$request.headers` into storage; a cron script checks in with `$httpClient` and notifies; a `switch` argument with `enable=` toggles capture | fmz200 `cookies.plugin`, `Auto_Join_TF.plugin`; chavyleung's cross-app `Env.js` wrapper |
| Subscription parser | `#!type=parser` plus one `generic` script that reads `$resource` and the other globals and returns the result with `$done(string)` | Sub-Store `Loon-parser.plugin`; official `Plugin_Loon_Parser_Example.lpx` |
| Manual tools and network changes | A Generic script reads `$environment.params.node` and queries through that node with the `node` option of `$httpClient`; a network-changed script calls `setRunningModel` or `setSelectPolicy` based on `getConfig().ssid` | Official `generic_example.js`, `netChanged.js` |

Many public plugins still use the old syntax (`http-request ... script-path=`, `{arg}`); only a few, such as 可莉's and Sparkle, have moved to the new one. Run an old plugin through the official converter before using it as a reference.

## Official tools

| Tool | What it does |
|---|---|
| nsloon.app/plugin-converter | Converts a whole old plugin to the new syntax, handling only `[Rewrite]`, `[URL Rewrite]` and `[Script]`, and reports the line numbers it could not convert |
| /rewrite-builder, /script-builder | Build a single new-syntax line visually |
| /rewrite-converter, /script-converter | Convert a single old-syntax snippet |
| /certificate-tool | Generate or import a MitM CA |
| Plugin encryption tool (unpublished, only in the documentation source) | Packs a plugin into `.lpxe`: at most 10 MB per file, 32 MB in total and 512 files; given a URL, it downloads the referenced scripts, jq and Mock files and rewrites them to bundle paths |
| `loon-cli` (Mac) | `plugin list/add/enable/disable/remove`, `rule validate/match/explain`, `request start/list/get`, `profile validate`, `dns query`, `policy get/select`; JSON output by default. Sensitive modules need separate permission in the app |
| Local MCP | `claude mcp add --transport stdio --scope user loon -- /usr/local/bin/loon-cli mcp`; once enabled, Claude Code can call the commands above directly |
| URL scheme | `loon://import?plugin=<URL-encoded address>`; on web pages use `https://www.nsloon.com/openloon/import?plugin=...` |

The converters are implemented in the documentation repository's `src/utils/loon-legacy-converter.js` and `loon-plugin-converter.js`, have no external dependencies and run directly in Node. That repository has no licence file, so they are referenced here, not copied.

## Common pitfalls

- Old-syntax fields such as `max-size` do not exist in the new `with` clause; writing one invalidates the whole line. The official converter drops `max-size`.
- A Response Script without a URL condition that must hold fails to load.
- When several Scripts match one URL only the first runs, while every matching Rewrite runs. Put the precise rules first.
- When a Body Rewrite or Mock matches a URL, scripts of the same stage do not run.
- Apps that resolve DNS themselves (HTTPDNS, DoH) can bypass Loon. Ad-blocking plugins usually block those endpoints or rely on the HTTPDNS 拦截器 plugin.
- `$persistentStore.remove()` clears every script's stored data; delete a single key with `write(undefined, key)`.
- `setInterval` does not repeat; schedule the next `setTimeout` inside the callback.
- Loon downloads and caches remote scripts. Publish scripts at stable URLs, and update the resources in the app after a change.
