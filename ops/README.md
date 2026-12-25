# Running ForkProof

The [offline commands](../README.md#try-it-offline) work without an SDK install. To inspect live results without running any guests, use `npm run evidence`. The rest of this guide covers a **new experiment** on a dedicated Virtax host you already control.

## Prepare one host

1. Follow the [Virtax single-server guide](https://docs.virtax.dev/setup/install/one-server) for release **0.1.20**. Use Linux 6.17 or newer with working KVM, systemd and glibc 2.34+. A virtualized host must expose nested KVM. Use a private controller, one healthy worker and no public ingress. Check `/dev/kvm`, the loaded `virtax_host` module and its ABI (2 in the recorded run).
2. Allow space for the write-back store **as well as** the disk pool. The measured host put a sparse 64 GiB pool and a separate write-back directory on a 100 GiB filesystem. Check actual free space on the store's filesystem after pool creation. On this release a low-space reserve of 20 GiB can hold boot writes. Leave room for the workload above that reserve.
3. The worker must be able to import `docker.io/library/node:24.12.0-bookworm-slim`. The source and cold boot execute an inline bootstrap containing [these guest files](../guest/). A resumed machine inherits the original program. The worker's image pull is separate from the no-egress policy on the guest NICs.
4. Use Node.js 24.12+ and install the official `vx` 0.1.20 CLI on the controller. Verify the release against its published checksums. From the repository root run the following to install the locked SDK and check its exports and local CLI flags.

```sh
npm ci --ignore-scripts
node ops/check-runtime.mjs
```

For an optional wire-level test, run `node ops/verify-sdk.mjs` while controller loopback port 7400 is **free** and before any forwarding. It runs the SDK's synthetic test service and `vx` on loopback. It does not exercise KVM. Skip this step when the real API already occupies that port.

## Connect privately

For the setup below the control service must listen only on loopback port 7400. Check the actual listeners on the host, including any secondary API address created by the installer. The default installer template alone does not guarantee a loopback-only service. Avoid publishing the control socket.

Run the controller on that host or forward the port from a trusted workstation. With an existing SSH configuration and verified host key, the forwarding command in a separate terminal is

```sh
ssh -NT -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:7400:127.0.0.1:7400 "$VIRTAX_SSH_HOST"
```

Supply `VIRTAX_API_KEY` through a private environment or secret manager. The SDK uses port 7400 for the loopback host. Set the host without a port. Keep the key out of shell history, logs and the repository.

```sh
export VIRTAX_API=127.0.0.1
npm run real
```

The controller checks the CLI, SDK and cluster build. It uses synthetic data only. Allow the command to finish cleanup. The full scenario ran in about 4 minutes 20 seconds on the recorded host. A failed live operation cannot produce a simulated success.

| Alternate input | Command | What to expect |
| --- | --- | --- |
| Short smoke profile | `npm run real -- scenarios/smoke.json` | Same main paths, two baseline trials, no minimality claim |
| Reduced checkout | `npm run real -- examples/real-virtax-0.1.20-run/reduced.json` | A new capture and a two-event B, then both deletion tests |
| Local variation | `npm run demo:sim -- scenarios/checkout.json` | Same branch policy on a local SQLite database, no SDK |

Each live command creates its own run. The source and one current branch can be live together. A full run creates 23 microVMs cumulatively. Never retry a launch with uncertain cleanup.

## Read results and recover

The controller prints its run tag and writes files under `runs/<tag>/`. Check `report.md`, `report.json` and `reduced.json`. In the default profile, B must report two violations and stock 8. A, C, cold and source must all show 9. Check `cleanup.clean`, both empty lists in `cleanup`, and the source observations.

The controller saves each creation intent to `journal.json` before issuing it. On a lost acknowledgement it reconciles by label, name and known identity. It removes branches first, then the point and source resources. Point removal releases frozen disks. A cancellation still allows cleanup to run. If the connection fails, inspect the journal and compare the actual cluster inventory, including frozen disks, before acting.

Only use a trusted private journal from the **same** cluster. With `LIVE_RUN_TAG` set to your own run tag and the original connection restored, resume cleanup with

```sh
node src/main.ts recover "runs/$LIVE_RUN_TAG/journal.json"
```

Recovery acts on matched resources. It does not rerun the checkout. The run-scoped audit checks tracked IDs and labels. On a dedicated cluster, separately verify that all machines, points, writable disks, frozen disks and networks have returned to baseline before retiring any host. The archive contains anonymized observations and cannot be used for recovery.

## Inspect the recorded experiment

- [Controller report](../examples/real-virtax-0.1.20-run/report.json) includes every starting state, transition, rejected event position, reduction and final source state. The resource journal inside the report uses aliases.
- [Operation trace](../examples/real-virtax-0.1.20-run/operations.jsonl) contains 381 selected controller operations. `utc` is the observation time and `ms` is the duration of the individual call. The first boot disk's wait returned the earlier object with `ready: false`. The independent [disk read](../examples/real-virtax-0.1.20-run/validation.json) shows it ready. The six `invalid-event` rows are expected rejections during reduction.
- [Terminal events](../examples/real-virtax-0.1.20-run/terminal.jsonl) use seconds from the recording process start. The last event precedes process exit. The controller's wall time includes exit and cleanup. [Cluster inventories](../examples/real-virtax-0.1.20-run/cluster.json) are independent reads. Each resource class was listed separately, so in-flight counts need not be atomic.
- [Validation](../examples/real-virtax-0.1.20-run/validation.json) includes timings, device relationships, candidate verdicts and the inner-to-outer cleanup sequence. The outer counts are changes relative to an existing baseline. The archive reader cross-checks internal consistency. It cannot attest to the provenance of a third-party copy.

## Optional scripts

`ops/test.sh` runs the two offline test suites concurrently. `python3 -B ops/privacy.py .` scans a clean checkout before local runs or dependency installation. The scan covers the published tree and skips the root Git metadata directory. Keep live journals, API keys, raw logs, billing data and installation state private.

To retain timed terminal observations for **your own** live run, use a Bash pipeline with `set -o pipefail` and `npm run real | python3 -B ops/record.py capture` in place of the ordinary live command. The recorder stores allowlisted lines in the private run folder. Review the lines before sharing. `ops/demo.sh` is an optional local FFmpeg editor for a completed recording.

The remaining host-management scripts are separate from the controller. `bash ops/gcp_session.sh --dry-run` only prints an example plan, using historical sizing and illustrative budget inputs. This is the only mode used in the tests. The optional provider launcher, supervisor, disk preparation, installer and idle guard can incur charges, format a dedicated blank device, power off or delete a host when run in live mode. They require separate operator configuration including the image publisher, SSH identity, storage and private networking. They do not reproduce the recorded host's additional loopback-only configuration. They are unnecessary for all three npm workflows on a prepared host.
