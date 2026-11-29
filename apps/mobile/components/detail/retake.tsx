import { useEffect,useRef,useState } from "react";
import { View } from "react-native";
import { retakePhoto } from "../../lib/agent";
import { useAuth } from "../../lib/auth";
import { haptic } from "../../lib/motion";
import { shownPhotos, withNewPhoto } from "../../lib/photos";
import { layout } from "../../lib/theme";
import { useWaitingMusic } from "../../lib/waiting";
import { useWishes, type Wish } from "../../lib/wishes";
import { ErrorLine, QuietButton } from "../lux";
import { AllowanceMeter } from "../membership/allowance-meter";
import { LimitNotice } from "../membership/limit-sheet";
import { MemberMark } from "../membership/inline-surfaces";
import { useMembershipUI,useMembershipTask,type PendingResearch } from "../../lib/membership/ui";

/**
 * Retake photo (owner, 2026-10-29: "a retake for image gen that has ai find a better picture"): the AI looks again with
 * what the wish is, its kind and where it is, never offering a photo already shown, and the wish keeps the new one.
 * While it looks, the waiting ballad plays and `onBusy` lets the page light the photo; the new one lands with the ramp
 * and the chime.
 */
export function RetakePhoto({ wish, onBusy,resume=false,onResumed }: { wish: Wish; onBusy?(busy: boolean): void;resume?:boolean;onResumed?():void }) {
  const { api } = useAuth();
  const { setPhoto } = useWishes();
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const membership=useMembershipUI();
  useMembershipTask("hunt",busy);
  const resumed=useRef(false);
  useEffect(()=>{if(resume&&!resumed.current&&membership.value&&membership.value.tier!=="free"){resumed.current=true;onResumed?.();void go();}},[resume,membership.value]);
  const a = wish.details.agent;
  const shown = shownPhotos(a);
  useWaitingMusic(busy ? "waiting" : found ? "landed" : "idle");

  const go = async (verifiedResume=false) => {
    if (busy) return;
    const action:PendingResearch={kind:"retake",title:wish.name,resume:()=>void go(true),free:()=>{},intent:{type:"retake",wishId:wish.id}};
    if(!verifiedResume&&membership.value?.allowances.retake.left===0){await membership.open("S4",action);return;}
    setBusy(true);
    setFound(false);
    onBusy?.(true);
    setError(null);
    try {
      const next = await retakePhoto(api, { title: wish.name, kind: wish.kind, ...(a?.url ? { page: a.url } : {}) }, shown,membership.key());
      await setPhoto(wish.id, { imageUrl: next.imageUrl, media: withNewPhoto(a?.media, next) });
      setFound(true);
    } catch (e) {
      setBusy(false);onBusy?.(false);
      if(!await membership.handle(e,action)){haptic.error();setError((e as Error).message);}
    } finally {
      setBusy(false);
      onBusy?.(false);
      void membership.refresh();
    }
  };

  return (
    <View style={{ alignItems: "flex-start", gap: layout.stack.tight }}>
      <AllowanceMeter kind="retake"/>
      <LimitNotice kind="retake"/>
      <MemberMark kind="retake"/>
      <QuietButton label={busy ? "Finding a better photo..." : "Retake photo"} onPress={() => void go()} />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
    </View>
  );
}
