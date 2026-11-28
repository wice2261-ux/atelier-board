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

it('清空旧副本，打包六项产物并核对校验清单与安装说明', () => {
  const workTemp = resolve('work_temp');
  mkdirSync(workTemp, { recursive: true });
  const fixture = mkdtempSync(join(workTemp, 'pack-release-tests-'));
  const release = join(fixture, 'release');
  const dsh = 'plugins/dsh-atelier-board/';
  try {
    for (const path of ['scripts/pack-release.mjs', 'package.json', 'LICENSE', 'docs', 'examples', dsh + 'package.json',
      dsh + 'cordis.patch.yml', dsh + 'assets', dsh + 'lib/client.js']) {
      const target = join(fixture, path);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(path, target, { recursive: true });
    }
    for (const path of ['dist-singlefile/index.html', 'server/dist/mcp-server.mjs', dsh + 'lib/runtime.mjs',
      dsh + 'dist-singlefile/index.html', dsh + 'skills/atelier-board-workflow/SKILL.md', dsh + 'LICENSE',
      'release/atelier-board-harness-plugins/旧副本.zip', 'release/旧文件.zip']) {
      const target = join(fixture, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, '夹具');
    }

    execFileSync(process.execPath, [join(fixture, 'scripts/pack-release.mjs')], { cwd: fixture });
    expect(existsSync(join(release, 'atelier-board-harness-plugins'))).toBe(false);
    const zipNames = ['atelier-board', 'dsh-atelier-board', 'atelier-board-antigravity-plugin',
      'atelier-board-claude-code-plugin', 'atelier-board-codex-plugin'].map(name => name + '-v' + version);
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
      expect(readme).not.toMatch(/npm install|\]\(\.\/docs\//);
      if (name === zipNames[0]) {
        expect(readme).toContain('离线使用，无需构建');
        for (const path of ['docs/harness-setup.md', 'docs/model-adaptation.md', 'docs/SKILL_TEMPLATE.md',
          'examples/claude-desktop/claude_desktop_config.json', 'examples/claude-code/.mcp.json',
          'examples/claude-code-plugin/.mcp.json', 'examples/codex/config.toml']) {
          expect(entries.has(path), path).toBe(true);
          if (path.startsWith('examples/')) expect(entries.get(path)?.toString()).toContain('--no-app-tools');
        }
      } else {
        expect(readme).not.toContain('docs/');
        expect(readme).toMatch(/解压|安装|加载/);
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
