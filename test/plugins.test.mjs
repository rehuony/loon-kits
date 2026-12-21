// Checks every plugin against the layout and plugin rules in CLAUDE.md. Most of these mistakes make
// Loon drop a rule or a whole plugin at load time, which is hard to notice on a device.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PLUGINS_DIR = join(ROOT, "plugins");

const PLUGIN_ENTRIES = new Set(["README.md", "icon.png", "scripts", "jq", "mock"]);
const METADATA_ORDER = ["name", "desc", "author", "homepage", "icon", "openUrl", "tag", "system", "system_version", "loon_version", "date"];
const OPTIONAL_METADATA = new Set(["icon", "openUrl"]);
const SECTION_ORDER = ["argument", "general", "rule", "rewrite", "host", "script", "mitm"];
// Release URLs of this repository (CLAUDE.md, Repository).
const RAW_BASE = "https://raw.githubusercontent.com/rehuony/loon-kits/main/";
const WEB_BASE = "https://github.com/rehuony/loon-kits/tree/main/";
const MAINTAINER = "rehuony";
const BUILT_IN_VARIABLES = /^(url|request\.|response\.)/;
// Code hosting sites and their CDN mirrors: files there can move or disappear (CLAUDE.md, External resources).
// This repository's own links are exempt.
const OWN_REPO_LINK = /https:\/\/(?:raw\.githubusercontent\.com|github\.com)\/rehuony\/loon-kits(?![\w.-])/gi;
const CODE_HOST_LINK = /https?:\/\/(?:[\w-]+\.)*(?:github\.com|githubusercontent\.com|github\.io|gitlab\.com|gitee\.com|bitbucket\.org|codeberg\.org|jsdelivr\.net)\b/i;
const TEXT_FILE = /\.(?:md|lpx|plugin|js|jq|json)$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const NEW_SYNTAX = {
  script: /^(?:(?:request|response) if .+|cron .+|network-changed|generic) then script\(/,
  rewrite: /^(?:request|response) if .+ then /,
};

function parsePlugin(text) {
  const metadata = [];
  const sections = [];
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const meta = /^#!([\w-]+)\s*=\s*(.*)$/.exec(line);
    if (meta && !current) {
      metadata.push({ key: meta[1], value: meta[2] });
      continue;
    }
    const heading = /^\[(.+)\]$/.exec(line);
    if (heading) {
      current = { name: heading[1].toLowerCase(), lines: [] };
      sections.push(current);
      continue;
    }
    if (current && line && !line.startsWith("#")) current.lines.push(line);
  }
  return { metadata, sections };
}

