#!/usr/bin/env node
// Builds apps/plugin-directory, the copy of the plugin submitted to Anthropic's plugin directory.
// The directory refuses command hooks, script files and MCP URLs read from the environment unless
// the publisher is a Verified organization, so this copy carries the skills, commands and a fixed
// MCP URL, and leaves out the prompt hook. Edit apps/plugin, then run: node scripts/build-directory-plugin.mjs
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'apps/plugin');
const out = join(root, 'apps/plugin-directory');
const API = 'https://api.realtimefetch.com';

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, '.claude-plugin'), { recursive: true });
const keep = (path) => !path.endsWith('.DS_Store');
for (const dir of ['skills', 'commands']) cpSync(join(src, dir), join(out, dir), { recursive: true, filter: keep });
cpSync(join(src, 'LICENSE'), join(out, 'LICENSE'));
cpSync(join(src, '.claude-plugin/icon.png'), join(out, '.claude-plugin/icon.png'));

const manifest = JSON.parse(readFileSync(join(src, '.claude-plugin/plugin.json'), 'utf8'));
// Reading signed-in pages needs the local helper, a script file, which this copy cannot carry.
manifest.description = manifest.description.replace(' With the Realtime Fetch browser extension, pages behind your login are read in your own browser.', '');
writeFileSync(join(out, '.claude-plugin/plugin.json'), JSON.stringify(manifest, null, 2) + '\n');

// The directory checks that the text names no MCP server the copy does not declare. The signed-in
// tool belongs to the local helper, which is not here, so what is said about it is left out too.
function rewrite(file, from, to) {
  const path = join(out, file);
  const text = readFileSync(path, 'utf8');
  if (!from.test(text)) throw new Error(`${file}: the part about signed-in pages was not found; update this script`);
  writeFileSync(path, text.replace(from, to));
}
rewrite(
  'skills/realtime/SKILL.md',
  /## Pages behind a login\n[\s\S]*?(?=## When it fails\n)/,
  '## Pages behind a login\n\n`scrape` reads pages from Realtime Fetch\'s servers, so it only sees what a signed-out visitor sees.\nIf a page needs the user\'s login, say so; do not present its sign-in page as the content.\n\n',
);
rewrite(
  'skills/realtime/SKILL.md',
  /, when another fetch came back empty, blocked or out of date, or when the user asks for a page behind their login \(orders, saved items, a members' area\)\./,
  ', or when another fetch came back empty, blocked or out of date.',
);
rewrite('commands/setup.md', /\n4\. Pages behind a login are optional\.[\s\S]*?Do not call the tool as a test\.\n/, '');
for (const file of ['skills/realtime/SKILL.md', 'skills/read-docs/SKILL.md', 'commands/setup.md', 'commands/scrape.md']) {
  if (/scrape_signed_in|realtime-browser|browser extension/i.test(readFileSync(join(out, file), 'utf8'))) {
    throw new Error(`${file} still speaks of the signed-in tool or the extension`);
  }
}

writeFileSync(
  join(out, '.mcp.json'),
  JSON.stringify(
    {
      mcpServers: {
        realtime: {
          type: 'http',
          url: `${API}/mcp`,
          oauth: { authServerMetadataUrl: `${API}/.well-known/oauth-authorization-server` },
        },
      },
    },
    null,
    2,
  ) + '\n',
);

writeFileSync(
  join(out, 'README.md'),
  `<h3 align="center">
  <img
    src="https://raw.githubusercontent.com/madchops1/realtime/main/apps/plugin/.claude-plugin/icon.png"
    height="120"
    alt="Realtime Fetch"
  >
</h3>

<div align="center">
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT">
  </a>
  <a href="https://realtimefetch.com">
    <img src="https://img.shields.io/badge/Visit-realtimefetch.com-1f3cff" alt="Visit realtimefetch.com">
  </a>
  <a href="https://realtimefetch.com/docs">
    <img src="https://img.shields.io/badge/Read-the%20docs-c8ff2e" alt="Read the docs">
  </a>
</div>

---

# **Realtime Fetch for Claude**

**Paste a link. Claude reads the page.**

Realtime Fetch reads a public web page at the moment you ask and gives Claude its main content as
clean markdown. Pages that build their content with JavaScript are rendered in a real browser first.

This folder is the copy of the plugin listed in Anthropic's plugin directory. It is generated from
[\`apps/plugin\`](../plugin) by \`scripts/build-directory-plugin.mjs\`; do not edit it by hand.

## Install

\`\`\`
/plugin install realtime --marketplace madchops1/realtime
\`\`\`

## What you get

- A \`scrape\` tool that reads any public URL right now.
- The \`realtime\` skill, which has Claude read links you paste with that tool.
- The \`read-docs\` skill, which answers questions from a library's live documentation.
- \`/realtime:setup\` to check the connection and \`/realtime:scrape <url>\` to read one page.

## Sign in

After installing, run \`/mcp\`, choose **realtime** and sign in. A Realtime Fetch page opens in your
browser: sign in and choose **Allow**. No API key is needed. Accounts are created at
[realtimefetch.com](https://realtimefetch.com).

## Links

[Docs](https://realtimefetch.com/docs) · [Privacy](https://realtimefetch.com/privacy) ·
[Terms](https://realtimefetch.com/terms) · support@realtimefetch.com

---

## License

[MIT licensed](LICENSE), so the plugin can be bundled and redistributed freely.
`,
);
console.log(`Built ${out} (version ${manifest.version})`);
