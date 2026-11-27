import { Prisma } from '@prisma/client';

/** Decimales por moneda (ISO 4217). CLP no usa decimales. */
const DECIMALS: Record<string, number> = { CLP: 0, PYG: 0, JPY: 0, COP: 2, USD: 2, EUR: 2, MXN: 2, PEN: 2, BRL: 2, ARS: 2 };

export const currencyDecimals = (currency: string) => DECIMALS[currency] ?? 2;

export function roundMoney(value: Prisma.Decimal, currency: string): Prisma.Decimal {
  return value.toDecimalPlaces(currencyDecimals(currency), Prisma.Decimal.ROUND_HALF_UP);
}

export const money = (value: Prisma.Decimal | number | string) => new Prisma.Decimal(value);

/** Para JSON: number (las cifras de facturación caben sin pérdida en un double hasta 2^53). */
export const toNumber = (value: Prisma.Decimal | null | undefined) => (value == null ? null : Number(value));
