import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const pluginDir = join(root, 'plugins', 'dsh-atelier-board');
const html = 'dist-singlefile/index.html';

if (!existsSync(join(root, html))) {
  throw new Error('缺少 dist-singlefile/index.html，请先运行 npm run build:singlefile');
}

for (const [source, destination] of [
  [html, html],
  ['docs/SKILL_TEMPLATE.md', 'skills/atelier-board-workflow/SKILL.md'],
  ['docs/SKILL_TEMPLATE.md', 'skills/atelier-board-workflow/SKILL_TEMPLATE.md'],
  ['docs/SKILL_TEMPLATE.zh-CN.md', 'skills/atelier-board-workflow/SKILL_TEMPLATE.zh-CN.md'],
  ['README.md', 'README.md'],
  ['LICENSE', 'LICENSE'],
]) {
  const path = join(pluginDir, destination);
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(join(root, source), path);
}
