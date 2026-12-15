> **Language**: **English** | [简体中文](./i18n-guide.zh-CN.md)

# Atelier Board — Internationalization & Custom Locale Pack Guide

Atelier Board ships with 3 built-in languages (**English `en`**, **Simplified Chinese `zh`**, and **Korean `ko`**) and supports zero-rebuild community language packs via standalone JSON files.

---

## 1. Switching Languages

- **Top bar**: Pick any built-in or imported language from the compact language selector (`中文` / `English` / `한국어`).
- **URL parameter**: Append `?lang=ko`, `?lang=en`, `?lang=zh`, or your custom locale tag (e.g. `?lang=ja`) when opening the board.
- **Automatic detection**: When no URL parameter or saved preference exists, Atelier Board matches your browser/host language (including DeepSeek Harness sidebar locale forwarding) and falls back to English.

---

## 2. Adding Your Own Language (No Build Required)

Anyone can translate Atelier Board into Japanese, French, Spanish, German, or any other language in 3 steps:

1. **Get the English template JSON**:
   - Click the top-bar language selector → **`+ Language Packs…`** → **`Export English Template (.json)`**, **or**
   - Extract `locales/en.json` from `atelier-board-locale-packs-v0.5.1.zip`.
2. **Edit metadata and strings**:
   ```json
   {
     "schemaVersion": "1",
     "locale": "ja",
     "htmlLang": "ja",
     "nativeName": "日本語",
     "englishName": "Japanese",
     "fallback": "en",
     "ui": {
       "boardTitle": "Atelier Board · 構図とレビュー"
     },
     "core": {
       "draftKind.subject": "被写体"
     }
   }
   ```
   - Keep placeholder tokens like `{0}`, `{1}` intact (reordering them to fit your grammar is fully supported).
   - **Partial translations are safe**: Any omitted or empty key automatically falls back to `fallback` (default `en`).
   - File size limit is `512 KiB`; up to 20 custom locale packs can be installed simultaneously.
3. **Import directly in the browser**:
   - Open the top-bar language selector → **`+ Language Packs…`** → **`Import Locale Pack (.json)`**.
   - The new language activates immediately and persists in `localStorage`—no Node.js or rebuild needed.

---

## 3. Optional: Validate & Load on the MCP Server

### Validate a Locale Pack
From the source repo (or inside the extracted `atelier-board-locale-packs-v0.5.1.zip`):

```bash
# In source checkout:
npm run i18n:check -- path/to/ja.json

# Or standalone from the extracted locale-packs ZIP:
node check-locale-pack.mjs path/to/ja.json
```

The checker verifies schema metadata, forbids prototype-pollution keys, checks `{0}` placeholder parity, and reports translation coverage for both `ui` and `core`.

### Use Custom Locale Packs in MCP / DSH Backends
If you also want server-generated semantic briefs (`get_board_state`), ComfyUI `Note` nodes, and server validation errors to use your custom `.json` pack, set the environment variable:

```bash
ATELIER_BOARD_LOCALE_DIR=/path/to/my-locales
```

The server loads regular, non-symlink `.json` files (`<= 512 KiB`, up to 20 files) from that directory on startup and safely ignores invalid files.

---

## 4. Contributing a Built-in Language via PR

1. Add `src/i18n/locales/<locale>.json` with complete `ui` and `core` entries.
2. Register the tag in `BUILTIN_LOCALES` (`src/i18n/schema.ts`) and import it in `src/i18n/registry.ts`.
3. Run `npm run i18n:check` and `npm test` to verify 100% key and placeholder symmetry.
