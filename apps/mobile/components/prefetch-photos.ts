import { Image } from "expo-image";
import { useEffect } from "react";
import type { Wish } from "../lib/wishes";

/**
 * Every saved wish's photo, fetched into memory and disk as soon as the list arrives (owner, 2026-12-02: photos
 * appeared late, one card at a time, as the list scrolled). A photo that fails here simply loads, or not, where it shows.
 */
export function usePrefetchPhotos(wishes: Pick<Wish, "details">[]) {
  const key = wishes.map((w) => w.details.agent?.imageUrl ?? "").join("|");
  useEffect(() => {
    const urls = [...new Set(key.split("|").filter((u) => /^https:\/\//.test(u)))];
    if (urls.length) void Image.prefetch(urls, { cachePolicy: "memory-disk" }).catch(() => false);
  }, [key]);
}
