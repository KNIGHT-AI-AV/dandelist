import { useState } from "react";
import { router } from "expo-router";
import { Pressable, Text, View } from "react-native";
import retailCopy from "../../lib/billing/retail-copy.json";
import type { NativeMembership, RetailPlan } from "../../lib/billing/retail";
import type { Plan } from "../../lib/membership/checkout";
import type { Membership } from "../../lib/membership/state";
import { copy, words } from "../../lib/membership/words";
import { radius, type, usePalette } from "../../lib/theme";
import { PrimaryButton, QuietButton } from "../lux";
import { MemberText, SalesExit } from "./frame";

const billed = (plan: RetailPlan) => words(plan.plan === "yearly" ? retailCopy.yearlyPrice : retailCopy.monthlyPrice, { price: plan.price });

export function NativeStatus({ store }: { store: NativeMembership }) {
  const p = usePalette();
  const messages = { idle: retailCopy.restoreEmpty, pending: retailCopy.pending, verifying: retailCopy.verifying,
    complete: copy.returnWaiting, cancelled: retailCopy.cancelled, retry: retailCopy.retry, unavailable: retailCopy.unavailable,
    ready: null, loading: copy.busy };
  const message = messages[store.status];
  return message ? <Text accessibilityLiveRegion="polite" style={[type.callout, { color: p.membershipInk }]}>{message}</Text> : null;
}

export function NativeRestore({ store }: { store: NativeMembership }) {
  return <QuietButton label={retailCopy.restore} disabled={store.busy || store.status === "verifying"} onPress={() => void store.restore()} />;
}

export function NativeManage({ membership, store }: { membership: Membership; store: NativeMembership }) {
  const billing = membership.billing;
  if (!billing?.plan || (billing.platform !== "ios" && billing.platform !== "android")) return null;
  const biller = billing.platform;
  return <QuietButton label={copy.manage} disabled={store.busy} onPress={() => void store.manage(biller, billing.plan)} />;
}

export function NativeOffer({ membership, store, onClose, compact }: { membership: Membership; store: NativeMembership; onClose(): void; compact: boolean }) {
  const [selection, select] = useState<Plan>("yearly");
  const p = usePalette();
  const plan = store.plans.find(item => item.plan === selection) ?? store.plans[0];
  const apple = store.platform === "ios";
  const busy = store.busy || ["pending", "verifying", "complete", "retry", "unavailable"].includes(store.status);
  return <>
    {plan ? <>
      <View accessibilityRole="radiogroup" style={{ gap: 12 }}>
        {store.plans.map(item => <Pressable key={item.plan} accessibilityRole="radio" accessibilityLabel={billed(item)} accessibilityState={{ selected: item === plan }} onPress={() => select(item.plan)}
          style={{ padding: 12, gap: 4, borderWidth: 1.5, borderRadius: radius.control, borderColor: item === plan ? p.membershipAction : p.line }}>
          <MemberText muted>{item.plan === "yearly" ? copy.yearly : copy.monthly}</MemberText>
          <MemberText style={type.title2}>{billed(item)}</MemberText>
        </Pressable>)}
      </View>
      {plan.appleTrial && membership.trialEligible ? <MemberText>{words(retailCopy.appleTrial, { price: billed(plan) })}</MemberText> : null}
      <MemberText muted style={type.footnote}>{apple ? retailCopy.appleRenewal : retailCopy.playRenewal}</MemberText>
      <PrimaryButton commit accent wrap label={apple ? retailCopy.continueApple : retailCopy.continuePlay} busyLabel={copy.busy} busy={store.busy} disabled={busy} onPress={() => void store.purchase(plan)} />
    </> : null}
    {compact ? null : <SalesExit onClose={onClose} />}
    {!apple && plan && membership.trialEligible ? <>
      <MemberText muted style={type.footnote}>{words(copy.trialTerms, { price: billed(plan) })}</MemberText>
      <QuietButton label={copy.trialStart} disabled={busy} onPress={() => void store.startTrial()} />
    </> : null}
    {store.status === "unavailable" ? <QuietButton label={copy.retry} onPress={() => void store.load()} /> : null}
    <NativeStatus store={store} />
    <View style={{ flexDirection: "row", gap: 24, justifyContent: "center" }}>
      <QuietButton label={copy.terms} onPress={() => router.push("/terms")} />
      <QuietButton label={copy.privacy} onPress={() => router.push("/privacy")} />
    </View>
    {plan ? <MemberText muted style={type.footnote}>{copy.fairUse}</MemberText> : null}
  </>;
}
