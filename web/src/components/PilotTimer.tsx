"use client";

import { useState } from "react";
import { offers } from "@/lib/billing/offers";
import { Button, GlassSurface } from "./ui";

export function PilotTimer({hasResult}: {hasResult:boolean}) {
  const [elapsed, setElapsed] = useState<number>();
  const [enrolled, setEnrolled] = useState(false);
  const [choice, setChoice] = useState("");
  const offer = process.env.NEXT_PUBLIC_PILOT_PRICE;
  const experiment = offer === "month" || offer === "year" ? offers[offer] : null;
  return <GlassSurface tier="standard">
    <details>
      <summary className="cursor-pointer py-3 font-semibold">Time a daily check-in</summary>
      <p>Optional exercise. Time starts when this page loads. Record a purchase, match your balance, then review the low point.
        Only elapsed time and your choices appear here. Nothing is sent or saved.</p>
      {!enrolled ? <Button onClick={()=>setEnrolled(true)}>Use the local timer</Button> :
        <div className="space-y-3">
          {elapsed === undefined ? <Button onClick={()=>setElapsed(Math.ceil(performance.now()/1000))}>Finish check-in</Button> :
            <p role="status">Time since opening the page, including pauses, was {elapsed} seconds.</p>}
          {hasResult && elapsed !== undefined && experiment && <div className="space-y-2">
            <p>Research only. No charge or enrollment. Would you consider saving comparisons and checking what changed since last week?</p>
            <p>{experiment.label} Example only. Starting January 15, 2027 would make the next charge
              due {offer === "month" ? "February 15, 2027" : "January 15, 2028"}. Cancel in Manage subscription
              before then to stop renewal. Free planning and records stay available.</p>
            {choice ? <p role="status">{choice}</p> : <>
              <Button variant="quiet" onClick={()=>setChoice("Interested in Plus. Your free plan is unchanged.")}>Interested</Button>
              <Button variant="quiet" onClick={()=>setChoice("Continuing free.")}>Stay free</Button>
            </>}
          </div>}
          <Button variant="quiet" onClick={()=>{setElapsed(undefined);setEnrolled(false);setChoice("");}}>Clear exercise</Button>
        </div>}
    </details>
  </GlassSurface>;
}
