import type { SellerLink } from "@dandelist/catalogue";

export const NO_PRICE_YET = "No price yet";

export function sellerAmount(price: NonNullable<SellerLink["price"]>): string {
  return price.source.price.toLocaleString("en-US", { maximumFractionDigits: 3 }) + " " + price.source.currency;
}

export function sellerCheckDate(price: NonNullable<SellerLink["price"]>): string {
  return "Checked on " + price.checkedAt.slice(0, 10);
}
