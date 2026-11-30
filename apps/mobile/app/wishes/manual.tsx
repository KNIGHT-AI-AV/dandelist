import type { Period } from "@dandelist/cost";
import type { SellerLinkPreview } from "@dandelist/catalogue";
import { router,useLocalSearchParams } from "expo-router";
import { useEffect,useRef,useState } from "react";
import { Linking, Pressable, Text, View, useWindowDimensions, type TextInput } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Field, FieldError, KeyboardDock, KeyboardScroll, MoneyField, dockRoom } from "../../components/inputs";
import { Chip, Eyebrow, PrimaryButton, QuietButton } from "../../components/lux";
import { Statement } from "../../components/statement";
import { haptic } from "../../lib/motion";
import { layout, space, usePalette, useType } from "../../lib/theme";
import { MAIN } from "../../lib/landmark";
import { takeManualWish } from "../../lib/manual-wish-handoff";
import { canEditManualWish, useWishes, type Wish, type WishKind, type WishTier } from "../../lib/wishes";
import { Atmosphere } from "../../components/atmosphere";
import { useMembershipUI } from "../../lib/membership/ui";
import { keptWishName } from "../../lib/membership/continuation";
import { bindToSignIn, currentSignIn, useAuth } from "../../lib/auth";
import { sellerAmount, sellerCheckDate } from "../../lib/seller-link";
import { hostOf } from "../../lib/words";

const KINDS: { value: WishKind; label: string }[] = [
  { value: "buy", label: "Get" },
  { value: "own", label: "Own" },
  { value: "do", label: "Do" },
  { value: "visit", label: "Visit" },
];
const TIERS: { value: WishTier; label: string }[] = [
  { value: "must", label: "Must" },
  { value: "nice", label: "Nice" },
  { value: "dream", label: "Dream" },
];
const PERIODS: { value: Period; label: string }[] = [
  { value: "month", label: "Monthly" },
  { value: "year", label: "Yearly" },
  { value: "week", label: "Weekly" },
];
const HORIZONS = [
  { value: "1", label: "1 year" },
  { value: "3", label: "3 years" },
  { value: "5", label: "5 years" },
  { value: "10", label: "10 years" },
];

const NAME_MISSING = "Give the wish a name.";
const NOTE_MAX = 600;

function closeManualWish(id?: string) {
  if (router.canGoBack()) router.back();
  else if (id) router.replace({ pathname: "/wishes/[id]", params: { id } });
  else router.replace("/wishes");
}

export default function ManualWish() {
  const { name, edit, fromResearch } = useLocalSearchParams<{ name?: string; edit?: string; fromResearch?: string }>();
  const { wishes, status } = useWishes();
  const p = usePalette();
  const t = useType();
  if (!edit) return <ManualWishForm handedName={name} fromResearch={fromResearch === "1"} />;
  const wish = wishes.find((item) => item.id === edit);
  if (wish && canEditManualWish(wish)) return <ManualWishForm key={edit} editing={wish} />;
  return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center", gap: layout.stack.base, backgroundColor: p.bg }} {...MAIN}>
      {status === "loading" || status === "idle" ? null : <Text style={[t.callout, { color: p.ink2 }]}>That wish wasn't found.</Text>}
      <QuietButton label="Back to your list" onPress={() => router.replace("/wishes")} />
    </View>
  );
}

