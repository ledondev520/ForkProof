import { isDeepStrictEqual as same } from 'node:util'
import { check, scenario, checkpoint, coldControl, outcome, violations, duplicate, shrink,
         reason, type Scenario, type State, type Event, type Trace } from './model.ts'
import { type Plane, id, version } from './plane.ts'
import { Resources, bounded, newJournal, type Journal } from './resources.ts'

type Options = {
  save?:(j:Journal)=>void, signal?:AbortSignal, timeout?:number, progress?:(label:string)=>void
}
export async function experiment(plane:Plane, input:Scenario, opts:Options={}) {
  const plan=scenario(input)
  const {request}=plan
  const journal=newJournal()
  const report:any={
    schema:1, mode:plane.mode, target:version, scenario:plan, journal, passed:false,
    timingsMs:plane.mode==='virtax'?{branches:{}}:null, paths:{}, trials:[], sourceChecks:0,
    cleanup:{clean:false,remaining:null}, error:null
  }
  const lab=new Resources(plane,journal,opts.save??(()=>{}),opts.signal,opts.timeout)
  const progress=opts.progress??(()=>{})
  const send=(m:string,a:string)=>bounded(Math.min(10000,lab.timeout),opts.signal,s=>plane.send(m,a,request,s))
  const elapsed=(t:number)=>Math.round(performance.now()-t)
  try {
    const network=await lab.make('source','network','net')
    if (plane.mode==='virtax') progress('cluster | verified '+version)
    const boot=await lab.make('source','disk','boot')
    const data=await lab.make('source','disk','data',{data:true})
    const source=await lab.make('source','machine','vm',{boot:boot.id,data:data.id,network:network.id})
    const start=await lab.probe(source.id,request)
    check(start.units===10 && !start.orders.length && start.phase==='idle','dirty-start')
    const committed=await send(source.id,'commit')
    const cut:State=await lab.probe(source.id,request)
    check(same(committed,cut),'unstable-checkpoint')
    checkpoint(cut,request)
    report.cut=cut
    progress('committed | waiting | units 9 | nonce '+cut.nonce)
    // Each send is an awaited one-shot exec. The guest socket is closed before capture.
    const origin=performance.now()
    const point=await lab.make('cut','point','base',{source:source.id})
    check(point.ready && point.disks && same(Object.keys(point.disks).sort(),['boot','data']),'bad-point')
    const frozen=point.disks
    if (report.timingsMs) report.timingsMs.captureToReady=elapsed(origin)
    progress('point ready '+point.id)
    async function sourceUnchanged() {
      check(same(await lab.probe(source.id,request),cut),'source-write-through')
      report.sourceChecks++
    }
    await sourceUnchanged()
    async function fork(scope:string, events:Event[], trial=false) {
      const cold=scope==='cold'
      const t=performance.now()
      const trace:Trace=[]
      const record:any={scope,events,trace}
      if (trial) report.trials.push(record)
      else report.paths[scope]=record
      try {
        const net=await lab.make(scope,'network','net')
        const root=await lab.make(scope,'disk','boot',{copy:id(frozen.boot)})
        const store=await lab.make(scope,'disk','data',{copy:id(frozen.data)})
        const vm=await lab.make(scope,'machine','vm',{
          network:net.id,boot:root.id,data:store.id,point:cold?undefined:point
        })
        record.vm=vm.id
        let state=record.initial=await lab.probe(vm.id,request)
        if (report.timingsMs) report.timingsMs.branches[scope]=elapsed(t)
        if (cold) coldControl(state,cut)
        else check(same(state,cut),'fork-write-through-or-memory-loss')
        if (!trial && !cold) {
          progress('fork | '+scope+' | nonce '+state.nonce+' | reply '+state.pending[0].pending_reply_id)
          if (scope==='A') progress('storage | '+root.id+' | '+store.id+' | '+net.id)
        }
        for (const event of events) {
          try { state=await send(vm.id,event) }
          catch (e) {
            if (!trial || reason(e)!=='invalid-event') throw e
            record.invalidAt=trace.length
            progress('trial '+report.trials.length+' | invalid ordering')
            return 'invalid' as const
          }
          trace.push({event,state})
        }
        record.final=state
        record.violations=violations(state,request)
        if (trial) progress('trial '+report.trials.length+' | '+state.phase)
        if (!trial) {
          if (!cold) outcome(scope as 'A'|'B'|'C',state,cut)
          progress(scope+' | '+vm.id+' | '+state.phase+' | units '+state.units+(cold?' | new nonce '+state.nonce+' | pending '+state.pending.length:'')+' | '+(record.violations.join(', ')||'consistent'))
        }
        return same(record.violations,duplicate) && state.units===8 && state.phase==='duplicated'
          ? 'duplicate' as const : 'different' as const
      } finally {
        try { await sourceUnchanged() }
        finally { await lab.release(scope) }
      }
    }
    for (const branch of ['A','B','C'] as const) await fork(branch,plan.branches[branch])
    await fork('cold',[])
    report.reduction=await shrink(plan,events=>fork('trial'+(report.trials.length+1),events,true))
    progress('suffix '+report.reduction.events.join(' -> ')+' | samples '+report.reduction.count)
    await sourceUnchanged()
    report.source=await lab.probe(source.id,request)
    check(same(report.source,cut),'source-write-through')
    progress('source | waiting | units '+report.source.units+' | unchanged checks '+report.sourceChecks)
  } catch (err) {
    report.error=reason(err)
  } finally {
    try { await lab.release() }
    catch { report.error??='cleanup-unconfirmed' }
    try { report.cleanup=await lab.audit() }
    catch { report.error??='audit-unavailable' }
    report.passed=!report.error && report.cleanup.clean
    const results=[...Object.values(report.paths),...report.trials] as any[]
    report.samples={
      attempted:results.length,
      completed:results.filter(x=>x.final).length,
      invalid:results.filter(x=>x.invalidAt!==undefined).length,
      interrupted:results.filter(x=>!x.final && x.invalidAt===undefined).length,
      duplicate:results.filter(x=>x.violations?.includes('at-most-once')).length
    }
    progress(report.cleanup.clean?'inventory empty':'cleanup unresolved')
  }
  return report
}

