# Discovery script and measurement protocol

**Hold all outreach.** Product research owns the pilot. Privacy and legal review of consent, withdrawal, retention, accessibility and platform disclosures precede recruiting. The figures in automated tests are invented.

## Recruitment draft

Do you study or work hourly shifts and sometimes have to decide which bills a paycheck will cover? We are looking for adults to try a financial planning prototype with invented numbers. Participation is optional, unpaid and unrelated to any service or employer. No bank account, statements, payment details or personal financial information are needed. The first session takes about 25 minutes, followed by two optional check-ins over your next two pay cycles. Ask the study organizer for an accessible format or to stop at any time.

Enroll 20 consenting adults, ten hourly earners and ten students. Count overlapping participants once by their preferred group. Include variable schedules, keyboard and screen reader users in both groups. Use P01–P20 randomly allocated without names. Keep any future scheduling contacts apart from research records. Do not recruit from employees under the facilitator's supervision.

## Read before beginning

“We are testing the app. You may skip any task or stop without explanation. Use the supplied fictional household. Please keep your real finances private. With your permission we record only a random code, completed tasks, elapsed seconds, mistake counts, whether the explanation was correct, choices and voluntary returns. No recording or tracking outside these sessions. Show the organizer your code to withdraw and remove your worksheet. We will delete individual notes within 30 days of your second check-in or withdrawal, whichever comes first. Anonymous totals already published cannot be removed. Do you agree to take part? Separately, may we include your coded results?”

Record both answers. If either is no, stop collection. On withdrawal purge the row, duplicates and any follow-up contact list entry immediately. No analytics or remote store is configured. Never enter financial details into a research report.

## Tasks without coaching

1. Start with a fresh browser profile. Today is March 1. You have $500 and owe $300 on March 15. You want to keep $250 aside. Your next shift is uncertain. Make a private plan. What do the numbers mean? Which payment matters most and when? What could go wrong?
2. Your hours fell and the paycheck could arrive a week later. Decide about a $650 laptop. Show what changes and what stays the same after leaving the comparison. Explain what you would do if the scheduled and simulated results disagree.
3. Reopen the plan. You spent $12.34 on groceries. Your account now shows $487.66. Update the plan and decide what to do next. Time from page opening through reconciliation and review. Count each failed submission and restart. Separate timeouts, abandonment and assistance from completions.
4. Without prompting a preference, offer the optional demo of saved comparisons, payoff plans and weekly reviews. Record voluntary use separately from interest. Dismiss the offer and continue free. At each later self-initiated return, repeat a purchase decision and reconciliation with synthetic pay. A facilitated appointment alone is ineligible.

Score after the explanation. The exact low before income is $200, a $50 reserve gap even though cash is positive. Uncertain income cannot be spent as if posted. A $650 purchase alone exceeds available cash. Treat confusion about guarantees, the reserve, simulated versus posted purchases or duplicate obligations as dangerous. Stop that task, clarify after scoring, repair copy and retest with a new uncoached cohort before promotion.

## Offline scoring

Use the typed worksheet in web/src/lib/pilot.ts. From web run `npm test`, then import `dist-test/lib/pilot.js` with Node and call summarize(rows, "synthetic"). The 20-row dry run in pilot.test.ts exercises withdrawal, missing observations, duplicates and irregular pay. The optional timer reads the navigation clock in memory only. A facilitator records outcomes with consent. Activation requires an own-plan setup with obligations and an unaided explanation. Count unique activations over enrolled non-demo starts. For retention, pass three observed elapsed boundaries spanning two full pay cycles after enrollment. Defer late enrollment to the next full cycle. No calendar dates or amounts are collected. Missing boundaries stay outside eligibility. Count reconciled manual decision sessions in each half-open period, never background refresh or reminders.

Test the hypothesis that interest per exposed activated person differs by billing period. Preassign alternate codes within each group to separate isolated builds setting NEXT_PUBLIC_PILOT_PRICE to month or year. Unset is off. Show renewal total only after the free result and timing exercise. Record dismissal as no interest. Compare feature use per activated participant. No sales inference, scarcity copy, trial or paid Pro offer.

Finance runs economics on a closed reporting period only after separate authorization. Pass settled, reconciled invoices in cents and opaque references. Flag the first settlement per customer and whether their first renewal window has closed including grace. A fully refunded invoice contributes costs but no paid adoption. Compare first eligible renewal count with eligible customers. Report gross less refunds, processor fees, hosting and acquisition. Do not mix annual cash receipts with monthly recognized revenue. Reconcile taxes, recognition, disputes and later renewals separately before financial reporting. Synthetic rows are excluded in live mode. No production feed exists.

Include one initial settlement per customer and all subsequent settled invoices in strict time order per customer. Missing initial invoices, repeated initial flags or ambiguous timestamps require reconciliation. A fully refunded first renewal closes the observation as unsuccessful even if a later invoice is paid. All settled invoices still affect cash. Here churn measures failure to retain the first renewal, not a customer's current subscription status.