function ManualWishForm({ handedName, fromResearch, editing }: { handedName?: string; fromResearch?: boolean; editing?: Wish }) {
  const membership=useMembershipUI(),handed=useRef(false);
  const { add, editManual } = useWishes();
  const { api } = useAuth();
  const original = useRef(editing).current;
  const account = useRef(currentSignIn());
  const p = usePalette();
  const t = useType();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const gutter = layout.gutter(width);
  const [name, setName] = useState(editing?.name ?? "");
  const [link, setLink] = useState("");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<SellerLinkPreview | null>(null);
  const [checking, setChecking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [useCheckedPrice, setUseCheckedPrice] = useState(false);
  const [includeSellerPhoto, setIncludeSellerPhoto] = useState(false);
  const linkRequest = useRef(0);
  const saving = useRef(false);
  useEffect(()=>{if(editing||fromResearch||!membership.value||handed.current)return;handed.current=true;const kept=keptWishName(!!membership.value,handedName,name);if(kept!==null)setName(kept);},[editing,fromResearch,membership.value,handedName]);
  const [kind, setKind] = useState<WishKind>("buy");
  const [tier, setTier] = useState<WishTier>("nice");
  const [upfrontCents, setUpfrontCents] = useState<number | null>(editing?.details.noPriceYet ? null : editing?.item.upfrontCents ?? null);
  const [recurringCents, setRecurringCents] = useState<number | null>(null);
  useEffect(() => {
    if (!fromResearch || currentSignIn() !== account.current) return;
    const draft = takeManualWish(account.current);
    if (!draft) return;
    setName((value) => value || draft.name);
    setNote((value) => value || draft.note);
  }, [fromResearch]);
  const [period, setPeriod] = useState<Period>("month");
  const [horizon, setHorizon] = useState("5");
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The docked Save button's height, measured; one primary button until the first layout.
  const [dock, setDock] = useState<number>(layout.control.primary);
  const nameInput = useRef<TextInput>(null);
  const priceInput = useRef<TextInput>(null);
  const runningInput = useRef<TextInput>(null);

  const selected = useCheckedPrice ? preview : null;
  const selectedName = selected?.price?.name ?? name;
  const selectedCents = selected?.price?.upfrontCents ?? upfrontCents;
  const upfront = selectedCents ?? 0;
  const recurring = recurringCents ?? 0;
  const years = Number(horizon);
  const nameError = selectedName.trim() ? null : NAME_MISSING;
  const noteError = note.trim().length > NOTE_MAX ? `Keep the note under ${NOTE_MAX} characters.` : null;

  function changeLink(value: string) {
    linkRequest.current++;
    setLink(value);
    setPreview(null);
    setLinkError(null);
    setChecking(false);
    setUseCheckedPrice(false);
    setIncludeSellerPhoto(false);
  }

  async function checkLink() {
    if (!link.trim() || checking || saving.current) return;
    const request = ++linkRequest.current;
    const account = currentSignIn();
    setChecking(true);
    setPreview(null);
    setUseCheckedPrice(false);
    setIncludeSellerPhoto(false);
    setLinkError(null);
    try {
      const res = await bindToSignIn(api, account)("/wishes/seller-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: link.trim() }),
      });
      const result = await res.json() as SellerLinkPreview & { error?: string };
      if (request !== linkRequest.current || currentSignIn() !== account) return;
      if (res.ok) setPreview(result);
      else setLinkError(result.error ?? "Couldn't check this link. You can enter your own price.");
    } catch {
      if (request === linkRequest.current && currentSignIn() === account) setLinkError("Couldn't check this link. You can enter your own price.");
    } finally {
      if (request === linkRequest.current) setChecking(false);
    }
  }

  function useSellerPrice() {
    if (!preview?.price || !preview.confirmation || saving.current) return;
    setUseCheckedPrice(true);
  }

  async function save() {
    if (saving.current || ((original || fromResearch) && currentSignIn() !== account.current) || (original && selectedCents === null)) return;
    setSubmitted(true);
    if (nameError) {
      haptic.error();
      nameInput.current?.focus();
      return;
    }
    if (noteError) {
      haptic.error();
      return;
    }
    saving.current = true;
    setBusy(true);
    setError(null);
    haptic.soft();
    try {
      if (original) await editManual(original, selectedName, upfront);
      else await add({
        name: selectedName, kind, tier, upfrontCents: upfront, recurringCents: recurring, period, note,
        details: { manualEntry: true },
        sellerUrl: link.trim() || undefined,
        sellerConfirmation: selected?.confirmation,
        ...(selected && includeSellerPhoto ? { includeSellerPhoto: true } : {}),
        ...(selectedCents === null ? { noPriceYet: true } : {}),
      });
      if (!original || currentSignIn() === account.current) closeManualWish(original?.id);
    } catch (e) {
      haptic.error();
      setError(e instanceof Error ? e.message : "Couldn't save the wish.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const choiceRow = <T extends string>(label: string, options: { value: T; label: string }[], value: T, onChange: (v: T) => void) => (
    <View style={{ gap: layout.stack.tight }}>
      <Eyebrow>{label}</Eyebrow>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: layout.stack.tight }}>
        {options.map((o) => (
          <Chip key={o.value} label={o.label} selected={o.value === value} onPress={() => onChange(o.value)} />
        ))}
      </View>
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: p.bg }} {...MAIN}>
      <Atmosphere />
      <KeyboardScroll dock={dock} contentContainerStyle={{ paddingTop: insets.top + layout.contentTop, paddingBottom: dockRoom(dock, insets.bottom), paddingHorizontal: gutter, gap: space[20], width: "100%", maxWidth: layout.list + 2 * gutter, alignSelf: "center" }}>
        <View style={{ gap: layout.stack.tight }}>
          {!editing ? <Eyebrow>New wish</Eyebrow> : null}
          <Text accessibilityRole="header" style={[t.title1, { color: p.ink }]}>{editing ? "Edit wish" : "Enter it yourself"}</Text>
        </View>
        {!editing ? <View style={{ gap: layout.stack.tight }}>
          <Field label="Seller link (optional)" value={link} onChangeText={changeLink} autoCapitalize="none" autoCorrect={false}
            autoComplete="off" keyboardType="url" maxLength={2048} editable={!busy} onSubmitEditing={checkLink} />
          {link.trim() ? <QuietButton label={checking ? "Checking link..." : "Check link"} onPress={checkLink} /> : null}
          <FieldError message={linkError} />
          {preview ? (
            <View style={{ gap: layout.stack.tight }} accessibilityLiveRegion="polite">
              {preview.price ? (
                <>
                  <Text style={[t.callout, { color: p.ink }]}>{preview.price.name}</Text>
                  {preview.price.sku ? <Text style={[t.footnote, { color: p.ink2 }]}>SKU {preview.price.sku}</Text> : null}
                  <Text style={[t.callout, { color: p.ink }]}>{sellerAmount(preview.price)}</Text>
                  <Text style={[t.footnote, { color: p.ink2 }]}>{hostOf(preview.url)} · {sellerCheckDate(preview.price)}</Text>
                  <Pressable accessibilityRole="link" onPress={() => Linking.openURL(preview.url)}
                    style={{ alignSelf: "flex-start", minHeight: layout.control.chip, justifyContent: "center" }}>
                    <Text style={[t.label, { color: p.accentText }]}>Open the source page</Text>
                  </Pressable>
                  {selected
                    ? <Text style={[t.footnote, { color: p.ink2 }]}>Seller price selected</Text>
                    : <QuietButton label="Use this price" onPress={useSellerPrice} />}
                  {selected && preview.photoCandidate ? (
                    <Chip label="Keep seller photo link" selected={includeSellerPhoto} onPress={() => setIncludeSellerPhoto(!includeSellerPhoto)} />
                  ) : null}
                </>
              ) : <Text style={[t.footnote, { color: p.ink2 }]}>Price unverified. Keep the link and enter your own price or leave it blank.</Text>}
            </View>
          ) : null}
        </View> : null}
        <Field
          ref={nameInput}
          label="What is it?"
          value={selectedName}
          onChangeText={(value) => { setName(value); setUseCheckedPrice(false); setIncludeSellerPhoto(false); }}
          placeholder="Leica Q3, a week in Lisbon..."
          autoCapitalize="sentences"
          autoCorrect
          spellCheck
          autoComplete="off"
          textContentType="none"
          next={priceInput}
          error={nameError}
          submitted={submitted}
        />
        {!editing ? choiceRow("Type", KINDS, kind, setKind) : null}
        {!editing ? choiceRow("How much you want it", TIERS, tier, setTier) : null}
        <MoneyField ref={priceInput} label={editing ? "Price upfront (USD)" : "Price upfront (USD, optional)"} cents={selectedCents}
          onChangeCents={(value) => {
            if (selected) setName(selectedName);
            setUpfrontCents(value);
            setUseCheckedPrice(false);
            setIncludeSellerPhoto(false);
          }}
          placeholder="$2,400" next={!editing ? runningInput : undefined} />
        {!editing ? <>
          <MoneyField ref={runningInput} label="Running cost (USD, optional)" cents={recurringCents} onChangeCents={setRecurringCents} placeholder="$30" returnKeyType="done" />
          <Field label="Why do you want it? (optional)" value={note} onChangeText={setNote} maxLength={NOTE_MAX} multiline error={noteError} submitted={submitted} />
          {choiceRow("Running cost is paid", PERIODS, period, setPeriod)}
        </> : null}
        {choiceRow("Look ahead", HORIZONS, horizon, setHorizon)}
        <Statement item={{ id: "preview", upfrontCents: upfront, recurring: editing?.item.recurring ?? (recurring ? [{ amountCents: recurring, period }] : []) }} years={years} noPriceYet={selectedCents === null} />
        <FieldError message={error} />
        <QuietButton label="Cancel" onPress={() => closeManualWish(editing?.id)} />
      </KeyboardScroll>
      <KeyboardDock onHeight={setDock}>
        <PrimaryButton label="Save wish" busy={busy} disabled={!!editing && selectedCents === null} onPress={save} />
      </KeyboardDock>
    </View>
  );
}
