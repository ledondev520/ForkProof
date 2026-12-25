// Read the archived checkout run only. No SDK, simulator or cluster connection.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkpoint, coldControl, duplicate, outcome, shrink, violations } from '../src/model.ts'

const folder = new URL('../examples/real-virtax-0.1.20-run/', import.meta.url)
const text = name => readFileSync(new URL(name, folder), 'utf8')
const json = name => JSON.parse(text(name + '.json'))
const lines = name => text(name + '.jsonl').trim().split('\n').map(line => JSON.parse(line))
const r = json('report')
const { checkout, storage, outerCleanup } = json('validation')
const { verified } = checkout
const cluster = json('cluster')
const operations = lines('operations')
const terminal = lines('terminal')
const transcript = new Set(text('terminal.txt').split('\n'))
const { entries } = r.journal
const { cut, paths, scenario, trials } = r

assert.equal(r.mode, 'virtax')
assert.equal(r.target, '0.1.20')
assert.ok(r.passed && r.cleanup.clean && !r.error)
assert.deepEqual(scenario, json('scenario'))
checkpoint(cut, scenario.request)
assert.deepEqual(r.source, cut)
assert.equal(r.sourceChecks, verified.sourceChecks)
assert.equal(r.sourceChecks, trials.length + Object.keys(paths).length + 2)
assert.equal(r.timingsMs.captureToReady, verified.cutToPointMs)
const resumed = [paths.A, paths.B, paths.C, ...trials]
for (const branch of resumed) assert.deepEqual(branch.initial, cut)
assert.equal(resumed.length, verified.initialRAMMatched)
console.log('ARCHIVED VIRTAX ' + r.target + '  |  read-only analysis')
console.log(resumed.length + ' resumes match the entire cut, including the pending reply.')
for (const name of ['A', 'B', 'C', 'cold']) {
  const { initial, final, violations: recorded } = paths[name]
  if (name === 'cold') {
    coldControl(initial, cut)
    assert.deepEqual(final, initial)
  } else {
    outcome(name, final, cut)
    assert.deepEqual(paths[name].events, scenario.branches[name])
  }
  assert.deepEqual(violations(final, scenario.request), recorded)
  console.log(name.padEnd(5), final.phase.padEnd(11), final.units, 'left |',
    'orders:', final.orders.length, '|', r.timingsMs.branches[name], 'ms to probe')
}

// Let the real reducer choose its next candidate from the recorded verdicts.
let used = 0
const replay = await shrink(scenario, async events => {
  const sample = trials[used++]
  assert.deepEqual(sample.events, events)
  assert.deepEqual(sample.trace.map(t => t.event), events.slice(0, sample.invalidAt))
  if (sample.invalidAt !== undefined) {
    assert.ok(!sample.final && sample.invalidAt < events.length)
    return 'invalid'
  }
  assert.deepEqual(sample.final, sample.trace.at(-1)?.state ?? cut)
  const faults = violations(sample.final, scenario.request)
  assert.deepEqual(faults, sample.violations)
  if (faults.length === 0) return 'different'
  assert.deepEqual(faults, duplicate)
  assert.equal(sample.final.units, 8)
  assert.equal(sample.final.phase, 'duplicated')
  return 'duplicate'
})
assert.equal(used, trials.length)
assert.deepEqual(replay, r.reduction)
assert.ok(replay.oneMinimal)
assert.deepEqual(json('reduced'), { ...scenario, branches: { ...scenario.branches, B: replay.events } })
assert.deepEqual(checkout.candidateChecks.map(c => [c.events, c.observed]),
  replay.attempts.map(c => [c.events, c.samples]))
console.log(used, 'samples |', replay.attempts.length, 'candidates | 1-minimal', JSON.stringify(replay.events))

// Cross-reference the journal, device attachments, point and independent SDK reads.
const [point] = storage.points
assert.ok(point.ready && storage.points.length === 1)
assert.deepEqual(Object.values(point.disks).sort(), [...r.journal.frozen].sort())
assert.deepEqual(storage.rows.filter(d => d.ready && d.frozen).map(d => d.id).sort(), [...r.journal.frozen].sort())
assert.equal(new Set(entries.map(e => e.id)).size, entries.length)
for (const [kind, total] of Object.entries(verified.objectsCreatedAndReleased)) {
  assert.equal(entries.filter(e => e.kind === kind).length, total)
}
for (const item of entries) {
  assert.ok(item.removed)
  const steps = operations.filter(op => op.kind === item.kind && op.op === item.name)
  assert.deepEqual(steps.map(op => op.method), ['create', 'ready', 'remove'])
  assert.ok(steps.every(op => op.ok))
  const [create, ready] = steps
  assert.equal(ready.id, item.id)
  if (item.kind === 'point') assert.equal(item.id, point.id)
  if (item.kind === 'machine') {
    const { scope } = item
    const expected = scope === 'source' || scope === 'cold' ? undefined : point.id
    assert.equal(create.point, expected)
    if (scope !== 'source') {
      const path = paths[scope] ?? trials.find(t => t.scope === scope)
      assert.equal(path.vm, item.id)
    }
    const local = entries.filter(e => e.scope === scope)
    const nic = ready.devices.find(d => d.kind === 'net')
    assert.equal(nic.egress, false)
    assert.equal(nic.network, local.find(e => e.kind === 'network').id)
    for (const role of ['boot', 'data']) {
      const block = ready.devices.find(d => d.kind === 'block' && d.name === role)
      const disk = local.find(e => e.kind === 'disk' && e.id === block.disk)
      const origin = operations.find(op => op.method === 'create' && op.op === disk.name)
      assert.equal(origin.copy, scope === 'source' ? undefined : point.disks[role])
    }
  }
}
assert.equal(operations.filter(op => op.error === 'invalid-event').length, r.samples.invalid)
assert.ok(terminal.every(([time, line], i) =>
  (i === 0 || time >= terminal[i - 1][0]) && transcript.has(line)))
assert.equal(terminal.at(-1)[1], 'inventory empty')
const empty = counts => Object.values(counts).every(n => n === 0)
for (const phase of ['baseline', 'smoke', 'checkout', 'closing', 'final']) {
  assert.ok(empty(cluster[phase].rows))
}
assert.deepEqual(cluster['checkout-point'].rows, checkout.inventoryWithPoint)
assert.deepEqual(cluster.checkout.rows, checkout.afterCleanup)
assert.equal(cluster.final.utc, outerCleanup.finalInventoryUTC)
assert.ok(outerCleanup.verifiedBeforeDelete && cluster.final.utc < outerCleanup.deleteRequestUTC)
assert.ok(outerCleanup.deleteRequestUTC < outerCleanup.deleteCompletedUTC && outerCleanup.deleteExit === 0)
assert.ok(outerCleanup.postDelete.length && outerCleanup.postDelete.every(check =>
  check.utc > outerCleanup.deleteCompletedUTC && empty(check.delta)))
assert.ok(Object.values(outerCleanup.independent.matchesBaseline).every(Boolean))
console.log(r.sourceChecks, 'unchanged source probes |', operations.length, 'recorded operations')
console.log('Cluster empty before host deletion. Host inventory returned to baseline.')
