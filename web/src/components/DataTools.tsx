"use client";

import { useState } from "react";
import { Button, GlassSurface } from "./ui";
import { LEDGER_LOCK_NAME } from "@/lib/persistence";
import { VAULT_ID_STORAGE_KEY } from "@/lib/sync-state";
import { SETTINGS_PROFILE_SYNC_KEY } from "@/lib/settings-profile";
import { SYNC_STORAGE_KEY } from "@/lib/sync-state";

export function DataTools({busy, review, forget}: {busy:boolean; review:boolean; forget:()=>void}) {
  const [feedback,setFeedback] = useState("");
  const [report,setReport] = useState("");
  async function clear(vault:boolean) {
    const warning = vault ?
      "Remove the remembered vault ID and sync history from this browser? Keep your ID and password first. You will need to pull before updating that vault. Other tabs may still remember it." :
      "Remove all local sample comparisons and the previous sample review?";
    if (!window.confirm(warning)) return;
    const keys = vault ? [VAULT_ID_STORAGE_KEY,SYNC_STORAGE_KEY,SETTINGS_PROFILE_SYNC_KEY] : ["montecarlo_demo_planning_v1"];
    try {
      await navigator.locks.request(LEDGER_LOCK_NAME, () => {
        for (const key of keys) {
          localStorage.removeItem(key);
          if (localStorage.getItem(key) !== null) throw new Error();
        }
      });
      if (vault) forget();
      setFeedback(vault ? "Vault details removed. Close other tabs before continuing." : "Sample comparisons and reviews cleared.");
    } catch {
      setFeedback("Removal could not be verified. Reload and check your saved data.");
    }
  }
  return <GlassSurface tier="standard">
    <details className="space-y-3">
      <summary className="cursor-pointer py-3 font-semibold">Privacy controls and support</summary>
      <p>These controls keep your ledger, cloud copy and downloaded files. Close other tabs before clearing. Use Sync for backups. Plain JSON and CSV files contain financial information.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="quiet" disabled={busy} onClick={()=>clear(true)}>Forget vault on this browser</Button>
        <Button variant="quiet" disabled={busy} onClick={()=>clear(false)}>Clear sample comparisons</Button>
        <Button variant="quiet" onClick={()=>setReport(JSON.stringify({
          version:1, webLocks: !!navigator.locks, secureContext:window.isSecureContext,
          webCrypto:!!window.crypto?.subtle, settingsNeedReview:review
        }))}>Show diagnostic summary</Button>
      </div>
      <p role="status">{feedback}</p>
      {report && <div>
        <p>Nothing was sent. Share only this summary and steps using sample data. Keep passphrases, vault IDs, files and screenshots private.</p>
        <code className="break-all">{report}</code>
      </div>}
    </details>
  </GlassSurface>;
}
