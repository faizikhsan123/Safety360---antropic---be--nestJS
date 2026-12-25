import type { STOCK_STATUSES } from './ppe.constants';

export type StockStatus = (typeof STOCK_STATUSES)[number];

/** `PpeStockService::status`: a balance of zero or less is out of stock (negative only through an explained over-issue). */
export function stockStatus(balance: number, minimum: number): StockStatus {
  return balance <= 0 ? 'Out of stock' : balance < minimum ? 'Below minimum' : 'OK';
}

/** PHP `addcslashes($term, '%_\\')`: LIKE wildcards typed by the user are literal characters. */
export const escapeLike = (term: string): string => term.replace(/[\\%_]/g, (c) => `\\${c}`);
