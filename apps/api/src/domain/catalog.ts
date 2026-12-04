import type { Availability, CatalogueDto, Category, Country, Currency, ProductDto } from '@settle/shared';
import type { Queryable } from '../db.js';
import { unitPrice, VAT_BPS } from './pricing.js';

export const LOW_STOCK_THRESHOLD = 3;
export const MAX_LINE_QUANTITY = 99;

export interface ProductRow {
  id: string;
  name: string;
  short_description: string;
  in_stock: number;
  allow_selling_when_out_of_stock: boolean;
  category: Category | null;
  price_gbp_minor: number | null;
  price_eur_minor: number | null;
}

export function priceIn(product: ProductRow, currency: Currency): number | null {
  return currency === 'GBP' ? product.price_gbp_minor : product.price_eur_minor;
}

export function availabilityOf(product: ProductRow, currency: Currency): Availability {
  if (priceIn(product, currency) == null) {
    return product.price_gbp_minor == null && product.price_eur_minor == null ? 'coming_soon' : 'not_sold_in_currency';
  }
  if (product.in_stock > LOW_STOCK_THRESHOLD) return 'in_stock';
  if (product.in_stock > 0) return 'low_stock';
  return product.allow_selling_when_out_of_stock ? 'backorder' : 'out_of_stock';
}

export function toProductDto(product: ProductRow, currency: Currency, country: Country): ProductDto {
  const availability = availabilityOf(product, currency);
  const net = priceIn(product, currency);
  const purchasable = availability === 'in_stock' || availability === 'low_stock' || availability === 'backorder';
  return {
    id: product.id,
    name: product.name,
    shortDescription: product.short_description,
    category: product.category,
    availability,
    maxQuantity: !purchasable
      ? 0
      : product.allow_selling_when_out_of_stock
        ? MAX_LINE_QUANTITY
        : Math.min(product.in_stock, MAX_LINE_QUANTITY),
    stockLeft: availability === 'low_stock' ? product.in_stock : null,
    price: net == null ? null : unitPrice(net, country),
  };
}

export async function listCatalogue(db: Queryable, currency: Currency, country: Country): Promise<CatalogueDto> {
  const { rows } = await db.query<ProductRow>(`SELECT * FROM products ORDER BY category NULLS LAST, name`);
  return {
    currency,
    country,
    vatRateBps: VAT_BPS[country],
    products: sortForShelf(rows.map((p) => toProductDto(p, currency, country))),
  };
}

/**
 * Buyable products first, in catalogue order (by category, then name). Products that can't be
 * bought in this market (sold out, not sold in this currency, coming soon) go last, A–Z.
 * Availability depends on the market, so this can't be done in SQL alone.
 */
export function sortForShelf(products: ProductDto[]): ProductDto[] {
  const buyable = products.filter((p) => p.maxQuantity > 0);
  const unavailable = products.filter((p) => p.maxQuantity === 0).sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
  return [...buyable, ...unavailable];
}
