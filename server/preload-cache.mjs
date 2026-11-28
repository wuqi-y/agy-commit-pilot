import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWriteJson } from './prompt-store.mjs';

const CSS_VAR_NAME_RE = /^--[a-zA-Z0-9-]+$/;
const UNSAFE_CSS_VALUE_RE = /[<>;"'{}]/;
const MAX_CSS_VAR_COUNT = 64;
const MAX_CSS_VAR_VALUE_LEN = 160;
const MAX_INLINE_HISTORY = 40;

export function sanitizeCssVariables(vars) {
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) {
    return {};
  }
  const clean = {};
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(vars)) {
    if (count >= MAX_CSS_VAR_COUNT) break;
    const key = String(rawKey || '').trim();
    if (!CSS_VAR_NAME_RE.test(key)) continue;
    const val = String(rawValue ?? '').trim();
    if (!val || val.length > MAX_CSS_VAR_VALUE_LEN) continue;
    if (UNSAFE_CSS_VALUE_RE.test(val) || /<\/style/i.test(val)) continue;
    clean[key] = val;
    count++;
  }
  return clean;
}

function normalizeThemeMode(theme) {
  return theme === 'dark' || theme === 'light' ? theme : '';
}

function stableVarsEqual(a, b) {
  const keysA = Object.keys(a || {});
  const keysB = Object.keys(b || {});
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

function normalizeThemeSource(source) {
  return source === 'mcp-app' || source === 'sidecar' ? source : '';
}

export function loadHostTheme(dataDir) {
  if (!dataDir) return null;
  const filePath = join(dataDir, 'host-theme.json');
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const theme = normalizeThemeMode(parsed.theme);
    const variables = sanitizeCssVariables(parsed.variables);
    if (!theme && Object.keys(variables).length === 0) return null;
    return {
      theme,
      variables,
      source: normalizeThemeSource(parsed.source),
      updatedAt: Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0
    };
  } catch {
    return null;
  }
}

export function saveHostTheme(dataDir, { theme, variables, source } = {}) {
  if (!dataDir) return null;
  const cleanTheme = normalizeThemeMode(theme);
  const cleanVars = sanitizeCssVariables(variables);
  const cleanSource = normalizeThemeSource(source);
  if (!cleanTheme && Object.keys(cleanVars).length === 0) {
    return loadHostTheme(dataDir);
  }
  const existing = loadHostTheme(dataDir);
  if (
    cleanSource === 'sidecar' &&
    existing?.source === 'mcp-app' &&
    (!cleanTheme || existing.theme === cleanTheme) &&
    Object.keys(existing.variables || {}).length > 0
  ) {
    return existing;
  }
  const next = {
    theme: cleanTheme || existing?.theme || '',
    variables: Object.keys(cleanVars).length > 0 ? cleanVars : existing?.variables || {},
    source: cleanSource || existing?.source || '',
    updatedAt: Date.now()
  };
  if (
    existing &&
    existing.theme === next.theme &&
    existing.source === next.source &&
    stableVarsEqual(existing.variables, next.variables)
  ) {
    return existing;
  }
  try {
    atomicWriteJson(join(dataDir, 'host-theme.json'), next);
  } catch {
    // Ignore theme persistence failure.
  }
  return next;
}

export function loadBootstrapCache(dataDir) {
  if (!dataDir) return null;
  const filePath = join(dataDir, 'bootstrap-cache.json');
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (!Array.isArray(parsed.presets)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveBootstrapCache(dataDir, payload) {
  if (!dataDir || !payload || typeof payload !== 'object') return null;
  const compactConfig =
    payload.config && typeof payload.config === 'object'
      ? {
          ...payload.config,
          history: Array.isArray(payload.config.history)
            ? payload.config.history.slice(0, MAX_INLINE_HISTORY)
            : []
        }
      : payload.config;

  const compact = {
    version: payload.version,
    config: compactConfig,
    presets: payload.presets,
    projects: Array.isArray(payload.projects) ? payload.projects : [],
    repos: Array.isArray(payload.repos) ? payload.repos : [],
    activeRepo: payload.activeRepo || null,
    repoState: payload.repoState || null,
    repoError: null,
    engineAvailability: payload.engineAvailability || null,
    updateInfo: payload.updateInfo || null,
    savedAt: Date.now()
  };

  try {
    atomicWriteJson(join(dataDir, 'bootstrap-cache.json'), compact);
  } catch {
    // Ignore bootstrap cache write failure.
  }
  return compact;
}

export function serializeInlineJson(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function injectPreloadIntoHtml(rawHtml, { hostTheme = null, bootstrapPayload = null } = {}) {
  let html = String(rawHtml || '');
  const theme = normalizeThemeMode(hostTheme?.theme);
  const variables = sanitizeCssVariables(hostTheme?.variables);

  if (theme) {
    const bg =
      variables['--color-background-primary'] ||
      (theme === 'dark' ? '#111215' : '#ffffff');
    const htmlTagMatch = html.match(/<html\b([^>]*)>/i);
    if (htmlTagMatch) {
      let attrs = htmlTagMatch[1] || '';
      attrs = attrs.replace(/\s+data-theme=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
      attrs = attrs.replace(/\s+style=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
      const updatedTag = `<html${attrs} data-theme="${theme}" style="color-scheme:${theme};background:${bg}">`;
      html =
        html.slice(0, htmlTagMatch.index) +
        updatedTag +
        html.slice(htmlTagMatch.index + htmlTagMatch[0].length);
    }
  }

  const headChunks = [];
  const varEntries = Object.entries(variables);
  if (varEntries.length > 0) {
    const cssDecls = varEntries.map(([k, v]) => `${k}:${v}`).join(';');
    headChunks.push(`<style id="cp-preload-theme">:root{${cssDecls}}</style>`);
  }
  if (bootstrapPayload && typeof bootstrapPayload === 'object') {
    headChunks.push(
      `<script id="cp-preload-bootstrap">window.__CP_INITIAL_BOOTSTRAP__=${serializeInlineJson(bootstrapPayload)};</script>`
    );
  }

  if (headChunks.length > 0) {
    const injection = headChunks.join('');
    const headOpenMatch = html.match(/<head\b[^>]*>/i);
    if (headOpenMatch) {
      const insertAt = headOpenMatch.index + headOpenMatch[0].length;
      html = html.slice(0, insertAt) + injection + html.slice(insertAt);
    } else {
      const headCloseIdx = html.toLowerCase().lastIndexOf('</head>');
      if (headCloseIdx >= 0) {
        html = html.slice(0, headCloseIdx) + injection + html.slice(headCloseIdx);
      } else {
        html = injection + html;
      }
    }
  }

  return html;
}
