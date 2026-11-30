/** The seller's exact observed price, plus the rate used to keep wish totals in US cents. */
export interface SellerPrice {
  name: string;
  sku?: string;
  checkedAt: string;
  source: { currency: string; price: number; rate: number; rateDate: string };
  upfrontCents: number;
}

export interface SellerLink {
  url: string;
  price?: SellerPrice;
  photoUrl?: string;
}

export interface SellerLinkPreview extends SellerLink {
  confirmation?: string;
  photoCandidate?: boolean;
}
