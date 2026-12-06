import { Decimal } from 'decimal.js';
import mongoose, { type Types } from 'mongoose';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export type MoneyInput = string | number | Decimal | Types.Decimal128 | null | undefined;

/** Coerce any stored/request money value to an exact Decimal. */
export function dec(value: MoneyInput): Decimal {
  if (value === null || value === undefined || value === '') return new Decimal(0);
  if (value instanceof Decimal) return value;
  try {
    return new Decimal(value.toString());
  } catch {
    return new Decimal(0);
  }
}

const MAX_FORMAT_MAGNITUDE = new Decimal('99999999999999999999.99');

function formatFixed2(amount: Decimal): string {
  if (!amount.isFinite() || amount.abs().greaterThan(MAX_FORMAT_MAGNITUDE)) {
    throw new RangeError('Amount exceeds maximum supported magnitude.');
  }
  return amount.toFixed(2);
}

/** Store money as MongoDB Decimal128 with exactly two decimal places. */
export function toDecimal128(value: MoneyInput): Types.Decimal128 {
  return mongoose.Types.Decimal128.fromString(formatFixed2(dec(value)));
}

/** Serialize money the way DRF's DecimalField does: a 2-decimal string. */
export function money(value: MoneyInput): string {
  return formatFixed2(dec(value));
}

/** Numeric form used by endpoints that historically returned floats. */
export function moneyNumber(value: MoneyInput): number {
  return dec(value).toNumber();
}

export function maxMoney(a: MoneyInput, b: MoneyInput): Decimal {
  const left = dec(a);
  const right = dec(b);
  return left.greaterThan(right) ? left : right;
}
