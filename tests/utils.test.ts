import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Request } from 'express';
import {
  addDaysIso,
  dateOnly,
  daysInMonth,
  formatDdMmYyyy,
  formatDayLabel,
  formatMonthLabel,
  isValidDateOnly,
  parseDateOnly,
} from '../src/utils/dates.js';
import { dec, maxMoney, money, moneyNumber, toDecimal128 } from '../src/utils/money.js';
import { pageParams, pageUrl } from '../src/utils/pagination.js';
import { escapeRegex, isPlainObject, sanitizeJson, slugifyFilename } from '../src/utils/strings.js';

describe('money utilities', () => {
  it('coerces inputs and formats 2-decimal strings with half-up rounding', () => {
    assert.equal(money(null), '0.00');
    assert.equal(money(''), '0.00');
    assert.equal(money('123.455'), '123.46');
    assert.equal(moneyNumber('99.50'), 99.5);
    assert.equal(maxMoney('10.50', '20.25').toFixed(2), '20.25');
    assert.equal(dec('invalid').toFixed(2), '0.00');
    assert.equal(toDecimal128('42.1').toString(), '42.10');
  });

  it('rejects non-finite or oversized amounts', () => {
    assert.throws(() => money(Infinity), RangeError);
    assert.throws(() => money('100000000000000000000.00'), RangeError);
  });
});

describe('date utilities', () => {
  it('validates calendar dates including leap years', () => {
    assert.equal(isValidDateOnly('2024-02-29'), true);
    assert.equal(isValidDateOnly('2025-02-29'), false);
    assert.equal(isValidDateOnly('2025-13-01'), false);
    assert.equal(isValidDateOnly('06-12-2026'), false);
  });

  it('parses UTC midnight dates and formats labels', () => {
    const parsed = parseDateOnly('2026-12-06');
    assert.equal(parsed.toISOString(), '2026-12-06T00:00:00.000Z');
    assert.equal(dateOnly(parsed), '2026-12-06');
    assert.equal(addDaysIso('2026-12-30', 3), '2027-01-02');
    assert.equal(daysInMonth(2024, 2), 29);
    assert.equal(formatDayLabel(2026, 12, 6), '06 Dec');
    assert.equal(formatMonthLabel(2026, 12), 'Dec 2026');
    assert.equal(formatDdMmYyyy('2026-12-06'), '06-12-2026');
    assert.equal(formatDdMmYyyy(null), '—');
  });
});

describe('string and pagination utilities', () => {
  it('escapes regex metacharacters and slugifies filenames', () => {
    assert.equal(escapeRegex('a.b+(c)?'), 'a\\.b\\+\\(c\\)\\?');
    assert.equal(slugifyFilename('  GJ 01 / AB 1234!  '), 'GJ_01_AB_1234');
    assert.equal(slugifyFilename('***', 'fallback'), 'fallback');
  });

  it('strips prototype-pollution keys recursively without mutating valid keys', () => {
    const dirty = JSON.parse(
      '{"name":"Alice","__proto__":{"admin":true},"nested":{"constructor":"bad","ok":1}}',
    );
    const clean = sanitizeJson(dirty) as Record<string, unknown>;
    assert.equal(isPlainObject(clean), true);
    assert.equal(Object.hasOwn(clean, '__proto__'), false);
    assert.equal(({} as { admin?: boolean }).admin, undefined);
    assert.deepEqual(clean, { name: 'Alice', nested: { ok: 1 } });
  });

  it('calculates page offsets and page URLs', () => {
    assert.deepEqual(pageParams(3, 20), { page: 3, pageSize: 20, skip: 40, limit: 20 });
    const req = {
      protocol: 'https',
      originalUrl: '/api/customers?category=insurance&page=1',
      get: (name: string) => (name.toLowerCase() === 'host' ? 'api.example.com' : undefined),
    } as unknown as Request;
    assert.equal(
      pageUrl(req, 2),
      'https://api.example.com/api/customers?category=insurance&page=2',
    );
  });
});
