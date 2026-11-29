import { useEffect,useMemo,useState } from "react";
import { API_URL } from "./auth";
import { DRAFT_FEATURES } from "./drafts/features";
import { legalDocuments } from "./drafts/legal";

interface ServerFeatures { history:boolean; membership:boolean }
const OFF:ServerFeatures={history:false,membership:false};

/**
 * Deployment flags, never account data. Refresh lets an open legal page follow a server flag change. The membership
 * wording shows only while the server's public feature says `membership: true`; off, missing, malformed, slow or
 * failed all keep the published text.
 */
export function useLegalDocuments(clientHistory=DRAFT_FEATURES.MODEL_HISTORY_ENABLED){
  const [server,setServer]=useState<ServerFeatures>(OFF);
  useEffect(()=>{
    let live=true;
    let pending:AbortController|undefined;
    let requestTimer:ReturnType<typeof setTimeout>|undefined;
    const refresh=async()=>{
      if(pending)return;
      const controller=new AbortController();pending=controller;
      const timeout=setTimeout(()=>{controller.abort();if(live&&pending===controller){pending=undefined;setServer(OFF);}},5000);
      requestTimer=timeout;
      try{
        const response=await fetch(API_URL.replace(/\/+$/,"")+"/config/features",{
          method:"GET",headers:{Accept:"application/json"},credentials:"omit",cache:"default",signal:controller.signal,
        });
        if(!response.ok)throw new Error("Feature configuration unavailable");
        const body=await response.json() as {chatContinuity?:unknown;membership?:unknown}|null;
        if(live&&pending===controller&&!controller.signal.aborted)setServer({history:body?.chatContinuity===true,membership:body?.membership===true});
      }catch{if(live&&pending===controller)setServer(OFF);}
      finally{clearTimeout(timeout);if(requestTimer===timeout)requestTimer=undefined;if(pending===controller)pending=undefined;}
    };
    void refresh();
    const poll=setInterval(()=>void refresh(),60_000);
    return ()=>{live=false;clearInterval(poll);clearTimeout(requestTimer);pending?.abort();};
  },[]);
  return useMemo(()=>legalDocuments(clientHistory||server.history,server.membership),[clientHistory,server.history,server.membership]);
}
