import { isStoreListing } from "../lib/store-listing.js";

export function validateUpdateFeed(latest) {
  for (const os of ["ios", "android"]) {
    const { build, url, store } = latest?.[os] ?? {};
    if (!Number.isInteger(build) || build < 1 || typeof url !== "string" || (url !== "" && !url.startsWith("https://"))) {
      throw new Error(`public/latest.json: ${os} needs a whole build number and an https url ("" never asks)`);
    }
    if (store != null && (!Number.isSafeInteger(store.build) || store.build < 1 || !isStoreListing(os, store.url))) {
      throw new Error(`public/latest.json: ${os}.store needs a whole build number and the official Dandelist listing`);
    }
  }
}
