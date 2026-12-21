/**
 * Default IAP product catalog for App Store + Google Play.
 * Env JSON (APPLE_IAP_PRODUCT_CATALOG_JSON / GOOGLE_PLAY_PRODUCT_CATALOG_JSON)
 * merges on top of these defaults.
 */
import {
  SONG_PRICE_TIERS_CENTS,
  songPurchaseProductIdForTier,
} from './song-price-tiers';

export type IapCatalogEntry = {
  type:
    | 'credits'
    | 'song_plays'
    | 'tip'
    | 'pro_networx_subscription'
    | 'pro_radio_subscription'
    | 'pro_bundle_subscription'
    | 'song_purchase'
    | 'refinery_submission';
  amountCents: number;
  credits?: number;
  plays?: number;
};

/**
 * One consumable per price tier, reused across every song at that price.
 * They must be consumables: a non-consumable could only ever be bought once
 * per account, which would block buying a second song at the same price.
 * Ownership lives server-side in `song_purchases`.
 */
const SONG_PURCHASE_CATALOG: Record<string, IapCatalogEntry> =
  Object.fromEntries(
    SONG_PRICE_TIERS_CENTS.map((cents) => [
      songPurchaseProductIdForTier(cents),
      { type: 'song_purchase' as const, amountCents: cents },
    ]),
  );

export const DEFAULT_IAP_PRODUCT_CATALOG: Record<string, IapCatalogEntry> = {
  ...SONG_PURCHASE_CATALOG,
  nwx_credits_10: { type: 'credits', amountCents: 999, credits: 10 },
  nwx_credits_25: { type: 'credits', amountCents: 1999, credits: 25 },
  nwx_credits_50: { type: 'credits', amountCents: 3499, credits: 50 },
  nwx_credits_100: { type: 'credits', amountCents: 5999, credits: 100 },
  nwx_song_plays_1: { type: 'song_plays', amountCents: 199, plays: 1 },
  nwx_song_plays_3: { type: 'song_plays', amountCents: 499, plays: 3 },
  nwx_song_plays_5: { type: 'song_plays', amountCents: 999, plays: 5 },
  nwx_song_plays_10: { type: 'song_plays', amountCents: 1799, plays: 10 },
  nwx_song_plays_25: { type: 'song_plays', amountCents: 3999, plays: 25 },
  nwx_song_plays_50: { type: 'song_plays', amountCents: 7599, plays: 50 },
  nwx_song_plays_100: { type: 'song_plays', amountCents: 15000, plays: 100 },
  nwx_tip_199: { type: 'tip', amountCents: 199 },
  nwx_tip_499: { type: 'tip', amountCents: 499 },
  nwx_tip_999: { type: 'tip', amountCents: 999 },
  nwx_tip_2499: { type: 'tip', amountCents: 2499 },
  nwx_pro_networx_monthly: {
    type: 'pro_networx_subscription',
    amountCents: 999,
  },
  nwx_pro_radio_monthly: {
    type: 'pro_radio_subscription',
    amountCents: 499,
  },
  /** Pro-Radio + Pro-Networx together — saves vs buying both solo. */
  nwx_pro_bundle_monthly: {
    type: 'pro_bundle_subscription',
    amountCents: 1299,
  },
  /** One consumable per song submission to The Refinery ($12.99). */
  nwx_refinery_submission: {
    type: 'refinery_submission',
    amountCents: 1299,
  },
};

export const PRO_NETWORX_MONTHLY_PRODUCT_ID = 'nwx_pro_networx_monthly';
export const PRO_RADIO_MONTHLY_PRODUCT_ID = 'nwx_pro_radio_monthly';
export const PRO_BUNDLE_MONTHLY_PRODUCT_ID = 'nwx_pro_bundle_monthly';
export const REFINERY_SUBMISSION_PRODUCT_ID = 'nwx_refinery_submission';

export const TIP_PRODUCT_IDS_BY_CENTS: Record<number, string> = {
  199: 'nwx_tip_199',
  499: 'nwx_tip_499',
  999: 'nwx_tip_999',
  2499: 'nwx_tip_2499',
};
