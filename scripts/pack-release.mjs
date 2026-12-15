import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = pkg.version || '0.5.1';
const releaseDir = join(root, 'release');

const requiredArtifacts = [
  join(root, 'dist-singlefile', 'index.html'),
  join(root, 'server', 'dist', 'mcp-server.mjs'),
  join(root, 'plugins', 'dsh-atelier-board', 'lib', 'runtime.mjs'),
  join(root, 'plugins', 'dsh-atelier-board', 'dist-singlefile', 'index.html'),
  join(root, 'plugins', 'dsh-atelier-board', 'skills', 'atelier-board-workflow', 'SKILL.md'),
];

for (const file of requiredArtifacts) {
  if (!existsSync(file)) {
    throw new Error(`缺少构建产物：${file}，请先运行 npm run build:all`);
  }
}

/** 递归复制文件或目录并自动创建父目录 */
function copyPath(srcRel, destAbs) {
  mkdirSync(dirname(destAbs), { recursive: true });
  cpSync(join(root, srcRel), destAbs, { recursive: true });
}

/** 预计算标准 IEEE 802.3 CRC32 查找表 */
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 递归收集目录下所有文件的相对 POSIX 路径 */
function listFiles(baseDir, currentDir = baseDir) {
  const results = [];
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFiles(baseDir, full));
    } else if (entry.isFile()) {
      results.push({ full, name: relative(baseDir, full).replace(/\\/g, '/') });
    }
  }
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

/** 使用 Node 原生 node:zlib 生成跨平台标准 UTF-8 ZIP（零外部命令依赖） */
function createZip(files, zipPath) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const { full, name } of files) {
    const raw = readFileSync(full);
    const compressed = deflateRawSync(raw, { level: 9 });
    const nameBuf = Buffer.from(name, 'utf8');
    const checksum = crc32(raw);

    // 本地文件头（30 字节，随后是文件名）
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // 解压所需版本
    localHeader.writeUInt16LE(0x0800, 6); // 文件名采用 UTF-8
    localHeader.writeUInt16LE(8, 8); // 压缩方式为 Deflate
    localHeader.writeUInt16LE(0, 10); // 修改时间
    localHeader.writeUInt16LE(0x5421, 12); // 固定 DOS 日期，保证压缩包可复现
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, compressed);

    // 中央目录文件头（46 字节，随后是文件名）
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // 创建版本
    centralHeader.writeUInt16LE(20, 6); // 解压所需版本
    centralHeader.writeUInt16LE(0x0800, 8); // 文件名采用 UTF-8
    centralHeader.writeUInt16LE(8, 10); // 压缩方式为 Deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralChunks.reduce((sum, buf) => sum + buf.length, 0);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(files.length, 8);
  endRecord.writeUInt16LE(files.length, 10);
  endRecord.writeUInt32LE(centralSize, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  writeFileSync(zipPath, Buffer.concat([...localChunks, ...centralChunks, endRecord]));
}

function formatSize(filePath) {
  const bytes = statSync(filePath).size;
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(2)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;
}

if (dirname(releaseDir) !== root || relative(root, releaseDir) !== 'release') throw new Error('发布目录路径无效');
rmSync(releaseDir, { recursive: true, force: true });
mkdirSync(releaseDir, { recursive: true });

const htmlPath = 'dist-singlefile/index.html';
const skillTemplate = 'docs/SKILL_TEMPLATE.md';
const commonFiles = [htmlPath, 'server/dist/mcp-server.mjs', 'LICENSE'];

function pack(name, entries, instructions, guideName = 'README.md') {
  const folder = join(releaseDir, name + '-v' + version);
  for (const [source, destination = source] of entries.map(entry => typeof entry === 'string' ? [entry] : entry)) {
    copyPath(source, join(folder, destination));
  }
  writeFileSync(join(folder, guideName), '# Atelier Board ' + version + '\n\n' + instructions + '\n');
  const zip = folder + '.zip';
  createZip(listFiles(folder), zip);
  return zip;
}

