# ForkProof · PASS

Virtax 0.1.20 · live control plane

Resource and memory identifiers are consistent aliases. All times and outcomes are observed values. [Operation trace](operations.jsonl) · [Terminal transcript](terminal.txt) · [Experiment guide](../../README.md)

Run `checkout-live` · request `cart-17`

| Path | State | Units | Effects | Invariant violations |
| --- | --- | ---: | ---: | --- |
| A | delivered | 9 | 1 | none |
| B | duplicated | 8 | 2 | at-most-once, logical-conservation |
| C | recovered | 9 | 1 | none |
| cold | idle | 9 | 1 | none |
| source | waiting | 9 | 1 | none |

Waiting nonce `process-original` · queue `pending-1` · source checks 24.

Stable, 1-minimal suffix `drop → legacy` · 18 samples across 9 candidates. No global optimality claim.

Cleanup verified · zero resources.

Milliseconds from capture to ready and from each branch allocation to probe

```json
{
  "branches": {
    "A": 3834,
    "B": 3579,
    "C": 3925,
    "cold": 4793,
    "trial1": 3659,
    "trial2": 3731,
    "trial3": 4285,
    "trial4": 4078,
    "trial5": 3739,
    "trial6": 4423,
    "trial7": 3949,
    "trial8": 3757,
    "trial9": 3932,
    "trial10": 3941,
    "trial11": 4316,
    "trial12": 3835,
    "trial13": 3932,
    "trial14": 4496,
    "trial15": 4261,
    "trial16": 4050,
    "trial17": 3668,
    "trial18": 3655
  },
  "captureToReady": 1550
}
```

Archived evidence · [scenario](scenario.json) · [reduced case](reduced.json) · [timestamped live terminal](terminal.jsonl) · [full JSON](report.json) · [SDK inventory](cluster.json) · [validation](validation.json)
