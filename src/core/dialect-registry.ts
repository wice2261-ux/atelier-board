import type { AtelierBoardDocument } from './schema';
import { compileMossLayout } from './moss-compiler';
import { compileRegionalLayout } from './regional-compiler';
import { buildSemanticContext } from './semantic-lens';

/**
 * 方言编译器接口（结构层扩展点）
 * 各方言共享统一画板结构，并按工作流需要编译输出。
 */
export interface LayoutDialectCompiler {
  id: string;
  name: string;
  description: string;
  compile(doc: AtelierBoardDocument): {
    format: 'json' | 'markdown';
    content: string;
    valid: boolean;
    warnings: string[];
  };
}

const registry = new Map<string, LayoutDialectCompiler>();

export function registerDialect(compiler: LayoutDialectCompiler): void {
  registry.set(compiler.id, compiler);
}

export function getDialect(id: string): LayoutDialectCompiler | undefined {
  return registry.get(id);
}

export function listDialects(): LayoutDialectCompiler[] {
  return Array.from(registry.values());
}

registerDialect({
  id: 'moss-json',
  name: 'MOSS-Image JSON 布局',
  description: '编译为 abs_centralized yxyx 单行 JSON，内置 16 倍数与越界校验',
  compile(doc) {
    const res = compileMossLayout(doc);
    return {
      format: 'json',
      content: res.finalSingleLineJson,
      valid: res.valid,
      warnings: res.issues.map((i) => `[${i.level}] ${i.message}`),
    };
  },
});

registerDialect({
  id: 'prompt-atelier-lens',
  name: 'prompt-atelier 语义透镜',
  description: '输出高信噪比 Markdown 上下文（自动适配 Draft 与 Critique 模式）',
  compile(doc) {
    return {
      format: 'markdown',
      content: buildSemanticContext(doc),
      valid: true,
      warnings: [],
    };
  },
});

registerDialect({
  id: 'regional-area',
  name: '通用区域 / ComfyUI Area',
  description: '输出 8 像素对齐区域和归一化坐标，适用于 ComfyUI 区域条件与区域提示词工作流',
  compile(doc) {
    const result = compileRegionalLayout(doc);
    return {
      format: 'json',
      content: result.formattedJson,
      valid: result.valid,
      warnings: result.issues.map(issue => `[${issue.level}] ${issue.message}`),
    };
  },
});
