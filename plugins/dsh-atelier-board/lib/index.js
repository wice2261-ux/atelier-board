import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDshRuntime } from './runtime.mjs';
import { createSkillProvider } from './skills.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASE = '/atelier-board';

export const name = 'atelier-board';
export const inject = ['webServer', 'skills', 'tools'];

export function apply(ctx, config = {}) {
  const runtime = createDshRuntime({
    htmlPath: join(ROOT, 'dist-singlefile', 'index.html'),
    dataDir: config.dataDir,
    prefix: BASE,
  });
  ctx.effect(() => () => runtime.close());
  ctx.effect(() => ctx.skills.registerProvider(() => createSkillProvider(join(ROOT, 'skills'))));
  for (const tool of runtime.tools) {
    const dispose = ctx.tools.register(tool);
    if (typeof dispose === 'function') ctx.effect(() => dispose);
  }
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: BASE, handler: runtime.bridge.handler }));
}
