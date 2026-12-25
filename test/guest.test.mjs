import test from 'node:test'
import assert from 'node:assert/strict'
import { sandbox, service } from './guest-process.mjs'

for (const [branch,actions,units,n] of [
  ['A',['deliver'],9,1], ['B',['drop','legacy'],8,2], ['C',['drop','safe'],9,1]
]) test('OCI entry point and socket path ' + branch, {timeout:15000}, async t => {
  const {send} = await service(t,sandbox(t))
  assert.equal(send('probe').units,10)
  const saved = send('commit')
  assert.equal(saved.phase,'waiting')
  assert.equal(saved.units,9)
  assert.equal(saved.seq_counter,1)
  assert.equal(saved.pending.length,1)
  assert.ok(saved.pending[0].pending_reply_id)
  assert.deepEqual(send('probe'),saved)
  const result = actions.map(send).at(-1)
  assert.equal(result.units,units)
  assert.equal(result.reply.n,n)
  assert.equal(result.pending.length,0)
  assert.equal(result.responses.length,1)
  assert.equal(result.nonce,saved.nonce)
  if (branch !== 'B') assert.deepEqual(result.reply,saved.pending[0].receipt)
})
