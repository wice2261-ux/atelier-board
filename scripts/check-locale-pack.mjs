#!/usr/bin/env node
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_BYTES = 512 * 1024;
const LOCALE_TAG_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i;
const BUILTIN_TAGS = new Set(['en', 'zh', 'ko']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoLocalesDir = resolve(scriptDir, '..', 'src', 'i18n', 'locales');
const bundleLocalesDir = resolve(scriptDir, 'locales');
const localesDir = existsSync(join(repoLocalesDir, 'en.json')) ? repoLocalesDir : bundleLocalesDir;

function isValidLocaleTag(value) {
  if (typeof value !== 'string') return false;
  const tag = value.trim().toLowerCase();
  if (!LOCALE_TAG_RE.test(tag)) return false;
  try {
    Intl.getCanonicalLocales(tag);
    return true;
  } catch {
    return false;
  }
}

function loadJson(filePath) {
  const linkInfo = lstatSync(filePath);
  if (!linkInfo.isFile()) throw new Error(`Not a regular file: ${filePath}`);
  const fd = openSync(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Not a regular file: ${filePath}`);
    if (stat.size > MAX_BYTES) throw new Error(`File exceeds 512 KiB (${stat.size} bytes): ${filePath}`);
    const buffer = Buffer.allocUnsafe(MAX_BYTES + 1);
    let total = 0;
    while (total < buffer.length) {
      const bytesRead = readSync(fd, buffer, total, buffer.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > MAX_BYTES) throw new Error(`File exceeds 512 KiB: ${filePath}`);
    return JSON.parse(buffer.subarray(0, total).toString('utf8'));
  } finally {
    closeSync(fd);
  }
}

function placeholdersOf(text) {
  return (text.match(/\{\d+\}/g) ?? []).sort().join(',');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function checkSection(sectionName, candidate, reference, strictBuiltin) {
  const errors = [];
  const warnings = [];
  if (candidate === undefined) {
    if (strictBuiltin || sectionName === 'ui') {
      errors.push(`Missing required "${sectionName}" object.`);
    } else {
      warnings.push(`Omitted "${sectionName}" section (${Object.keys(reference).length} entries will fall back to English).`);
    }
    return { errors, warnings, translated: 0, total: Object.keys(reference).length };
  }
  if (!isPlainObject(candidate)) {
    errors.push(`"${sectionName}" must be a plain JSON object.`);
    return { errors, warnings, translated: 0, total: Object.keys(reference).length };
  }
  for (const key of Object.keys(candidate)) {
    if (FORBIDDEN_KEYS.has(key)) {
      errors.push(`Forbidden key "${sectionName}.${key}".`);
      continue;
    }
    const value = candidate[key];
    if (typeof value !== 'string') {
      errors.push(`"${sectionName}.${key}" must be a string.`);
      continue;
    }
    if (value.length > 4000) {
      errors.push(`"${sectionName}.${key}" exceeds 4000 characters.`);
      continue;
    }
    if (!Object.hasOwn(reference, key)) {
      if (strictBuiltin) errors.push(`Unexpected extra key "${sectionName}.${key}" in built-in locale pack.`);
      else warnings.push(`Unknown extra key "${sectionName}.${key}" will be ignored.`);
      continue;
    }
    if (!value.trim()) {
      if (strictBuiltin) errors.push(`Empty translation for "${sectionName}.${key}".`);
      else warnings.push(`Empty translation for "${sectionName}.${key}" (falls back to English).`);
      continue;
    }
    if (placeholdersOf(value) !== placeholdersOf(reference[key])) {
      errors.push(`Placeholder mismatch at "${sectionName}.${key}": expected [${placeholdersOf(reference[key])}], got [${placeholdersOf(value)}].`);
    }
  }
  let translated = 0;
  for (const key of Object.keys(reference)) {
    if (Object.hasOwn(candidate, key) && typeof candidate[key] === 'string' && candidate[key].trim()) {
      translated++;
    } else if (strictBuiltin) {
      errors.push(`Missing key "${sectionName}.${key}" in built-in locale pack.`);
    } else {
      warnings.push(`Missing "${sectionName}.${key}" (falls back to English).`);
    }
  }
  return { errors, warnings, translated, total: Object.keys(reference).length };
}

function validateFile(filePath, reference, strictBuiltin) {
  const pack = loadJson(filePath);
  const errors = [];
  if (!isPlainObject(pack)) throw new Error(`Locale pack must be a JSON object: ${filePath}`);
  if (pack.schemaVersion !== '1') errors.push(`schemaVersion must be "1" (got ${JSON.stringify(pack.schemaVersion)}).`);
  if (!isValidLocaleTag(pack.locale)) {
    errors.push(`Invalid locale tag: ${JSON.stringify(pack.locale)}.`);
  } else if (!strictBuiltin && BUILTIN_TAGS.has(pack.locale.trim().toLowerCase())) {
    errors.push(`Cannot use built-in locale tag "${pack.locale}". Change "locale" (and htmlLang/nativeName/englishName) to your target language tag.`);
  }
  for (const field of ['htmlLang', 'nativeName', 'englishName']) {
    if (typeof pack[field] !== 'string' || !pack[field].trim() || pack[field].length > 64) {
      errors.push(`"${field}" must be a non-empty string of at most 64 characters.`);
    }
  }
  if (typeof pack.htmlLang === 'string' && pack.htmlLang.trim() && !isValidLocaleTag(pack.htmlLang)) {
    errors.push(`Invalid htmlLang tag: ${JSON.stringify(pack.htmlLang)}.`);
  }
  if (pack.fallback !== undefined) {
    if (!isValidLocaleTag(pack.fallback)) {
      errors.push(`Invalid fallback locale tag: ${JSON.stringify(pack.fallback)}.`);
    } else if (typeof pack.locale === 'string' && pack.fallback.trim().toLowerCase() === pack.locale.trim().toLowerCase()) {
      errors.push(`fallback cannot equal locale ("${pack.locale}").`);
    }
  }
  const ui = checkSection('ui', pack.ui, reference.ui, strictBuiltin);
  const core = checkSection('core', pack.core, reference.core, strictBuiltin);
  errors.push(...ui.errors, ...core.errors);
  const warnings = [...ui.warnings, ...core.warnings];
  return { pack, errors, warnings, ui, core };
}

const referencePath = join(localesDir, 'en.json');
if (!existsSync(referencePath)) {
  console.error(`Cannot find reference en.json at ${referencePath}`);
  process.exit(1);
}
const reference = loadJson(referencePath);
const args = process.argv.slice(2);
const targets = args.length
  ? args.map(file => ({ path: resolve(file), strict: false }))
  : ['en.json', 'zh.json', 'ko.json'].map(name => ({ path: join(localesDir, name), strict: true }));

let failed = false;
for (const { path, strict } of targets) {
  try {
    const result = validateFile(path, reference, strict);
    const label = `${result.pack.locale ?? '?'} (${path})`;
    if (result.errors.length) {
      failed = true;
      console.error(`[FAIL] ${label}`);
      for (const message of result.errors) console.error(`  - ERROR: ${message}`);
    } else {
      console.log(`[PASS] ${label} — UI ${result.ui.translated}/${result.ui.total}, Core ${result.core.translated}/${result.core.total}${result.warnings.length ? ` (${result.warnings.length} warning(s))` : ''}`);
      if (!strict && result.warnings.length) {
        for (const warning of result.warnings.slice(0, 10)) console.log(`  - WARN: ${warning}`);
        if (result.warnings.length > 10) console.log(`  - ... (+${result.warnings.length - 10} more warnings)`);
      }
    }
  } catch (error) {
    failed = true;
    console.error(`[FAIL] ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (failed) process.exit(1);
