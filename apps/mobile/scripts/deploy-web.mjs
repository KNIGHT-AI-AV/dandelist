/**
 * Builds the web app against the live API and publishes it to Cloudflare Pages (project "dandelist",
 * served at https://dandelist.knightaiav.com). Needs a wrangler login with Pages access.
 * --build-only prepares the same dist artifact and stops before the upload.
 */
import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { validateUpdateFeed } from "./validate-update-feed.mjs";

const args = process.argv.slice(2);
if (args.some((arg) => arg !== "--build-only")) throw new Error("Only --build-only is supported");
const buildOnly = args.includes("--build-only");

// The commit this bundle is built from. The app compares it with web.version in latest.json and offers a reload when
// they differ (lib/update-core.ts). Edits not yet committed get the time on the end, so they read as new too.
function webVersion() {
  const git = (...args) => execFileSync("git", args, { cwd: new URL("..", import.meta.url), encoding: "utf8" }).trim();
  const head = git("rev-parse", "HEAD");
  return git("status", "--porcelain", "--untracked-files=no") ? `${head}-dirty-${Date.now().toString(36)}` : head;
}
const env = {
  ...process.env,
  EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL ?? "https://api.dandelist.knightaiav.com",
  EXPO_PUBLIC_WEB_VERSION: process.env.EXPO_PUBLIC_WEB_VERSION || webVersion(),
};
const run = (cmd) => execSync(cmd, { stdio: "inherit", env, cwd: new URL("..", import.meta.url) });
validateUpdateFeed(JSON.parse(readFileSync(new URL("../public/latest.json", import.meta.url), "utf8")));
run("npx expo export --platform web --clear");
// The same script-free store pages as export:web; Cloudflare Pages serves these files before SPA fallback, so they must
// say what the in-app pages say: the membership wording once the live API reports membership on, else the published text.
async function liveFeatures() {
  try {
    const res = await fetch(`${env.EXPO_PUBLIC_API_URL}/config/features`, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
const { membershipLive } = createRequire(import.meta.url)("./export-legal.cjs");
env.DANDELIST_LEGAL_MEMBERSHIP = membershipLive(await liveFeatures()) ? "1" : "";
console.log(`Legal pages: ${env.DANDELIST_LEGAL_MEMBERSHIP ? "membership" : "published"} text`);
run("node scripts/export-legal.cjs");

// What is newest, for every client (lib/update-core.ts): public/latest.json, which the export copies into dist, with
// this bundle's version added. Stop rather than publish a file the apps can't read.
const latestFile = new URL("../dist/latest.json", import.meta.url);
const latest = JSON.parse(readFileSync(latestFile, "utf8"));
validateUpdateFeed(latest);
latest.web = { version: env.EXPO_PUBLIC_WEB_VERSION };
writeFileSync(latestFile, `${JSON.stringify(latest, null, 2)}\n`);

// Paint the page in the person's theme before any script loads, so the first frame is never a white flash.
const BG = { emerald: "#03140D", bordeaux: "#14060A", noir: "#0A0A0B", ivory: "#F5F0E6", delina: "#F6E3E7", sapphire: "#050A18" };
const first = `<meta name="theme-color" content="${BG.emerald}"><style>html,body{background:${BG.emerald}}</style><script>try{var b=${JSON.stringify(BG)}[localStorage.getItem("dandelist.theme")];if(b){document.documentElement.style.background=b;document.querySelector('meta[name=theme-color]').content=b}}catch(e){}</script>`;
// The app icon for "Add to Home Screen" on iPhone.
copyFileSync(new URL("../assets/apple-touch-icon.png", import.meta.url), new URL("../dist/apple-touch-icon.png", import.meta.url));
const touch = `<link rel="apple-touch-icon" href="/apple-touch-icon.png">`;
// What search results and link previews show (passed aitextclean.com, 2026-10-29).
const SUMMARY = "Save wishes, estimate prices or enter your own, and see how running costs affect what you can afford. Free on the web.";
const description = `<meta name="description" content="${SUMMARY}">`;
// The card a shared link opens into: the glass D at 1200x630 (public/og.jpg, which the export copies to the root).
const SITE = "https://dandelist.knightaiav.com";
const card =
  [
    ["og:type", "website"],
    ["og:site_name", "Dandelist"],
    ["og:title", "Dandelist"],
    ["og:description", SUMMARY],
    ["og:url", `${SITE}/`],
    ["og:image", `${SITE}/og.jpg`],
    ["og:image:width", "1200"],
    ["og:image:height", "630"],
    ["og:image:alt", "Dandelist"],
  ]
    .map(([property, content]) => `<meta property="${property}" content="${content}">`)
    .join("") + `<meta name="twitter:card" content="summary_large_image">`;
// Open the API's connections while the bundle loads (Lighthouse: about 410 ms on a phone). Fetches use the anonymous
// CORS pool and photos the plain one, so both get a preconnect.
const api = env.EXPO_PUBLIC_API_URL;
const preconnect = `<link rel="preconnect" href="${api}" crossorigin><link rel="preconnect" href="${api}">`;
const index = new URL("../dist/index.html", import.meta.url);
writeFileSync(index, readFileSync(index, "utf8").replace("<head>", `<head>${first}${touch}${description}${card}${preconnect}`));
// A real robots file: without one, /robots.txt answered with the app's page.
writeFileSync(new URL("../dist/robots.txt", import.meta.url), "User-agent: *\nAllow: /\n");
// Files under these paths are named by their content hash, so browsers may keep them for a year. Any file without a
// hash there would be cached stale for that long, so stop instead.
const HASHED = /[.-][0-9a-f]{32}(@\dx)?\.[A-Za-z0-9]+$/;
const IMMUTABLE = ["assets", "_expo/static"];
for (const dir of IMMUTABLE) {
  const loose = readdirSync(new URL(`../dist/${dir}`, import.meta.url), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !HASHED.test(e.name))
    .map((e) => e.name);
  if (loose.length) throw new Error(`dist/${dir} has files without a content hash: ${loose.slice(0, 5).join(", ")}`);
}
writeFileSync(
  new URL("../dist/_headers", import.meta.url),
  IMMUTABLE.map((dir) => `/${dir}/*\n  Cache-Control: public, max-age=31536000, immutable\n`).join("") +
    // Every app asks for this on each launch: never from a cache without checking.
    "/latest.json\n  Cache-Control: no-cache\n" +
    // The film page streams HLS (Pages answers no byte ranges, which Safari needs for an MP4): give the playlist and its
    // segments their media types. The segments are .m2ts, not .ts, because the app's typecheck reads every .ts file.
    "/film/hls/film.m3u8\n  Content-Type: application/vnd.apple.mpegurl\n" +
    "/film/hls/film-*\n  Content-Type: video/mp2t\n" +
    // Only Dandelist's own pages may show it in a frame, so no other site can lay its sign-in or delete buttons under a
    // decoy (both headers: browsers that ignore frame-ancestors read X-Frame-Options). The host is HTTPS only, so
    // browsers are told to skip plain HTTP for a year; this host alone, not knightaiav.com's other names.
    "/*\n  Content-Security-Policy: frame-ancestors 'self'\n  X-Frame-Options: SAMEORIGIN\n  Strict-Transport-Security: max-age=31536000\n",
);
if (buildOnly) {
  console.log(`Web artifact prepared in apps/mobile/dist at ${env.EXPO_PUBLIC_WEB_VERSION}; no upload performed.`);
} else {
  run("npx -y wrangler@4.149.0 pages deploy dist --project-name dandelist --branch main --commit-dirty=true");
}
