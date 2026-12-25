# ForkProof

**One checkout. One live Virtax point. Three answers to “Did I just sell that twice?”**

SQLite has committed order #1. Stock is down from 10 to 9. The receipt is still queued in RAM. If that reply disappears, will a retry sell the same item twice?

ForkProof tests the **committed-but-lost-reply** failure by forking one live microVM three ways. On **Virtax 0.1.20**, whole-machine capture took **1.55 seconds**. Delivery left **9** units, a blind retry left **8**, and an idempotent retry returned receipt #1 with **9** left. Eighteen more forks reduced the failure to two events, **`["drop", "legacy"]`**.

Booting copies of both disks kept the order but lost the pending reply. Virtax preserved both, so we could change only what happened next.

[Read the live report](examples/real-virtax-0.1.20-run/report.md) · [Inspect the timed transcript](examples/real-virtax-0.1.20-run/terminal.jsonl) · [Run on one host](#run-on-one-virtax-host)

## Try it offline

From a fresh checkout on Linux or macOS with Node.js **24.12+**, npm, Python **3.11+** and Bash, run these commands from the repository root. No install step, registry access, account, Docker or KVM is needed. Allow about a second on a recent laptop. Timing varies by machine.

```sh
npm test
npm run demo:sim
```

The 46 tests cover the controller and SQLite guest (35 Node tests) and the operations scripts (11 Python tests). The demo prints a comparison table, the reduced case and a replay command. A **PASS** requires the deliberate bug in B to surface, the other outcomes to match and cleanup to succeed.

You can also inspect the live evidence and replay the shorter input offline.

```sh
# Check the archived live observations against the controller's invariants.
npm run evidence

# Run the two-event counterexample through the simulator.
npm run demo:sim -- examples/real-virtax-0.1.20-run/reduced.json
```

The [simulator](src/mock.ts) runs the real SQLite code. It copies a quiescent database and WAL and models memory with a JavaScript object copy. Its reports say `LOCAL CONTRACT SIMULATION` and store `timingsMs: null`. The [archive reader](ops/evidence.mjs) uses the saved guest observations, operation trace and independent inventories. Neither command calls Virtax.

## What a restart forgets

A disk snapshot can show that the order exists. It cannot tell you whether a live process still has that particular receipt queued. Starting a fresh container from the same image and volume runs initialization again. **The cold boot control tested this directly** on copies of the very same frozen boot and data disks. The ledger survived, the process nonce changed, the sequence counter went from 1 to 0 and the pending queue went from one to zero. There was no longer a reply to drop.

Virtax resumes the CPU and RAM alongside writable copies of both disks. Each warm guest must match the original process nonce, pending reply ID and contents, counter, order, response index and stock **before its first action**. The guest has no command to import a saved queue. Both retry handlers were loaded before capture.

```mermaid
flowchart TD
    ctl["Node controller · SDK and vx"] -->|"one-shot exec"| shop["Source microVM · Unix socket"]
    shop --> db[("SQLite WAL · order 1 · stock 9")]
    shop --> ram["RAM · one unsent receipt"]
    db --> point["One Virtax point · CPU + RAM + two frozen disks"]
    ram --> point
    point -->|"resume"| a["A · deliver · 9 left"]
    point -->|"resume"| b["B · drop + legacy · 8 left"]
    point -->|"resume"| c["C · drop + safe · 9 left"]
    point -->|"disk copies only"| cold["Cold · empty queue · 9 left"]
    point -->|"fresh resume per sample"| trials["18 trials · 5 events to 2"]
    ctl -.->|"24 source rechecks"| shop
```

Each path runs in turn with a private network, guest egress disabled and its own writable disks. The source stays in the waiting state. The controller closes the probe before capture. The checkout waits for an explicit event, so the experiment needs no sleep, open client connection or timing guess.

| Path | Decision after commit | Orders | Stock | Observable result |
| --- | --- | ---: | ---: | --- |
| A | Deliver the pending reply | 1 | 9 | Receipt #1 arrives |
| B | Drop it, retry with `legacy` | 2 | **8** | Receipt #2 for the same request |
| C | Drop it, retry with `safe` | 1 | 9 | The original receipt comes back |
| Cold | Boot both disk copies without the point | 1 | 9 | New process, no pending reply |
| Source | Leave the reply queued | 1 | 9 | 24 checks, zero observed write-through |

**The accounting trap.** In B, eight units plus two recorded orders still equals ten. Count distinct customer requests instead and eight plus one equals nine. The [invariant checks](src/model.ts) flag both a duplicate effect and a missing unit. The [safe handler](guest/ledger.mjs) takes the SQLite writer lock with `BEGIN IMMEDIATE` before looking up the unique request key. Concurrent retries return the first result. Separate tests race eight independent SQLite connections and kill a process at the checkpoint to reopen its WAL.

## Measured on Virtax 0.1.20

One complete checkout run on a single Linux 7.0 host with nested KVM, `virtax_host` ABI 2 and a 64 GiB pool. The source used one vCPU and 1 GiB of RAM. Capture saved a 225,005,568-byte memory layer. These are single-run observations, including controller overhead. A smaller smoke run finished and was cleaned up first.

| Measurement | Recorded value | Interval |
| --- | ---: | --- |
| First guest init | 1.73 s (1,726 ms) | First attempt, excluding image import |
| Whole-VM capture | **1.55 s** (1,550 ms) | Capture request through ready point |
| A | 3.83 s (3,834 ms) | Network allocation through first successful probe |
| B | 3.58 s (3,579 ms) | Same interval |
| C | 3.93 s (3,925 ms) | Same interval |
| Cold boot | 4.79 s (4,793 ms) | Same interval, fresh process |
| Reduction | 187.5 s (187,505 ms) | First trial network creation through final trial network removal |
| Full checkout run | 260.296 s | Controller start through exit, including cleanup |

The three branch times are **per guest** (3.58–3.93 seconds). The controller runs branches serially, then probes the source and releases each branch. The [operation trace](examples/real-virtax-0.1.20-run/operations.jsonl) separates allocation, readiness, guest actions and removal.

### From five events to two

```text
probe → drop → probe → legacy → probe    duplicate in both samples
        drop →         legacy            duplicate in both samples
                       legacy            rejected twice, no loss yet
        drop                             lost twice, no second order
```

The reducer starts each sample from the original point. It tries single deletions and restarts the scan after every successful deletion. All repeats must reproduce the same failure. Across nine candidates sampled twice, **8** produced duplicates, **6** had invalid event order and **4** only lost the receipt. Transport failures abort the experiment. Neither remaining event can be deleted while retaining the failure, so the result is **1-minimal** for this scenario and sample count. This does not establish a global minimum or deterministic CPU replay.

[Original scenario](examples/real-virtax-0.1.20-run/scenario.json) · [Reduced case](examples/real-virtax-0.1.20-run/reduced.json) · [All paths and trials](examples/real-virtax-0.1.20-run/report.json) · [Per-candidate results](examples/real-virtax-0.1.20-run/validation.json)

### What was released

The source, three warm branches, cold control and 18 trials account for **23 microVMs, 46 writable disks and 23 networks**. Removing the **one point** also released its **two frozen disks**. Independent [SDK inventories](examples/real-virtax-0.1.20-run/cluster.json) returned zero for all five categories before the test host was deleted. Separate [host checks](examples/real-virtax-0.1.20-run/validation.json) then showed zero changes from the pre-run baseline for instances, disks, addresses and pending operations. The controller only manages its experiment inside Virtax.

The archive replaces resource IDs, the run tag and random in-memory identifiers with consistent aliases. It retains the measured times, event order, outcomes and resource relationships. The [terminal replay path](examples/real-virtax-0.1.20-run/terminal.txt) points to the included copy. The archive contains no live recovery journal, VM image or credentials.

## How the controller uses Virtax

| Step | Virtax 0.1.20 primitives and responsibilities |
| --- | --- |
| Connect and boot | `connect`, `cluster.version` and `vx version --json` check compatibility. `vx disk from-image` creates the OCI boot disk. `disk.create` allocates 1 GiB for SQLite at `/data`. |
| Observe | `machine.until` and `machine.get` check launch state. `machine.exec` runs a one-shot [client](guest/send.mjs) inside the guest. Only read-only startup probes are retried. |
| Capture | `machine.capture(..., {wait: true})` captures a whole-VM point. `vx point wait` and `point.get` handle a pending point. `vx disk wait` handles a pending disk. |
| Fork | `disk.copy` clones each frozen disk. `image.point` resolves the explicit boot copy. `vx machine create BOOT --point POINT` resumes memory. Cold boot omits `--point` and starts the guest program again. |
| Isolate | `network.create` per guest, `--net eth0=NETWORK`, `--egress eth0=none` and `--block data=DISK:/data` apply from launch. No guest service is exposed. |
| Reconcile | ForkProof journals intents before creates. It uses `list` and `get` to reconcile identity, `machine.stop` and `machine.until` before removal, then resource `remove` and a fresh inventory including `disk.list({frozen: true})`. |

The [adapter](src/plane.ts) owns SDK and CLI calls. The [resource journal](src/resources.ts) checks identity before unwinding in reverse order. A lost acknowledgement triggers a lookup by run label, exact name and known ID. An unresolved create stays visible. The [controller](src/run.ts) never retries a business mutation or silently falls back to simulation.

## Run on one Virtax host

Use an isolated [single-server installation](https://docs.virtax.dev/setup/install/one-server) with Linux **6.17+**, KVM, systemd, glibc 2.34+ and Virtax **0.1.20**. Install the matching `vx` on the controller. The worker needs access to `docker.io/library/node:24.12.0-bookworm-slim`. The controller embeds the guest source on fresh boots, so no custom image push is required.

With the private control API on loopback port 7400 and `VIRTAX_API_KEY` already exported privately, run the following from the checkout. See the [operator guide](ops/README.md) for the tunnel, capacity, smoke profile and recovery.

```sh
npm ci --ignore-scripts
node ops/check-runtime.mjs
export VIRTAX_API=127.0.0.1
npm run real
```

The command creates resources on the configured cluster. It writes the scenario, report, reduced case and private journal to `runs/<tag>/`. To run just the shorter input, use `npm run real -- examples/real-virtax-0.1.20-run/reduced.json`. This starts a **new** experiment with a new point. The original host is gone.

To explore locally, copy [checkout.json](scenarios/checkout.json), move the read-only `probe` events and pass the file to `npm run demo:sim -- FILE`. Use a synthetic request ID, 1–16 events per branch, 2–5 samples per candidate and a maximum of 60 trials. Budget exhaustion is reported separately from a complete reduction.

## Hackathon provenance and license

100% of ForkProof's project code was written during the Virtax Holiday Hackathon. We reused zero pre-hackathon project code. The guest, ledger, controller, Virtax adapter, simulator, reducer, tests, operations scripts, evidence tooling and documentation were all created for this entry.

AI coding assistants helped design the experiment, write and debug code and tests, analyze the recorded run and prepare documentation. The live measurements come from the instrumented Virtax run. The offline simulator produces no hardware timings.

ForkProof is released under the [MIT License](LICENSE). Virtax, the SDK and CLI, Node.js, SQLite, the base image and third-party dependencies retain their own licenses.
