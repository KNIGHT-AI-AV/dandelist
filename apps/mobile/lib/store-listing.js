const LISTING_HOST = {
  ios: /^https:\/\/apps\.apple\.com\/[^\s"'<>\\]+$/i,
  android: /^https:\/\/play\.google\.com\/[^\s"'<>\\]+$/i,
};
const APP_STORE_PATH = /^\/([a-z]{2}\/)?app\/([^/]+\/)?id6827360772\/?$/i;

/** @param {"ios" | "android"} platform
  * @param {unknown} value
  */
function isStoreListing(platform, value) {
  if (typeof value !== "string" || !LISTING_HOST[platform].test(value.trim())) return false;
  const url = new URL(value.trim());
  if (platform === "ios") return APP_STORE_PATH.test(url.pathname);
  const ids = url.searchParams.getAll("id");
  return url.pathname === "/store/apps/details" && ids.length === 1 && ids[0] === "com.knightaiav.dandelist";
}

exports.isStoreListing = isStoreListing;
