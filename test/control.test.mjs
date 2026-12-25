import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mockPlane } from '../src/mock.ts'
import { experiment, markdown } from '../src/run.ts'
import { newJournal, Resources } from '../src/resources.ts'
import { scenario, violations, shrink, coldControl } from '../src/model.ts'

const plan=JSON.parse(readFileSync('scenarios/checkout.json'))
const small={...plan,maxTrials:2}
function setup(t) {
  const plane=mockPlane()
  t.after(()=>plane.close())
  return plane
}
function clean(plane,r) {
  assert.equal(r.cleanup.clean,true)
  assert.deepEqual(r.cleanup.remaining,[])
  assert.equal(plane.live.size,0)
}

test('end-to-end contract from one point, two independent disks per branch',async t=>{
  const plane=setup(t)
  const r=await experiment(plane,plan)
  assert.equal(r.passed,true)
  assert.equal(r.mode,'local-contract')
  assert.equal(r.timingsMs,null)
  assert.deepEqual(r.source,r.cut)
  assert.equal(r.sourceChecks,24)
  assert.deepEqual(Object.values(r.paths).map(p=>p.final.units),[9,8,9,9])
  assert.deepEqual(r.paths.B.violations,['at-most-once','logical-conservation'])
  assert.deepEqual(r.paths.A.initial,r.paths.C.initial)
  assert.notEqual(r.paths.cold.initial.nonce,r.cut.nonce)
  assert.equal(plane.history.filter(a=>a==='create point').length,1)
  assert.equal(plane.history.filter(a=>a==='resolve point').length,21)
  assert.deepEqual(plane.history.slice(plane.history.indexOf('exec commit'),plane.history.indexOf('create point')),
    ['exec commit','exec probe','create disk','create disk'])
  assert.equal(new Set(r.journal.entries.map(e=>e.id)).size,r.journal.entries.length)
  assert.ok(r.journal.entries.every(e=>e.removed))
  assert.deepEqual(r.reduction.events,['drop','legacy'])
  assert.equal(r.reduction.oneMinimal,true)
  assert.equal(r.reduction.count,18)
  assert.equal(r.trials.length,18)
  assert.ok(r.trials.every(x=>x.initial.nonce===r.cut.nonce))
  assert.match(markdown(r),/LOCAL CONTRACT SIMULATION/)
  assert.match(markdown(r),/node src\/main.ts simulate/)
  clean(plane,r)
})

test('lost acknowledgement reconciles the accepted capture without retry',async t=>{
  const plane=setup(t)
  const create=plane.create.bind(plane)
  plane.create=async (...args)=>{
    const item=await create(...args)
    if (args[0]==='point') throw Error('disconnect')
    return item
  }
  const r=await experiment(plane,small)
  assert.ok(r.passed)
  assert.equal(r.journal.recovered.length,1)
  assert.equal(plane.history.filter(x=>x==='create point').length,1)
  assert.equal(r.reduction.oneMinimal,false)
  clean(plane,r)
})

test('ambiguous creation stays unresolved even when inventory is empty',async t=>{
  const plane=setup(t)
  let count=0
  plane.create=async ()=>{ count++; throw Error('disconnected') }
  const r=await experiment(plane,plan)
  assert.equal(r.passed,false)
  assert.equal(count,1)
  assert.equal(r.cleanup.clean,false)
  assert.equal(r.cleanup.unresolved.length,1)
})

test('timeout aborts accepted capture, independent cleanup still runs',async t=>{
  const plane=setup(t)
  const capture=plane.sdk.machine.capture
  let aborted=false
  plane.sdk.machine.capture=async (...args)=>{
    await capture(...args)
    return new Promise((_,reject)=>args[2].signal.addEventListener('abort',()=>{
      aborted=true
      reject(Error('cancel'))
    }))
  }
  const r=await experiment(plane,plan,{timeout:50})
  assert.equal(r.error,'timeout')
  assert.ok(aborted)
  clean(plane,r)
})

test('interrupt a branch and release all resources even after cancellation',async t=>{
  const plane=setup(t)
  const c=new AbortController()
  const r=await experiment(plane,plan,{signal:c.signal,progress:l=>{
    if (l.startsWith('B |')) c.abort()
  }})
  assert.equal(r.passed,false)
  assert.equal(r.paths.C,undefined)
  clean(plane,r)
})

test('transient socket absence retries only read-only probes',async t=>{
  const plane=setup(t)
  const exec=plane.sdk.machine.exec
  let tries=0
  plane.sdk.machine.exec=async (...args)=>++tries===1?{code:75}:exec(...args)
  const r=await experiment(plane,small)
  assert.ok(r.passed)
  assert.equal(plane.history.filter(x=>x==='exec commit').length,1)
  clean(plane,r)
})

test('guest fault is not counted as a reduced counterexample',async t=>{
  const plane=setup(t)
  const exec=plane.sdk.machine.exec
  let calls=0
  plane.sdk.machine.exec=async (...args)=>{
    if (args[1][2]==='legacy' && ++calls===2) throw Error('disconnect')
    return exec(...args)
  }
  const r=await experiment(plane,plan)
  assert.equal(r.passed,false)
  assert.equal(r.trials.length,1)
  assert.equal(r.reduction,undefined)
  clean(plane,r)
})

test('source write-through fails the run and unwinds the point',async t=>{
  const plane=setup(t)
  const r=await experiment(plane,plan,{progress:l=>{
    if (l.startsWith('A |')) {
      const source=[...plane.live.values()].find(o=>o.name.endsWith('-source-vm'))
      source.app.dispatch('drop',plan.request)
    }
  }})
  assert.equal(r.error,'source-write-through')
  clean(plane,r)
})

