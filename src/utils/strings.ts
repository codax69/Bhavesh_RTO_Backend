export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function slugifyFilename(value: string, fallback = 'receipt'): string {
  const slug = String(value || '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (slug || fallback).slice(0, 80);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Recursively remove prototype-pollution keys from JSON input. */
export function sanitizeJson<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJson(item)) as T;
  }
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (UNSAFE_KEYS.has(key)) continue;
      result[key] = sanitizeJson(item);
    }
    return result as T;
  }
  return value;
}
