"use client";

import { useReducer } from "react";
import { exercise, initial, permitted, endDate, type Action } from "../lib/billing/exercise";
import { offers } from "../lib/billing/offers";
import { Button, Panel } from "./ui";

const date = (time: number) => new Date(time).toISOString().slice(0, 10);

export function SubscriptionExercise() {
  const [state, dispatch] = useReducer(exercise, initial);
  if (process.env.NEXT_PUBLIC_BILLING_LAB !== "demo") return null;
  const { now, signedIn, checkout, receipt, choice, consent, change } = state;
  const plus = permitted(state, "weeklyReview");
  const button = (action: Action, label: string) =>
    <Button type="button" variant="quiet" onClick={() => dispatch(action)}>{label}</Button>;
  const next = plus && receipt ? receipt.until : now;
  return <Panel title="Subscription practice" tier="standard"
    lede="Fictional account and dates. No real purchases, charges or account changes. Leaving Advanced resets this exercise.">
    <div className="space-y-4 text-sm break-words">
      <div role="status">
        <p className="font-semibold">{date(now)} · {plus ? "Sample Plus" : "Free"} · {state.notice}</p>
        <p>Read saved results and export {permitted(state, "readSaved") && permitted(state, "export") ? "available" : "unavailable"}.</p>
        {signedIn && receipt && <p>
          {receipt.interval === "year" ? "Annual" : "Monthly"} plan · {receipt.status} · {" "}
          {receipt.status === "active" ? "Renews" : plus ? "Ends" : "Ended"} {date(receipt.until)}
          {receipt.status === "active" && " · " + offers[change ?? receipt.interval].label}
        </p>}
      </div>
      {!signedIn ? button("signIn", "Sign in to sample account") : <>
        {checkout !== "idle" ? <div className="flex flex-wrap gap-2">
          {checkout === "pending" ? button("return", "Simulate checkout return") : button("verify", "Simulate verified payment")}
          {button("decline", "Simulate declined payment")}
          {button("abandon", "Abandon checkout")}
        </div> : <>
          {(!plus || receipt?.status === "active") && <fieldset className="min-w-0 space-y-2">
            <legend className="font-semibold">{plus ? "Change at next renewal" : "Try Plus with a saved comparison and weekly reviews"}</legend>
            {(["month", "year"] as const).map(interval =>
              <label key={interval} className="flex min-h-11 items-center gap-2">
                <input type="radio" name="sample-period" checked={choice === interval} onChange={() => dispatch(interval)} />
                {offers[interval].label}
              </label>)}
            {(!plus || choice !== (change ?? receipt?.interval)) && <>
              <p>Starts {date(next)}. Next renewal {date(endDate(next, choice))}. Cancel here before renewal to avoid another charge.</p>
              <label className="flex min-h-11 gap-2 items-center">
                <input type="checkbox" checked={consent} onChange={event => dispatch(event.target.checked ? "consent" : "withdraw")} />
                I agree to the sample price and automatic renewal.
              </label>
              <Button type="button" disabled={!consent} onClick={() => dispatch("submit")}>
                {plus ? "Confirm sample plan change" : "Start sample checkout"}
              </Button>
            </>}
          </fieldset>}
          {plus && <div className="flex flex-wrap gap-2">
            {receipt?.status === "canceling" ? button("expire", "Advance to end date") : <>
              {button("cancel", "Cancel sample renewal")}
              {button("renew", "Simulate next renewal")}
              {button("failRenewal", "Simulate failed renewal")}
            </>}
            {button("refund", "Simulate full refund")}
          </div>}
        </>}
        {button("signOut", "Sign out of sample account")}
      </>}
      <div>{button("reset", "Reset subscription practice")}</div>
    </div>
  </Panel>;
}