test('fork without inherited memory fails before a branch action',async t=>{
  const plane=setup(t)
  const r=await experiment(plane,plan,{progress:l=>{
    if (l.startsWith('point ready')) [...plane.live.values()].find(o=>o.ram).ram.nonce='changed'
  }})
  assert.equal(r.error,'fork-write-through-or-memory-loss')
  assert.equal(plane.history.includes('exec deliver'),false)
  clean(plane,r)
})

test('wrong branch script cannot pass by accident',async t=>{
  const plane=setup(t)
  const r=await experiment(plane,{...plan,branches:{...plan.branches,B:['drop','safe']}})
  assert.equal(r.error,'unexpected-outcome-B')
  clean(plane,r)
})

test('cold control rejects a replay of the original RAM',()=>{
  const state={nonce:'x',seq_counter:0,pending:[],phase:'idle',reply:null,units:9,orders:[],responses:[]}
  assert.throws(()=>coldControl(state,state),/cold-control/)
})

test('accounting checks detect corrupted ledger and inventory',()=>{
  const order={n:1,request:'r',remaining:9}
  assert.deepEqual(violations({orders:[order],units:8,responses:[]},'r'),
    ['physical-ledger','logical-conservation','request-index'])
})

test('bad schemas, unsupported actions and unbounded budgets are rejected',()=>{
  for (const patch of [{samples:1},{maxTrials:90},{request:'../bad'},{extra:'no'},
    {branches:{...plan.branches,A:['sleep']}},{branches:{A:['probe']}}])
    assert.throws(()=>scenario({...plan,...patch}))
})

test('unstable baseline is never minimized',async ()=>{
  let call=0
  await assert.rejects(shrink(plan,async ()=>++call===1?'duplicate':'different'),/unstable/)
})

test('unrelated and same-tag unjournaled objects survive recovery',async t=>{
  const plane=setup(t)
  const journal=newJournal()
  const lab=new Resources(plane,journal,()=>{})
  const item=await lab.make('source','network','net')
  const alien=plane.put('network',{name:item.name,labels:{forkproof:'different'}})
  const extra=plane.put('network',{name:'untracked',labels:item.labels})
  await lab.release()
  assert.ok(plane.live.has(alien.id))
  assert.ok(plane.live.has(extra.id))
  assert.deepEqual((await lab.audit()).remaining,[extra.id])
  assert.equal((await lab.audit()).clean,false)
})

test('recovery never deletes a replacement with the same tag and name',async t=>{
  const plane=setup(t)
  const lab=new Resources(plane,newJournal(),()=>{})
  const item=await lab.make('source','network','net')
  plane.live.delete(item.id)
  const twin=plane.put('network',item)
  await assert.rejects(lab.release(),/unconfirmed/)
  assert.ok(plane.live.has(twin.id))
})

test('cleanup can resume from journal after interrupted removal',async t=>{
  const plane=setup(t)
  const remove=plane.remove.bind(plane)
  plane.remove=async (kind,item,signal)=>{
    if (kind==='network' && item.name.endsWith('-source-net')) throw Error('down')
    return remove(kind,item,signal)
  }
  let persisted
  const r=await experiment(plane,small,{save:j=>{persisted=structuredClone(j)}})
  assert.equal(r.passed,false)
  assert.equal(r.cleanup.remaining.length,1)
  plane.remove=remove
  const lab=new Resources(plane,persisted,()=>{})
  await lab.release()
  await lab.release()
  assert.equal((await lab.audit()).clean,true)
  assert.equal(plane.live.size,0)
})

test('lost delete reply is checked against inventory',async t=>{
  const plane=setup(t)
  const remove=plane.remove.bind(plane)
  plane.remove=async (...args)=>{await remove(...args); throw Error('disconnected')}
  const r=await experiment(plane,small)
  assert.equal(r.passed,true)
  clean(plane,r)
})

test('lost label cannot hide a known ID or authorize deletion',async t=>{
  const plane=setup(t)
  const lab=new Resources(plane,newJournal(),()=>{})
  const item=await lab.make('source','network','net')
  plane.live.get(item.id).labels.forkproof='different'
  await assert.rejects(lab.release(),/unconfirmed/)
  assert.deepEqual((await lab.audit()).remaining,[item.id])
  assert.ok(plane.live.has(item.id))
})

test('two matching objects after disconnect stop reconciliation',async t=>{
  const plane=setup(t)
  const lab=new Resources(plane,newJournal(),()=>{})
  plane.create=async (kind,desc)=>{
    plane.put(kind,desc)
    plane.put(kind,desc)
    throw Error('disconnected')
  }
  await assert.rejects(lab.make('source','network','net'),/ambiguous/)
  await assert.rejects(lab.release(),/unconfirmed/)
  assert.equal(plane.live.size,2)
})

test('cancelling during boot clears the pending start before removing both disks and the network',async t=>{
  const plane=setup(t)
  const machine=plane.sdk.machine
  const {list,stop,until,remove}=machine
  let pending=true, stops=0
  const cancel=new AbortController()
  machine.until=async (id,phase,opts)=>{
    if (phase==='running') {
      cancel.abort()
      throw Error('guest init did not answer')
    }
    return until(id,phase,opts)
  }
  machine.list=async ()=> (await list()).map(row=>pending
    ? {...row,phase:'stopped',wanted:'running'}
    : {...row,wanted:'stopped'})
  machine.stop=async id=>{
    stops++
    await stop(id)
    pending=false
  }
  machine.remove=async id=>{
    if (pending) throw Error('start still pending')
    return remove(id)
  }
  const r=await experiment(plane,small,{signal:cancel.signal})
  assert.equal(r.passed,false)
  assert.equal(stops,1)
  assert.equal(r.journal.entries.length,4)
  clean(plane,r)
})
