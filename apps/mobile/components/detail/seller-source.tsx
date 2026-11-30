import type { SellerLink, SellerLinkPreview } from "@dandelist/catalogue";
import { useEffect, useRef, useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { bindToSignIn, currentSignIn, useAuth } from "../../lib/auth";
import { webOnly } from "../../lib/dream";
import { holdWish } from "../../lib/rechecks";
import { NO_PRICE_YET, sellerAmount, sellerCheckDate } from "../../lib/seller-link";
import { layout, usePalette, useType } from "../../lib/theme";
import { useWishes, type Wish } from "../../lib/wishes";
import { hostOf } from "../../lib/words";
import { ErrorLine, PrimaryButton, QuietButton } from "../lux";

type RecheckState = { identity: string; preview?: SellerLinkPreview; error?: string };
const unclear = "The seller page didn't confirm the same product and currency. Your saved price is unchanged.";

function SourceLink({ url, label }: { url: string; label: string }) {
  const p = usePalette();
  const t = useType();
  const target = webOnly(url);
  if (!target) return null;
  return (
    <Pressable accessibilityRole="link" onPress={() => Linking.openURL(target)}
      style={{ alignSelf: "flex-start", minHeight: layout.control.chip, justifyContent: "center" }}>
      <Text style={[t.label, { color: p.accentText }]}>{label}</Text>
    </Pressable>
  );
}

/** Dated, seller-sourced observations. A new observation can replace the saved upfront amount only by choice. */
export function SellerSource({ wish, seller }: { wish: Wish; seller: SellerLink }) {
  const { api } = useAuth();
  const { reload } = useWishes();
  const p = usePalette();
  const t = useType();
  const account = currentSignIn();
  const identity = JSON.stringify([account, wish.id, wish.name, wish.item.upfrontCents, seller.url, seller.price?.checkedAt]);
  const latest = useRef(identity);
  latest.current = identity;
  const active = useRef(true);
  const running = useRef(false);
  const [operation, setOperation] = useState<"check" | "save" | null>(null);
  const [result, setResult] = useState<RecheckState | null>(null);
  const shown = result?.identity === identity ? result : null;
  const path = "/wishes/" + wish.id + "/seller-link";

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const current = () => active.current && latest.current === identity && currentSignIn() === account;
  const signedApi = bindToSignIn(api, account);

  async function check() {
    if (running.current || !current()) return;
    running.current = true;
    setOperation("check");
    setResult(null);
    try {
      const res = await signedApi(path, { method: "POST" });
      const preview = await res.json() as SellerLinkPreview & { error?: string };
      if (current()) setResult(res.ok && preview.price && preview.confirmation
        ? { identity, preview }
        : { identity, error: preview.error ?? unclear });
    } catch {
      if (current()) setResult({ identity, error: unclear });
    } finally {
      running.current = false;
      if (active.current) setOperation(null);
    }
  }

  async function save() {
    const confirmation = shown?.preview?.confirmation;
    if (running.current || !confirmation || !current()) return;
    running.current = true;
    setOperation("save");
    try {
      await holdWish(wish.id, async () => {
        const res = await signedApi(path, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ confirmation }),
        });
        if (!current()) return;
        if (!res.ok) {
          const body = await res.json().catch(() => null) as { error?: string } | null;
          if (current()) setResult({ identity, error: body?.error ?? "Couldn't save the new price." });
          return;
        }
        setResult(null);
        await reload();
      });
    } catch {
      if (current()) {
        await reload();
        if (current()) setResult({ identity, error: "Couldn't save the new price." });
      }
    } finally {
      running.current = false;
      if (active.current) setOperation(null);
    }
  }

  return (
    <View style={{ gap: layout.stack.tight }}>
      <Text style={[t.title3, { color: p.ink }]}>{hostOf(seller.url)}</Text>
      {seller.price ? (
        <>
          <Text style={[t.footnote, { color: p.ink2 }]}>{seller.price.name} · {sellerAmount(seller.price)}</Text>
          {seller.price.sku ? <Text style={[t.footnote, { color: p.ink2 }]}>SKU {seller.price.sku}</Text> : null}
          <Text style={[t.footnote, { color: p.ink2 }]}>{sellerCheckDate(seller.price)}</Text>
          {seller.price.source.currency !== "USD" ? (
            <Text style={[t.footnote, { color: p.ink3 }]}>
              {`USD conversion used a rate of ${seller.price.source.rate} on ${seller.price.source.rateDate}.`}
            </Text>
          ) : null}
        </>
      ) : <Text style={[t.footnote, { color: p.ink2 }]}>Price unverified</Text>}
      <SourceLink label="Open the source page" url={seller.url} />
      {seller.photoUrl ? <SourceLink label="Open seller photo" url={seller.photoUrl} /> : null}
      {shown?.preview?.price ? (
        <View style={{ gap: layout.stack.tight }} accessibilityLiveRegion="polite">
          <Text style={[t.footnote, { color: p.ink2 }]}>
            {wish.details.noPriceYet ? NO_PRICE_YET : `Saved upfront: ${(wish.item.upfrontCents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} USD`}
          </Text>
          <Text style={[t.callout, { color: p.ink }]}>{shown.preview.price.name} · {sellerAmount(shown.preview.price)}</Text>
          {shown.preview.price.sku ? <Text style={[t.footnote, { color: p.ink2 }]}>SKU {shown.preview.price.sku}</Text> : null}
          <Text style={[t.footnote, { color: p.ink2 }]}>{sellerCheckDate(shown.preview.price)}</Text>
          {shown.preview.url !== seller.url ? <SourceLink label="Open the source page" url={shown.preview.url} /> : null}
          <PrimaryButton label="Use the new price" busy={operation === "save"} onPress={save} />
          <QuietButton label="Keep saved price" onPress={() => { if (!running.current) setResult(null); }} />
        </View>
      ) : (
        <>
          <ErrorLine>{shown?.error}</ErrorLine>
          <QuietButton label={operation === "check" ? "Checking link..." : "Check the price again"} onPress={check} />
        </>
      )}
    </View>
  );
}
