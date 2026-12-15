import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { version } from '../../package.json';

function unzip(bytes: Buffer) {
  const entries = new Map<string, Buffer>();
  for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50;) {
    const size = bytes.readUInt32LE(offset + 18);
    const nameEnd = offset + 30 + bytes.readUInt16LE(offset + 26);
    const start = nameEnd + bytes.readUInt16LE(offset + 28);
    const name = bytes.toString('utf8', offset + 30, nameEnd);
    entries.set(name, inflateRawSync(bytes.subarray(start, start + size)));
    offset = start + size;
  }
  return entries;
}

it.each([false, true])('打包七项产物并核对双语安装说明、语言包与校验清单（含中文 README：%s）', (hasChineseReadme) => {
  const workTemp = resolve('work_temp');
  mkdirSync(workTemp, { recursive: true });
  const fixture = mkdtempSync(join(workTemp, 'pack-release-tests-'));
  const release = join(fixture, 'release');
  const dsh = 'plugins/dsh-atelier-board/';
  try {
    for (const path of ['scripts/pack-release.mjs', 'scripts/check-locale-pack.mjs', 'src/i18n/locales', 'package.json', 'LICENSE', 'README.md', 'docs', 'examples', dsh + 'package.json',
      dsh + 'cordis.patch.yml', dsh + 'assets', dsh + 'lib/client.js']) {
      const target = join(fixture, path);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(path, target, { recursive: true, filter: source => resolve(source) !== resolve('docs/assets') });
    }
    for (const path of ['dist-singlefile/index.html', 'server/dist/mcp-server.mjs', dsh + 'lib/runtime.mjs',
      dsh + 'dist-singlefile/index.html', dsh + 'skills/atelier-board-workflow/SKILL.md', dsh + 'LICENSE',
      'docs/harness-setup.zh-CN.md', 'docs/assets/demo-draft.gif', 'docs/assets/demo-critique.gif',
      ...(hasChineseReadme ? ['README.zh-CN.md'] : []),
      'release/atelier-board-harness-plugins/旧副本.zip', 'release/旧文件.zip']) {
      const target = join(fixture, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, '夹具');
    }
    const skillDir = 'skills/atelier-board-workflow/';
    for (const page of ['SKILL_TEMPLATE.md', 'SKILL_TEMPLATE.zh-CN.md']) {
      cpSync(join(fixture, 'docs', page), join(fixture, dsh, skillDir, page));
    }
    cpSync(join(fixture, 'docs', 'SKILL_TEMPLATE.md'), join(fixture, dsh, skillDir, 'SKILL.md'));

    execFileSync(process.execPath, [join(fixture, 'scripts/pack-release.mjs')], { cwd: fixture });
    expect(existsSync(join(release, 'atelier-board-harness-plugins'))).toBe(false);
    const zipNames = ['atelier-board', 'dsh-atelier-board', 'atelier-board-antigravity-plugin',
      'atelier-board-claude-code-plugin', 'atelier-board-codex-plugin', 'atelier-board-locale-packs'].map(name => name + '-v' + version);
    const html = 'atelier-board-standalone-v' + version + '.html';
    const artifacts = [...zipNames.map(name => name + '.zip'), html].sort();
    expect(readdirSync(release).sort()).toEqual([...artifacts, ...zipNames, 'SHA256SUMS.txt'].sort());
    const sums = readFileSync(join(release, 'SHA256SUMS.txt'), 'utf8').trim().split('\n').sort();
    expect(sums).toEqual(artifacts.map(name =>
      createHash('sha256').update(readFileSync(join(release, name))).digest('hex') + '  ' + name).sort());
    expect(readFileSync(join(release, html), 'utf8')).toBe('夹具');

    for (const name of zipNames) {
      const entries = unzip(readFileSync(join(release, name + '.zip')));
      const readme = entries.get('README.md')!.toString();
      expect(readme).toBe(readFileSync(join(release, name, 'README.md'), 'utf8'));
      if (name === zipNames[0]) {
        expect(entries.get('README.md')).toEqual(readFileSync(join(fixture, 'README.md')));
        expect(entries.has('README.zh-CN.md')).toBe(hasChineseReadme);
        if (hasChineseReadme) expect(entries.get('README.zh-CN.md')).toEqual(readFileSync(join(fixture, 'README.zh-CN.md')));
        expect(entries.get('INSTALL.md')?.toString()).toContain('离线使用，无需构建');
        for (const asset of ['demo-draft.gif', 'demo-critique.gif']) {
          expect(entries.get('docs/assets/' + asset)).toEqual(readFileSync(join(fixture, 'docs/assets', asset)));
        }
        for (const path of ['docs/harness-setup.md', 'docs/harness-setup.zh-CN.md', 'docs/i18n-guide.md', 'docs/i18n-guide.zh-CN.md', 'docs/model-adaptation.md', 'docs/SKILL_TEMPLATE.md',
          'examples/claude-desktop/claude_desktop_config.json', 'examples/claude-code/.mcp.json',
          'examples/claude-code-plugin/.mcp.json', 'examples/codex/config.toml']) {
          expect(entries.has(path), path).toBe(true);
          if (path.startsWith('examples/')) expect(entries.get(path)?.toString()).toContain('--no-app-tools');
        }
      } else if (name === zipNames[5]) {
        expect(readme).toMatch(/## English Guide\n[\s\S]+\n## 简体中文指南\n/);
        for (const file of ['locales/en.json', 'locales/zh.json', 'locales/ko.json', 'check-locale-pack.mjs', 'i18n-guide.md', 'i18n-guide.zh-CN.md', 'LICENSE']) {
          expect(entries.has(file), file).toBe(true);
        }
        for (const [, link] of readme.matchAll(/\]\(\.\/([^\s)]+)\)/g)) {
          expect(entries.has(link), link).toBe(true);
        }
        execFileSync(process.execPath, [join(release, name, 'check-locale-pack.mjs')], { cwd: join(release, name) });
      } else {
        expect(readme).toMatch(/## English Guide\n[\s\S]+\n## 简体中文指南\n/);
        expect(readme).not.toMatch(/npm (?:install|run build)/);
        expect(readme).not.toContain('docs/');
        const commands = {
          [zipNames[1]]: 'dsh plugin --profile desktop add',
          [zipNames[2]]: '~/.gemini/config/plugins/atelier-board',
          [zipNames[3]]: 'claude --plugin-dir',
          [zipNames[4]]: 'codex plugin marketplace add',
        };
        for (const guide of readme.split(/## (?:English Guide|简体中文指南)\n/).slice(1)) {
          expect(guide).toContain(commands[name]);
        }
        for (const [, link] of readme.matchAll(/\]\(\.\/([^\s)]+)\)/g)) {
          expect(entries.has(link), link).toBe(true);
        }
        for (const page of ['SKILL.md', 'SKILL_TEMPLATE.zh-CN.md']) {
          const skill = entries.get(skillDir + page)!.toString();
          for (const [, link] of skill.matchAll(/\]\(\.\/([^\s)]+)\)/g)) {
            expect(entries.has(skillDir + link), link).toBe(true);
          }
        }
        if (name.includes('antigravity') || name.includes('codex-plugin')) {
          const config = entries.get(name.includes('antigravity') ? 'mcp_config.json' : '.mcp.json');
          expect(config).toBeDefined();
          expect(config?.toString()).not.toContain('--no-app-tools');
        }
      }
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
