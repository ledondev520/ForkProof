import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,readdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn,execFileSync,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {machineArgs,bootstrap} from '../src/plane.ts'
import {mockPlane} from '../src/mock.ts'
import {experiment} from '../src/run.ts'

function sandbox(t) {
  const dir=mkdtempSync(join(tmpdir(),'fp-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

test('real command requires private connection and never falls back to simulation',t=>{
  const result=spawnSync(process.execPath,['src/main.ts','real'],{env:{},encoding:'utf8'})
  assert.equal(result.status,1)
  assert.match(result.stderr,/missing-private-connection/)
  assert.equal(result.stdout,'')
})

test('CLI output, portable JSON and replay of the minimized scenario',t=>{
  const cwd=sandbox(t)
  const run=file=>execFileSync(process.execPath,[resolve('src/main.ts'),'simulate',file],{cwd,encoding:'utf8'})
  assert.match(run(resolve('scenarios/checkout.json')),/Cleanup verified/)
  const dir=join(cwd,'runs',readdirSync(join(cwd,'runs'))[0])
  const r=JSON.parse(readFileSync(join(dir,'report.json')))
  assert.equal(r.samples.attempted,22)
  assert.equal(r.samples.interrupted,0)
  assert.equal(r.samples.invalid+r.samples.completed,22)
  assert.match(run(join(dir,'reduced.json')),/1-minimal/)
  assert.equal(readdirSync(join(cwd,'runs')).length,2)
  const recovery=spawnSync(process.execPath,['src/main.ts','recover',join(dir,'journal.json')],{env:{},encoding:'utf8'})
  assert.equal(recovery.status,1)
  assert.match(recovery.stderr,/invalid-live-journal/)
  const bad=spawnSync('python3',['-B','ops/record.py',dir])
  assert.notEqual(bad.status,0)
  assert.equal(readdirSync(dir).some(s=>s.startsWith('chapter-')),false)
})

test('vx arguments only set shape and program on cold boots',()=>{
  const desc={name:'vm',labels:{forkproof:'test'}}
  const launch={boot:'boot',data:'data',network:'net'}
  const source=machineArgs(desc,launch)
  const resume=machineArgs(desc,{...launch,point:{id:'point'}})
  for (const argv of [source,resume]) {
    assert.ok(argv.includes('eth0=none') && argv.includes('data=data:/data') && argv.includes('eth0=net'))
    assert.ok(argv.includes('forkproof=test'))
  }
  for (const arg of ['--','--cpus','--memory']) assert.ok(source.includes(arg) && !resume.includes(arg))
  assert.ok(resume.includes('--point'))
})

test('bootstrap embeds runnable guest files byte-for-byte', {timeout:15000},async t=>{
  const cwd=sandbox(t)
  const env={FP_DB:join(cwd,'data.sqlite'),FP_SOCKET:join(cwd,'s')}
  const app=join(cwd,'app')
  const code=bootstrap().replace('"/opt/forkproof/"',JSON.stringify(app+'/'))
  const proc=spawn(process.execPath,['-e',code],{env,stdio:['ignore','pipe','inherit']})
  t.after(async ()=>{
    if (proc.exitCode==null && proc.signalCode==null) {
      proc.kill()
      await once(proc,'exit')
    }
  })
  const [ready]=await once(proc.stdout,'data')
  assert.equal(ready.toString().trim(),'listening')
  for (const file of ['ledger.mjs','server.mjs','send.mjs'])
    assert.deepEqual(readFileSync(join(app,file)),readFileSync('guest/'+file))
  const out=execFileSync(process.execPath,[join(app,'send.mjs'),'commit','example'],{env})
  assert.equal(JSON.parse(out).units,9)
})

test('reordered probes and custom request preserve the same explanation',async t=>{
  const p=mockPlane()
  t.after(()=>p.close())
  const report=await experiment(p,{
    request:'new-sku',
    branches:{A:['deliver','probe'],B:['drop','probe','legacy'],C:['probe','drop','safe','probe']},
    samples:3,maxTrials:36
  })
  assert.equal(report.passed,true)
  assert.ok(report.reduction.attempts.every(a=>a.samples.length===3))
  assert.deepEqual(report.reduction.events,['drop','legacy'])
  assert.equal(report.paths.C.final.reply.request,'new-sku')
})

test('short smoke profile keeps all primary paths and makes no minimization claim',async t=>{
  const p=mockPlane()
  t.after(()=>p.close())
  const r=await experiment(p,JSON.parse(readFileSync('scenarios/smoke.json')))
  assert.ok(r.passed && r.cleanup.clean)
  assert.equal(r.samples.attempted,6)
  assert.equal(r.reduction.count,2)
  assert.equal(r.reduction.oneMinimal,false)
})