// Repository files a plugin line points at: script(), *.jq_file() and *.mock_file() paths.
function resourcePaths(line) {
  return [
    ...[...line.matchAll(/\bscript\("([^"]+)"/g)].map((m) => m[1]),
    ...[...line.matchAll(/\.jq_file\("([^"]+)"/g)].map((m) => m[1]),
    ...[...line.matchAll(/\.mock_file\("[^"]*",\s*"([^"]+)"/g)].map((m) => m[1]),
  ];
}

// Markdown "## " sections by heading.
function markdownSections(text) {
  return Object.fromEntries(
    text.split(/^## /m).slice(1).map((part) => {
      const newline = part.indexOf("\n");
      return [part.slice(0, newline).trim(), part.slice(newline + 1)];
    })
  );
}

const pluginIds = readdirSync(PLUGINS_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

// Rows of the root README's plugin table as arrays of cells, header and divider left out (CLAUDE.md, Documentation).
const pluginTable = (markdownSections(readFileSync(join(ROOT, "README.md"), "utf8"))["Plugins"] ?? "")
  .split(/\r?\n/)
  .filter((line) => line.startsWith("|"))
  .slice(2)
  .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
const ARGUMENT_OPTION = /^(?:type|tag|desc)=/;

test("plugins directory contains only plugin directories", () => {
  const files = readdirSync(PLUGINS_DIR, { withFileTypes: true }).filter((entry) => !entry.isDirectory() && entry.name !== ".DS_Store");
  assert.deepEqual(files.map((entry) => entry.name), []);
});

for (const id of pluginIds) {
  test(`plugin ${id} follows the repository rules`, () => {
    const dir = join(PLUGINS_DIR, id);
    const entry = `${id}.lpx`;

    // Layout
    assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, "plugin id must be lowercase kebab-case");
    for (const name of readdirSync(dir)) {
      if (name === ".DS_Store") continue;
      assert.ok(name === entry || PLUGIN_ENTRIES.has(name), `unexpected file in plugin directory: ${name}`);
    }
    assert.ok(existsSync(join(dir, entry)), `missing entry plugin ${entry}`);
    assert.ok(existsSync(join(dir, "README.md")), "missing README.md");
    if (existsSync(join(dir, "scripts"))) {
      assert.ok(existsSync(join(ROOT, "test", `${id}.test.mjs`)), `missing test/${id}.test.mjs`);
    }

    const text = readFileSync(join(dir, entry), "utf8");
    const { metadata, sections } = parsePlugin(text);

    // Metadata
    const keys = metadata.map((item) => item.key);
    const value = (key) => metadata.find((item) => item.key === key)?.value;
    assert.equal(keys[0], "name", "first line must be #!name");
    for (const key of METADATA_ORDER) {
      if (!OPTIONAL_METADATA.has(key)) assert.ok(keys.includes(key), `missing #!${key}`);
    }
    for (const key of keys) assert.ok(METADATA_ORDER.includes(key), `unknown metadata #!${key}`);
    assert.deepEqual(keys, METADATA_ORDER.filter((key) => keys.includes(key)), "metadata out of order");
    assert.ok(value("author").split(",").map((name) => name.trim()).at(-1) === MAINTAINER, `#!author must end with ${MAINTAINER}`);
    assert.equal(value("homepage"), `${WEB_BASE}plugins/${id}`);
    assert.equal(value("system"), "iOS,iPadOS");
    assert.match(value("date"), /^\d{4}-\d{2}-\d{2}$/, "#!date must be YYYY-MM-DD");

    // Icon: a plugin for an app sets #!icon and #!openUrl and ships the App Store icon
    const iconPath = join(dir, "icon.png");
    const hasIcon = keys.includes("icon");
    assert.equal(hasIcon, keys.includes("openUrl"), "#!icon and #!openUrl go together");
    assert.equal(hasIcon, existsSync(iconPath), "#!icon and icon.png go together");
    if (hasIcon) {
      assert.equal(value("icon"), `${RAW_BASE}plugins/${id}/icon.png`);
      assert.match(value("openUrl"), /^https:\/\/apps\.apple\.com\/app\/id\d+$/, "#!openUrl must be the app's App Store page");
      const png = readFileSync(iconPath);
      assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE), "icon.png must be a PNG");
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [120, 120], "icon.png must be 120×120");
    }

    // The repository URLs are final: no {{...}} placeholders remain
    assert.doesNotMatch(text, /\{\{[^}]*\}\}/, "replace placeholders with the repository URLs");

    // Sections, syntax, argument references and resource paths
    const names = sections.map((section) => section.name);
    for (const name of names) assert.ok(SECTION_ORDER.includes(name), `unexpected section [${name}]`);
    assert.deepEqual(names, SECTION_ORDER.filter((name) => names.includes(name)), "sections out of order");
    const declared = new Set((sections.find((s) => s.name === "argument")?.lines ?? []).map((line) => line.split("=")[0].trim()));
    for (const line of sections.find((s) => s.name === "argument")?.lines ?? []) {
      // Once options start, every field is an option: a comma inside tag= or desc= would split it
      const fields = line.slice(line.indexOf("=") + 1).split(",").map((field) => field.trim());
      const first = fields.findIndex((field) => ARGUMENT_OPTION.test(field));
      for (const field of first < 0 ? [] : fields.slice(first)) {
        assert.match(field, ARGUMENT_OPTION, `[Argument] field "${field}" is not type=, tag= or desc=; tag and desc take no commas`);
      }
    }
    for (const section of sections) {
      for (const line of section.lines) {
        if (NEW_SYNTAX[section.name]) assert.match(line, NEW_SYNTAX[section.name], `[${section.name}] line is not new syntax: ${line}`);
        for (const match of line.matchAll(/\$\{([^}]+)\}/g)) {
          if (!BUILT_IN_VARIABLES.test(match[1])) assert.ok(declared.has(match[1]), `\${${match[1]}} is not declared in [Argument]`);
        }
        for (const path of resourcePaths(line)) {
          assert.ok(path.startsWith(RAW_BASE), `resources live in this repository: use ${RAW_BASE}<path>, not ${path}`);
          assert.ok(existsSync(join(ROOT, path.slice(RAW_BASE.length))), `missing file for ${path}`);
        }
      }
    }

    // Plugin README
    const readme = readFileSync(join(dir, "README.md"), "utf8");
    const readmeSections = markdownSections(readme);
    assert.equal(readme.split(/\r?\n/)[0], `# ${value("name")}`, "plugin README title must be the #!name");
    assert.deepEqual(Object.keys(readmeSections), ["Usage", ...(declared.size ? ["Arguments"] : []), "Source", "Verification"], "plugin README sections");
    const rawUrl = `${RAW_BASE}plugins/${id}/${entry}`;
    const installUrl = `https://www.nsloon.com/openloon/import?plugin=${encodeURIComponent(rawUrl)}`;
    assert.ok(readmeSections["Usage"].includes(`(${installUrl})`), "plugin README ## Usage must link the one-tap install URL");
    assert.ok(readmeSections["Usage"].includes(`\`${rawUrl}\``), "plugin README ## Usage must give the raw plugin URL");
    for (const key of declared) {
      assert.ok(readmeSections["Arguments"].includes(`\`${key}\``), `plugin README ## Arguments has no row for ${key}`);
    }
    if (hasIcon) {
      assert.match(readmeSections["Source"], /The icon `icon\.png` is the .+ app's App Store icon, fetched \d{4}-\d{2}-\d{2}/, "plugin README ## Source must record the icon's source and date");
    }

    // Root README plugin table
    const row = pluginTable.find((cells) => cells[0].includes(`](plugins/${id})`));
    assert.ok(row, `README.md ## Plugins must have a row for ${id}`);
    const icon = hasIcon ? `<img src="plugins/${id}/icon.png" alt="" width="20" height="20"> ` : "";
    assert.equal(row.length, 3, `README.md row for ${id} must have Plugin, Description and Install`);
    assert.equal(row[0], `${icon}[${value("name")}](plugins/${id})<br><sub>Loon ${value("loon_version")}, iOS ${value("system_version")}</sub>`);
    assert.ok(row[1], `README.md row for ${id} needs a description`);
    assert.equal(row[2], `[Install](${installUrl})`);
  });
}

