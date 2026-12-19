# Subscription test boundaries

Live billing stays disconnected from the application. There is no public checkout, webhook route, service credential, production database migration, or automatic provider request. The test adapters are development code. They need no real account for the test suite.

## Exercising the contracts

In `web`, run `pnpm test`. For a focused rerun after compilation use
`node --test dist-test/lib/__tests__/billing.test.js`. The tests supply fake HTTP to Stripe's SDK and fake responses shaped like Android Publisher subscriptionsv2. Stripe's webhook verification uses a locally generated fixture signature. The database runs in a disposable local directory.

`web/src/lib/billing/access.ts` owns the feature matrix. From the repository root run
`node --experimental-strip-types scripts/android-tiers.mjs /path/to/MonteCarloLedger-Android`
with Node 22.18+ to refresh the Android copy. Review any diff on both sides. Keep all existing capabilities free. Only new saved comparisons, planning, and automation can use the Plus gate. A downgrade still allows reading and exporting saved work. Pro stays disabled.

## Optional practice screen

Set `NEXT_PUBLIC_BILLING_LAB=demo` for both a local build and its Playwright run. In the sample ledger open **Advanced → Subscription practice**. Without the flag or outside the sample ledger, this screen is absent. Run `pnpm exec playwright test e2e/subscription-exercise.spec.ts` after building with the matching flag. The default test checks absence.

The exercise starts on a fictional January 1, 2030. It uses one in-memory sample account and the shared offer and access rules. Choose a renewal period and explicitly accept the price. A checkout return stays pending until a separate simulated verification. Try abandoning a checkout or declining a payment, switching at the next renewal, signing out and restoring, canceling while prepaid, failing a renewal or refunding immediately. Read and export rights stay visible after downgrade. Leaving Advanced or resetting discards the exercise. No ledger, provider, browser storage, authentication service or payment instrument participates. This simulation cannot unlock any application feature.

## Trust and recovery

- AccountSession takes an already authenticated opaque subject and keeps the entitlement in memory. Switching account or signing out clears it and rejects pending results. No ledger or key belongs in a session. Within a session use monotonic elapsed time and stop at the earlier of the prepaid end and 24 hours from the provider check. Cold starts require online refresh for Plus. Free actions work offline.
- Paid service actions must use TestSubscriptions.require with a verified subject. The service stores only provider, purchase reference (hashed token on Play), subject, revision, status, plan interval, exclusive end and verification timestamp. The database is for isolated tests. Dispose of it after testing. A signed notification only identifies a customer for refresh. Resolve purchase and account through a trusted mapping. Refresh from the provider at restore, periodically, and on notifications. Repeated events update one row. Concurrent stale updates force a fresh query. A checkout redirect has no rights.
- StripeTest accepts only test keys. Derive customer and stable attempt IDs on the server. Require explicit consent before checkout. Its restricted verification model admits only a single full-price single-charge Plus subscription. It checks the current invoice, charge, currency, amount, product metadata, customer and period. A refund including a partial refund blocks this prototype. Portal configuration, taxes, proration, disputes and refund policy require review.
- Android's debug-only PlayClient queries subscriptions and supports acknowledgment. Pass updates to PlayRestore. Only acknowledge a verified, recorded purchase. Retry unacknowledged purchases on reconnect. The Play test adapter expects a test purchase bound to the opaque subject, package com.montecarlo.ledger, product ledger_plus, and base plans month or year. Unknown or pending states cannot unlock Plus. Check the server before showing any offer to avoid selling to existing subscribers.

## Open release gates

Before any activation, qualify real account authentication and relinking, ownership of customer and attempt mappings, cross-device restore and clock changes including suspended devices, deletion and provider retention, provider-side consent records, account management UI and portal behavior. Implement authorized service transport, durable reconciliation jobs and handling of plan replacements. The debug Play SDK launch path stays blocked until license testing is separately authorized and verified. Test provider outages, disputes, refunds, account switching, and reinstall in genuine Stripe sandbox and Play test tracks. No live transaction, sandbox receipt, cross-device integration or renewal evidence is claimed.

TestIdentity stores provider subject links in a separate disposable identity database. It accepts a trusted proof verifier injected by the test. Registration is explicit. Recovery linking requires fresh proof for both identities. Sign-out invalidates one session. Confirmed identity deletion removes all associated links and in-process sessions, leaving separate subscriptions and local records intact. A production provider, multi-process revocation, retention and support for outstanding subscriptions remain release gates.