export function markdown(r:any) {
  const lines=['# ForkProof · '+(r.passed?'PASS':'INCOMPLETE'),'',
    r.mode==='virtax'?'Virtax '+r.target+' · live control plane':'LOCAL CONTRACT SIMULATION · SQLite is real. No KVM or cloud timing.',
    '', 'Run `'+r.journal.tag+'` · request `'+r.scenario.request+'`','',
    '| Path | State | Units | Effects | Invariant violations |',
    '| --- | --- | ---: | ---: | --- |']
  for (const name of ['A','B','C','cold','source']) {
    const path=r.paths[name], s=name==='source'?r.source:path?.final
    if (s) lines.push('| '+[name,s.phase,s.units,s.orders.length,path?.violations.join(', ')||'none'].join(' | ')+' |')
  }
  if (r.cut) lines.push('', 'Waiting nonce `'+r.cut.nonce+'` · queue `'+r.cut.pending[0].pending_reply_id+
    '` · source checks '+r.sourceChecks+'.')
  if (r.reduction) lines.push('',(r.reduction.oneMinimal?'Stable, 1-minimal suffix':'Budget-limited suffix')+
    ' `'+r.reduction.events.join(' → ')+'` · '+r.reduction.count+' samples across '+
    r.reduction.attempts.length+' candidates. No global optimality claim.')
  lines.push('',r.cleanup.clean?'Cleanup verified · zero resources.':'Cleanup unconfirmed. Inspect the journal before retrying.')
  if (r.error) lines.push('','Failure `'+r.error+'`.')
  if (r.timingsMs) lines.push('','Milliseconds from capture to ready and from each branch allocation to probe',
    '','```json',JSON.stringify(r.timingsMs,null,2),'```')
  lines.push('','Repeat from the repository root','','```sh',
    'node src/main.ts '+(r.mode==='virtax'?'real':'simulate')+' runs/'+r.journal.tag+(r.reduction?'/reduced.json':'/scenario.json'),'```','')
  return lines.join('\n')
}