test("root README lists only existing plugins", () => {
  for (const cells of pluginTable) {
    const id = /\]\(plugins\/([^)]+)\)/.exec(cells[0])?.[1];
    assert.ok(id && pluginIds.includes(id), `README.md ## Plugins lists no existing plugin: ${cells[0]}`);
  }
});

test("README files, docs and plugins link to no code hosting site", () => {
  const files = ["README.md"];
  for (const dir of ["docs", "plugins"]) {
    for (const name of readdirSync(join(ROOT, dir), { recursive: true })) {
      if (TEXT_FILE.test(name)) files.push(join(dir, name));
    }
  }
  for (const file of files) {
    readFileSync(join(ROOT, file), "utf8").split(/\r?\n/).forEach((line, index) => {
      const match = CODE_HOST_LINK.exec(line.replace(OWN_REPO_LINK, ""));
      assert.equal(match, null, `${file}:${index + 1} links to ${match?.[0]}; copy the file into this repository or credit it in plain text`);
    });
  }
});

test("scripts use no module syntax", () => {
  for (const id of pluginIds) {
    const scriptsDir = join(PLUGINS_DIR, id, "scripts");
    if (!existsSync(scriptsDir)) continue;
    for (const name of readdirSync(scriptsDir).filter((file) => file.endsWith(".js"))) {
      const source = readFileSync(join(scriptsDir, name), "utf8");
      assert.doesNotMatch(source, /^\s*(import|export)\s|\brequire\(/m, `${id}/scripts/${name} must be self-contained`);
    }
  }
});
