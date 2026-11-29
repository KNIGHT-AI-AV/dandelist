import type { LegalDocument } from "../../components/legal";
import { PRIVACY,PRIVACY_UPDATED,TERMS,TERMS_UPDATED,CHAT_CONTINUITY_PRIVACY } from "../legal";
import { PUBLISHED_PRIVACY,PUBLISHED_PRIVACY_UPDATED,PUBLISHED_TERMS,PUBLISHED_TERMS_UPDATED,PUBLISHED_CHAT_CONTINUITY_PRIVACY } from "../legal-published";
import { DRAFT_FEATURES } from "./features";
import copy from "./copy.json";

/**
 * The legal documents to show. Until the server says membership is on, they are the published text exactly as the live
 * bundle (331c2f5) composed it; only `membershipEnabled === true` shows the membership wording. The off lane returns
 * the policy's arrays and dates unchanged. No live text replacement.
 */
export function legalDocuments(historyEnabled=DRAFT_FEATURES.MODEL_HISTORY_ENABLED,membershipEnabled=DRAFT_FEATURES.ENTITLEMENTS_ENABLED):LegalDocument[]{
  if(membershipEnabled!==true)return publishedLegalDocuments(historyEnabled);
  return [
    {id:"privacy",title:"Privacy",updated:PRIVACY_UPDATED,sections:historyEnabled?[...PRIVACY,{id:"chat-continuity",heading:copy.legal.privacyHeading,body:[CHAT_CONTINUITY_PRIVACY,...copy.legal.privacyBody.slice(1)]}]:PRIVACY},
    {id:"terms",title:"Terms",updated:TERMS_UPDATED,sections:historyEnabled?[...TERMS,{id:"chat-continuity-terms",heading:copy.legal.termsHeading,body:copy.legal.termsBody}]:TERMS},
  ];
}

/** The live bundle's composition at 331c2f5, kept as it was: with history on, the Terms date is the history draft's. */
export function publishedLegalDocuments(historyEnabled=DRAFT_FEATURES.MODEL_HISTORY_ENABLED):LegalDocument[]{
  return [
    {id:"privacy",title:"Privacy",updated:PUBLISHED_PRIVACY_UPDATED,sections:historyEnabled?[...PUBLISHED_PRIVACY,{id:"chat-continuity",heading:copy.legal.privacyHeading,body:[PUBLISHED_CHAT_CONTINUITY_PRIVACY,...copy.legal.privacyBody.slice(1)]}]:PUBLISHED_PRIVACY},
    {id:"terms",title:"Terms",updated:historyEnabled?copy.legal.updated:PUBLISHED_TERMS_UPDATED,sections:historyEnabled?[...PUBLISHED_TERMS,{id:"chat-continuity-terms",heading:copy.legal.termsHeading,body:copy.legal.termsBody}]:PUBLISHED_TERMS},
  ];
}