function bilingualGuide(english, chinese) {
  return [
    '## English Guide',
    'Requires Node.js 20 or later for host integration. The package includes all build artifacts.',
    english,
    '## 简体中文指南',
    '接入宿主需要 Node.js 20 或更高版本。包内已包含所需构建产物。',
    chinese,
  ].join('\n\n');
}

function packMcpPlugin(harness, templateFiles, english, chinese) {
  const templateDir = 'examples/' + harness + '-plugin';
  return pack('atelier-board-' + harness + '-plugin', [
    ...templateFiles.map(path => [templateDir + '/' + path, path]),
    ...commonFiles,
    [skillTemplate, 'skills/atelier-board-workflow/SKILL.md'],
    [skillTemplate, 'skills/atelier-board-workflow/SKILL_TEMPLATE.md'],
    ['docs/SKILL_TEMPLATE.zh-CN.md', 'skills/atelier-board-workflow/SKILL_TEMPLATE.zh-CN.md'],
  ], bilingualGuide(english, chinese));
}

const releaseDocs = [
  'docs/SKILL_TEMPLATE.md',
  'docs/SKILL_TEMPLATE.zh-CN.md',
  'docs/model-adaptation.md',
  'docs/model-adaptation.zh-CN.md',
  'docs/harness-setup.md',
  'docs/harness-setup.zh-CN.md',
  'docs/i18n-guide.md',
  'docs/i18n-guide.zh-CN.md',
  'docs/assets',
].filter(path => existsSync(join(root, path)));

