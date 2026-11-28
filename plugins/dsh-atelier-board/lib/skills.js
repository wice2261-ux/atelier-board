import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const PROVIDER = 'atelier-board';

function readSkills(skillsDir) {
  if (!existsSync(skillsDir)) return [];
  return readdirSync(skillsDir, { withFileTypes: true }).flatMap(entry => {
    if (!entry.isDirectory()) return [];
    const dir = join(skillsDir, entry.name);
    const file = join(dir, 'SKILL.md');
    if (!existsSync(file)) return [];
    const text = readFileSync(file, 'utf8');
    const header = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
    if (!header) return [];
    // 随包模板的名称与说明均为 YAML 单行标量。
    const field = key => header[1].match(new RegExp(`^${key}:[ \\t]*(.+)$`, 'm'))?.[1]
      ?.trim().replace(/^(["'])(.*)\1$/, '$2');
    const name = field('name');
    const description = field('description');
    if (!name || !description) return [];
    return [{
      summary: {
        name, description, path: file,
        invocation: { modelInvocable: true, userInvocable: true },
        source: 'bundled', provider: PROVIDER,
        resourceBase: { kind: 'directory', path: dir },
      },
      locator: dir,
      content: text.slice(header[0].length),
    }];
  });
}

export function createSkillProvider(skillsDir) {
  return {
    name: PROVIDER,
    async list() {
      return readSkills(skillsDir).map(({ summary, locator }) => ({ ...summary, locator, rank: 600 }));
    },
    async get({ name, locator }) {
      const skill = readSkills(skillsDir).find(entry => entry.summary.name === name && entry.locator === locator);
      return skill && { ...skill.summary, content: skill.content };
    },
  };
}
