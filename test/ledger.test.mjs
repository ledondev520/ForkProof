import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { Checkout, Ledger } from '../guest/ledger.mjs'
import { sandbox, service } from './guest-process.mjs'

test('SIGKILL at checkpoint, new process reopens the very same WAL', {timeout:15000}, async t => {
  const env = sandbox(t)
  const {child,send} = await service(t,env)
  const before = send('commit')
  child.kill('SIGKILL')
  await once(child,'exit')
  assert.ok(statSync(env.FP_DB+'-wal').size > 32)
  for (const suffix of ['','-wal','-shm']) {
    const bytes = readFileSync(env.FP_DB+suffix)
    for (const privateValue of [before.nonce,before.pending[0].pending_reply_id])
      assert.equal(bytes.includes(privateValue),false)
  }
  const cold = (await service(t,env)).send('probe')
  assert.notEqual(cold.nonce,before.nonce)
  assert.deepEqual(cold.pending,[])
  assert.equal(cold.seq_counter,0)
  assert.equal(cold.units,9)
  assert.deepEqual(cold.orders,before.orders)
  assert.deepEqual(cold.responses,before.responses)
})

test('invalid and out-of-order commands never advance the state', t => {
  const app = new Checkout(sandbox(t).FP_DB)
  t.after(() => app.ledger.close())
  assert.throws(() => app.dispatch('commit',''))
  const initial = app.dispatch('commit','x')
  for (const a of ['commit','safe','legacy','missing']) assert.throws(() => app.dispatch(a,'x'))
  assert.throws(() => app.dispatch('drop','y'))
  assert.deepEqual(app.dispatch('probe'),initial)
  app.dispatch('drop','x')
  assert.throws(() => app.dispatch('deliver','x'))
  assert.throws(() => app.dispatch('safe','y'))
  app.dispatch('safe','x')
  assert.throws(() => app.dispatch('legacy','x'))
})

test('stock exhaustion rolls the transaction back', t => {
  const store = new Ledger(sandbox(t).FP_DB)
  t.after(() => store.close())
  for (let i=0; i<10; i++) store.apply('sale-'+i,'safe')
  assert.throws(() => store.apply('extra','safe'), /sold out/)
  assert.equal(store.apply('sale-0','safe').n,1)
  assert.equal(store.read().orders.length,10)
  assert.equal(store.read().units,0)
})

for (const pre of [false,true]) test('8 independent SQLite connections race on ' + (pre?'retry':'first use'), {timeout:15000}, async t => {
  const file = sandbox(t).FP_DB
  const store = new Ledger(file)
  t.after(() => store.close())
  if (pre) store.apply('race','safe')
  const barrier = new SharedArrayBuffer(4)
  const workers = Array.from({length:8}, () => new Worker(new URL('./race.mjs',import.meta.url),{workerData:{file,barrier}}))
  t.after(() => Promise.all(workers.map(w => w.terminate())))
  await Promise.all(workers.map(w => once(w,'message')))
  const receipts = workers.map(w => once(w,'message'))
  const flag = new Int32Array(barrier)
  Atomics.store(flag,0,1)
  Atomics.notify(flag,0)
  for (const [r] of await Promise.all(receipts)) assert.deepEqual(r,{n:1,remaining:9,request:'race'})
  assert.equal(store.read().units,9)
  assert.equal(store.read().orders.length,1)
  assert.equal(store.read().responses.length,1)
})