const universalZip = pack('atelier-board', [
  ...commonFiles, 'README.md', ...releaseDocs, 'examples',
  ...['README.zh-CN.md'].filter(path => existsSync(join(root, path))),
], bilingualGuide([
  'Extract the ZIP and open [dist-singlefile/index.html](./dist-singlefile/index.html) in your browser to work offline.',
  'To connect a host, update its configuration in `examples/` to point to the bundled `server/dist/mcp-server.mjs`.',
  'To run the Local Bridge on its own, execute `node server/dist/mcp-server.mjs --bridge-only` from the extracted folder and open the URL printed by the server.',
  'See the [host setup guide](./docs/harness-setup.md) and [model adaptation guide](./docs/model-adaptation.md).',
].join('\n\n'), [
  '解压后双击 [dist-singlefile/index.html](./dist-singlefile/index.html) 即可离线使用，无需构建或安装依赖。',
  '接入宿主时，将 `examples/` 中对应模板的路径改为本包内的 `server/dist/mcp-server.mjs`。',
  '也可在解压目录中运行 `node server/dist/mcp-server.mjs --bridge-only`，然后在浏览器打开服务端输出的地址。',
  '详见[宿主接入指南](./docs/harness-setup.zh-CN.md)和[模型适配指南](./docs/model-adaptation.zh-CN.md)。',
].join('\n\n')), 'INSTALL.md');
const dshPluginDir = 'plugins/dsh-atelier-board';
const dshManifest = JSON.parse(readFileSync(join(root, dshPluginDir, 'package.json'), 'utf8'));
const dshZip = pack('dsh-atelier-board', [
  ...['package.json', ...dshManifest.files.filter(path => path !== 'README.md')].map(path => [dshPluginDir + '/' + path, path]),
], bilingualGuide(
  'Extract the ZIP and run `dsh plugin --profile desktop add "<extracted-folder>"`. Replace `desktop` if you use a different profile. For manual setup, add the folder as a `file:` dependency and merge the bundled [cordis.patch.yml](./cordis.patch.yml) into the profile patch. Restart DSH and open **Atelier Board** from the left sidebar.',
  '解压 ZIP 后运行 `dsh plugin --profile desktop add "<解压目录>"`。如果使用其他 profile，请替换 `desktop`。手动安装时，将解压目录作为 `file:` 依赖添加到当前 profile，并合并随包的 [cordis.patch.yml](./cordis.patch.yml)。重启 DSH 后从左侧栏打开 **Atelier Board**。',
));
const antigravityZip = packMcpPlugin('antigravity', ['plugin.json', 'mcp_config.json', 'assets/logo.svg'],
  'Extract the ZIP to `~/.gemini/config/plugins/atelier-board` so that [plugin.json](./plugin.json) is directly inside that folder. Restart Antigravity, then open **Atelier Board** from the sidebar or the full-page entry.',
  '将 ZIP 解压到 `~/.gemini/config/plugins/atelier-board`，确保 [plugin.json](./plugin.json) 位于该目录下。重启 Antigravity 后，从侧边栏或全页入口打开 **Atelier Board**。',
);
const codexZip = packMcpPlugin('codex', ['.agents/plugins/marketplace.json', '.codex-plugin/plugin.json', '.mcp.json', 'assets/logo.svg'],
  'Extract the ZIP and run `codex plugin marketplace add "<extracted-folder>"`, then `codex plugin add atelier-board@atelier-board`. Open **Atelier Board** from the Codex desktop sidebar or panel. You can also ask Codex to call `open_atelier_board` and open the returned Local Bridge URL in your browser.',
  '解压 ZIP 后运行 `codex plugin marketplace add "<解压目录>"`，再运行 `codex plugin add atelier-board@atelier-board`。从 Codex 桌面端侧边栏或面板打开 **Atelier Board**，也可让 Codex 调用 `open_atelier_board` 并在浏览器中打开返回的 Local Bridge 地址。',
);
const claudeZip = packMcpPlugin('claude-code', ['.claude-plugin/plugin.json', '.mcp.json'],
  'Extract the ZIP and run `claude --plugin-dir "<extracted-folder>"`. Ask Claude to call `open_atelier_board` and open the returned Local Bridge URL in your browser.',
  '解压 ZIP 后运行 `claude --plugin-dir "<解压目录>"` 加载插件。让 Claude 调用 `open_atelier_board`，并在浏览器打开返回的 Local Bridge 地址。',
);
const standaloneHtml = join(releaseDir, `atelier-board-standalone-v${version}.html`);
copyPath(htmlPath, standaloneHtml);
const localePacksZip = pack('atelier-board-locale-packs', [
  ['src/i18n/locales/en.json', 'locales/en.json'],
  ['src/i18n/locales/zh.json', 'locales/zh.json'],
  ['src/i18n/locales/ko.json', 'locales/ko.json'],
  ['scripts/check-locale-pack.mjs', 'check-locale-pack.mjs'],
  ['docs/i18n-guide.md', 'i18n-guide.md'],
  ['docs/i18n-guide.zh-CN.md', 'i18n-guide.zh-CN.md'],
  'LICENSE',
], bilingualGuide(
  'Copy `locales/en.json` to `<your-lang>.json`, update `"locale"`, `"htmlLang"`, `"nativeName"`, and `"englishName"`, translate the strings, validate with `node check-locale-pack.mjs <your-lang>.json`, and import it directly in Atelier Board via the top-bar language selector (`+ Language Packs…`)—no rebuild required. See [i18n-guide.md](./i18n-guide.md).',
  '复制 `locales/en.json` 为 `<你的语种>.json`，修改 `"locale"`、`"htmlLang"`、`"nativeName"` 与 `"englishName"` 并完成翻译，可运行 `node check-locale-pack.mjs <你的语种>.json` 校验，随后直接在 Atelier Board 顶栏语言菜单（`+ 语言包管理…`）中导入生效，无需重新构建。详见 [i18n-guide.zh-CN.md](./i18n-guide.zh-CN.md)。',
));

console.log(`Atelier Board v${version} 发布产物已生成于 ${releaseDir}`);
const artifacts = [universalZip, dshZip, antigravityZip, codexZip, claudeZip, standaloneHtml, localePacksZip];
const checksums = artifacts.map(file => createHash('sha256').update(readFileSync(file)).digest('hex') + '  ' + relative(releaseDir, file));
writeFileSync(join(releaseDir, 'SHA256SUMS.txt'), checksums.join('\n') + '\n');
for (const file of artifacts) {
  console.log(`- ${relative(releaseDir, file)}（${formatSize(file)}）`);
}
