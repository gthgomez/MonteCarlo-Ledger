# Kotlin cross-engine baseline

Android [`ContractEmitTest`](https://github.com/gthgomez/MonteCarloLedger-Android/tree/54036b99739ea30a003689883e9db20409f3ea93/app/src/test/java/com/montecarlo/ledger/contract)
emits the 42 results for [contract 3.0](https://github.com/gthgomez/MonteCarlo-Ledger/tree/81b3f56db772f0561489d006bf99bf79876ac6ba/contracts).
The conformance workflow pins that Android revision and checks fresh results against
Python. The prior 38 canonical results are unchanged. The four new cases verify signed
corrections, legacy replay and surprise ordering after out-of-window entries.

These files support the fast conformance job without an Android toolchain.
The comparer checks canonical JSON values independently of indentation or key order.

Refresh procedure: in the Android repo run
`./gradlew :app:testDebugUnitTest --tests "com.montecarlo.ledger.contract.ContractEmitTest"`,
then copy `app/build/contract-results/*.json` here in the same PR that re-pins the
contract revision.
