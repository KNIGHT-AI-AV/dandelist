import type { Wish } from "../wishes";
import { TIER_RANK } from "../words";

/** Highest wanted tier first; ties retain the person's own list order. */
export function mostWantedPhoto(wishes:readonly Wish[]):string|undefined{
  return [...wishes].sort((a,b)=>TIER_RANK[a.tier]-TIER_RANK[b.tier]).find(w=>w.details.agent?.imageUrl)?.details.agent?.imageUrl;
}

