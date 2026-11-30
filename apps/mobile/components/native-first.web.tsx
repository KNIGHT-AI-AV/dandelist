import { useEffect, useState, type CSSProperties } from "react";
import { fonts, space, usePalette } from "../lib/theme";
import { fetchLatest, type Latest, type Os } from "../lib/update-core";

const cream = "#f3ebd7";
const muted = "#bfcac0";
const evergreen = "#101b17";
const gold = "#e8c985";
const bodyFont = `${fonts.body}, sans-serif`;
const displayFont = `${fonts.display}, Georgia, serif`;

function phonePlatform({ userAgent, platform, maxTouchPoints }: Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints">): Os | null {
  const apple = /\b(?:iPhone|iPad|iPod)\b/i.test(userAgent);
  const android = /\bAndroid\b/i.test(userAgent);
  if (apple && android) return null;
  if (android) return "android";
  // iPadOS may send a desktop Safari user agent. A desktop signature alone is ambiguous.
  if (apple || (/\bMacintosh\b/i.test(userAgent) && platform === "MacIntel" && maxTouchPoints > 1)) return "ios";
  return null;
}

export function publicStoreLinks(latest: Latest | null, platform: Os | null = null) {
  const result: { label: string; url: string }[] = [];
  const ios = latest?.ios.store;
  if (platform !== "android" && ios && /^\/([a-z]{2}\/)?app\/([^/]+\/)?id6827360772\/?$/i.test(new URL(ios.url).pathname)) {
    result.push({ label: "App Store", url: ios.url });
  }
  const android = latest?.android.store;
  if (platform !== "ios" && android) {
    const url = new URL(android.url);
    const ids = url.searchParams.getAll("id");
    if (url.pathname === "/store/apps/details" && ids.length === 1 && ids[0] === "com.knightaiav.dandelist") {
      result.push({ label: "Google Play", url: android.url });
    }
  }
  return result;
}

const textLink: CSSProperties = { display: "inline-flex", alignItems: "center", minWidth: 44, minHeight: 44, color: muted };
const strongLink: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: 48,
  boxSizing: "border-box",
  paddingInline: space[20],
  borderRadius: 6,
  background: gold,
  color: evergreen,
  fontWeight: 650,
  textDecoration: "none",
};

function StoreOptions({ appearance }: { appearance: "landing" | "list" }) {
  const [latest, setLatest] = useState<Latest | null>(null);
  const [platform, setPlatform] = useState<Os | null>(null);
  useEffect(() => {
    let active = true;
    setPlatform(phonePlatform(navigator));
    void fetchLatest("/latest.json").then((result) => {
      if (active) setLatest(result);
    });
    return () => { active = false; };
  }, []);
  const stores = publicStoreLinks(latest, platform);
  const onLanding = appearance === "landing";
  const pending = platform === "ios" ? "The App Store download will appear here when available." :
    platform === "android" ? "The Google Play download will appear here when available." : "Store downloads will appear here when available.";
  return (
    <div style={{ display: "grid", justifyItems: "start", gap: space[12] }} aria-live="polite">
      {stores.length ? (
        <nav aria-label="Download Dandelist" style={{ display: "flex", gap: space[12], flexWrap: "wrap" }}>
          {stores.map(({ label, url }) => (
            <a key={label} href={url} style={onLanding ? strongLink : { color: "inherit", paddingBlock: space[8] }}>
              {label}
            </a>
          ))}
        </nav>
      ) : null}
      {onLanding && (
        <a href="/welcome" style={stores.length ? { color: cream, paddingBlock: space[12] } : strongLink}>
          Start on the web
        </a>
      )}
      {stores.length === 0 && (
        <p style={{ margin: 0, color: onLanding ? muted : "inherit" }}>
          {pending}
        </p>
      )}
    </div>
  );
}

export function NativeFirstLanding() {
  return (
    <main style={{ minHeight: 0, flex: 1, overflowY: "auto", background: evergreen, color: cream, fontFamily: bodyFont }}>
      <div style={{ maxWidth: 1184, marginInline: "auto", paddingInline: "clamp(20px, 5vw, 64px)", boxSizing: "border-box" }}>
        <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: space[16], paddingBlock: space[24], borderBottom: "1px solid #40554b" }}>
          <span style={{ fontFamily: displayFont, fontSize: "2rem" }}>Dandelist</span>
          <a href="/sign-in" style={{ ...textLink, color: cream }}>Log in</a>
        </header>
        <section aria-labelledby="dandelist-intro" style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 360px), 1fr))",
          alignItems: "center",
          gap: "clamp(24px, 6vw, 80px)",
          paddingBlock: "clamp(32px, 7vw, 80px)",
        }}>
          <div>
            <h1 id="dandelist-intro" style={{
              margin: 0,
              fontFamily: displayFont,
              fontSize: "clamp(3rem, 7.6vw, 6rem)",
              fontWeight: 400,
              letterSpacing: "-0.025em",
              lineHeight: 0.96,
              maxWidth: "10ch",
            }}>Give your wishes a plan.</h1>
            <p style={{ marginBlock: space[24], maxWidth: "34ch", lineHeight: 1.6, fontSize: "1.0625rem", color: muted }}>
              Keep the things you want in one place. Explore what they might cost and decide what to work toward first.
            </p>
            <StoreOptions appearance="landing" />
            <a href="/film/" style={{ display: "inline-block", color: muted, paddingBlock: space[12] }}>
              Original hackathon demo
            </a>
          </div>
          <img src="/og.jpg" alt="" width={1200} height={630} style={{
            width: "100%",
            height: "auto",
            aspectRatio: "4 / 3",
            objectFit: "cover",
            borderRadius: 12,
            border: "1px solid #40554b",
            boxSizing: "border-box",
          }} />
        </section>
        <footer aria-label="Legal" style={{ display: "flex", flexWrap: "wrap", gap: space[24], paddingBlock: space[24], borderTop: "1px solid #40554b" }}>
          <a href="/privacy" style={textLink}>Privacy</a>
          <a href="/terms" style={textLink}>Terms</a>
          <a href="/delete-account" style={textLink}>Delete account</a>
        </footer>
      </div>
    </main>
  );
}

export function ContinueOnPhone() {
  const palette = usePalette();
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)} style={{
      width: "100%",
      boxSizing: "border-box",
      borderBlock: `1px solid ${palette.ink3}`,
      paddingBlock: space[8],
      color: palette.ink,
      fontFamily: bodyFont,
      lineHeight: 1.5,
    }}>
      <summary style={{ cursor: "pointer", paddingBlock: space[12] }}>Continue on your phone</summary>
      {open && (
        <div style={{ paddingBlockEnd: space[12] }}>
          <p style={{ marginBlockStart: 0, marginBlockEnd: space[12] }}>
            Sign in with the same account on your phone to see your saved wishes.
          </p>
          <StoreOptions appearance="list" />
        </div>
      )}
    </details>
  );
}
