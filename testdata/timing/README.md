# Pay timing checks · MC2-06–10

Use synthetic inputs only. From the repository root, with the development environment active, run

```sh
python scripts/calibrate.py
python -m scripts.timing_report
python -m pytest -q tests/test_calibration.py tests/test_pay_timing.py
cd web && pnpm test
```

## Original failure

The release at `8fa17037624ccfef0c12d2eed7a1db2050f12f48` started with $100, expected $300 on day two, owed $250 on day three and reserved $50. On time, the balance goes from $100 to $400 to $150. Three days late, it goes from $100 to −$150 to $150. The low falls $200 below reserve. Each method missed all three delayed weekly breaches and no on-time cases. The 21 daily forecasts per arm had no misses because later mornings already included the missing pay in opening cash. Keep these time scales separate.

## What the warning means

The browser keeps the seeded model unchanged. Starting at or above reserve, it separately tests a three-day delay of each scheduled paycheck across the plan and no unposted pay clearing in the first seven days or shorter plan. Recorded deposits and corrections stay in place. The first threatened debit identifies the conditional balance and gap. That balance can fall further at later bills. If timing creates a breach or advances it to an earlier debit, including one on the same day, the app withholds the spending amount and keeps the dated schedule. If the plan stays funded, reduced room can still cap the planning margin. The entered-date model estimate remains separately labeled.

For example, $505 covers a $325 loan and $58 water bill with $122 remaining, even without pay. Keeping $50 leaves $72. Spending $80 before pay clears would leave $42, an $8 gap. The linked-debt tests also check that $500 less one $300 obligation leaves $200, while two independent obligations leave −$100. Exactly $200 meets a $200 reserve with no room left.

## Frozen comparison

`weekly.json` contains ten fictional schedules issued before looking at the matching posting sequences in the scorer. The regression test pins the original fixture bytes. Each schedule has one or more ordered outcomes, including same-day debit-first processing. Frequency labels exercise the browser adapter. Each seven-day snapshot has at most one check per job. These are constructed contrasts, so repeated outcomes of one schedule share a forecast. They cannot establish real-world accuracy.

The following pairs count **missed breaches / warnings on nonbreaches**. Their denominators are breaches and the remaining outcomes respectively. The final column counts amounts withheld by the broader conditional rule out of all outcomes. Reserve equality is a nonbreach. The simulation can still warn when its sampling floor falls below reserve.

| Family | Outcomes | Breaches | Schedule | Simulated P10 | Three-day delay | First week without pay | Withheld |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Weekend | 3 | 2 | 2 / 0 | 2 / 0 | 0 / 1 | 0 / 1 | 3 |
| Same day | 2 | 1 | 1 / 0 | 1 / 0 | 0 / 1 | 0 / 1 | 2 |
| Split pay | 3 | 1 | 1 / 0 | 1 / 0 | 0 / 2 | 0 / 2 | 3 |
| Two jobs | 3 | 1 | 1 / 0 | 1 / 0 | 0 / 2 | 0 / 2 | 3 |
| Joint delay | 2 | 1 | 1 / 0 | 1 / 0 | 1 / 0 | 0 / 1 | 2 |
| No income | 1 | 1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 |
| Funded | 2 | 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 |
| Funded without pay | 1 | 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 |
| Reserve boundary | 1 | 0 | 0 / 0 | 0 / 1 | 0 / 1 | 0 / 1 | 0 |
| Bill before pay | 1 | 1 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 |
| **Total** | **19** | **8** | **6 / 0** | **6 / 1** | **1 / 7** | **0 / 8** | **13** |

Both stress rules retain the sampling guard. Delay alone issued 8/19 amounts and missed the case where neither job paid. The broader rule issued 6/19 amounts. Seven warnings on nonbreaches came from inputs identical to a breach, and one came from the simulation near the reserve boundary. These warnings describe a dependency even when the deposit ultimately arrives.

The schedule and simulation each issued 19 forecasts and covered 9 observed lows in their inclusive P10–P90 intervals. Brier scores were 6/19 and 787501/2375000. Mean absolute errors of predicted medians were 148000/19 and 147955/19 cents respectively. The report includes exact scores by family. Conditional warnings make no probability forecast.

A separate exploratory check deducts $80 at opening, before any bank posting, across the same cases. Delay alone missed 3/15 breaches. The broader warning missed 0/15 and warned on 3/4 nonbreaches. This check uses the same schedules and assumes the same later debits. Longer delays outside the first week, unentered bills, other spending changes and representativeness remain unproven. Further predictive claims require separate consented, time-ordered validation.
