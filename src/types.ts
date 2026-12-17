import type { PlatformId } from "./urls";

export type ConversionStatus =
  | "success"
  | "already_affiliate"
  | "unavailable"
  | "unsupported"
  | "not_configured"
  | "not_found"
  | "invalid"
  | "error";

export interface ProductInfo {
  title: string | null;
  price: number | null;
  originalPrice: number | null;
  discountPercent: number | null;
  currency: string;
  imageUrl: string | null;
  shopName: string | null;
}

export interface ConversionOutcome {
  id: number | null;
  ok: boolean;
  status: ConversionStatus;
  platform: PlatformId | "unknown";
  message: string;
  errorCode: string | null;
  inputUrl: string;
  resolvedUrl: string | null;
  affiliateUrl: string | null;
  product: ProductInfo | null;
  productId: string | null;
  canonicalKey: string | null;
  reused: boolean;
  dedupedFrom: number | null;
  latencyMs: number;
}
