import { isDeepStrictEqual as same } from 'node:util'
import { validId } from '../guest/ledger.mjs'

export type Event = 'probe'|'deliver'|'drop'|'safe'|'legacy'
export type Branch = 'A'|'B'|'C'
export type Scenario = {
  request: string
  branches: Record<Branch,Event[]>
  samples: number
  maxTrials: number
}
type Order = { request:string, n:number, remaining:number }
export type State = {
  units:number, orders:Order[], responses:{ request:string, n:number }[],
  phase:string, seq_counter:number, nonce:string, reply:Order|null,
  pending:{pending_reply_id:string,receipt:Order}[]
}
export type Trace = { event:Event, state:State }[]

export function check(ok:unknown, code:string): asserts ok {
  if (!ok) throw new Fault(code)
}
export class Fault extends Error {}
export function reason(e:unknown) {
  return e instanceof Fault ? e.message : 'operation-failed'
}

export function scenario(input:Scenario) {
  check(input && validId(input.request) && input.branches &&
    same(Object.keys(input).sort(),['branches','maxTrials','request','samples']) &&
    same(Object.keys(input.branches).sort(),['A','B','C']), 'bad-scenario')
  for (const steps of Object.values(input.branches)) {
    check(Array.isArray(steps) && steps.length >= 1 && steps.length <= 16 &&
      steps.every(x => ['probe','deliver','drop','safe','legacy'].includes(x)), 'bad-events')
  }
  check(Number.isInteger(input.samples) && input.samples >= 2 && input.samples <= 5 &&
        Number.isInteger(input.maxTrials) && input.maxTrials >= input.samples && input.maxTrials <= 60,
        'bad-limits')
  return input
}

export function violations(s:State, request:string) {
  const keys = new Set(s.orders.map(row => row.request))
  const faults = []
  if (keys.size !== s.orders.length) faults.push('at-most-once')
  // Physical inventory and accounting against unique customer intents differ.
  if (s.units + s.orders.length !== 10 || s.units < 0 ||
      s.orders.some((row,i) => row.n !== i+1 || row.remaining !== 9-i)) faults.push('physical-ledger')
  if (s.units + keys.size !== 10) faults.push('logical-conservation')
  if (!same(s.responses,[{request,n:1}]) || s.orders.some(row => row.request !== request) ||
      !s.orders.length) faults.push('request-index')
  return faults
}
export const duplicate = ['at-most-once','logical-conservation']
export function checkpoint(s:State, request:string) {
  check(s.phase === 'waiting' && s.units === 9 && !violations(s,request).length &&
    s.seq_counter === 1 && s.pending.length === 1 && s.reply === null &&
    !!s.nonce && !!s.pending[0].pending_reply_id && same(s.pending[0].receipt,s.orders[0]), 'bad-checkpoint')
}

export function coldControl(cold:State, before:State) {
  check(!!cold.nonce && cold.nonce !== before.nonce && cold.seq_counter === 0 &&
    cold.pending.length === 0 && cold.reply === null && cold.phase === 'idle' &&
    cold.units === before.units && same(cold.orders,before.orders) &&
    same(cold.responses,before.responses), 'cold-control-failed')
}

export function outcome(branch:Branch, s:State, before:State) {
  const faults = violations(s,before.orders[0].request)
  check(s.nonce === before.nonce && s.pending.length === 0 &&
    s.phase === {A:'delivered', B:'duplicated', C:'recovered'}[branch] &&
    s.seq_counter === (branch==='A'?2:3) &&
    s.units === (branch==='B'?8:9) &&
    same(s.reply,branch==='B'?s.orders[1]:before.pending[0].receipt) &&
    same(faults,branch==='B'?duplicate:[]), 'unexpected-outcome-'+branch)
  return faults
}

type Verdict = 'duplicate'|'different'|'invalid'
type Trial = { events:Event[], samples:Verdict[], stable:boolean }
// A deletion is accepted only if all repeats from the immutable base agree.
// Revisit earlier positions after every success, including for non-monotone failures.
export async function shrink(plan:Scenario, run:(events:Event[])=>Promise<Verdict>) {
  let events = [...plan.branches.B], count = 0
  const attempts:Trial[] = []
  async function test(candidate:Event[]) {
    if (count + plan.samples > plan.maxTrials) return null
    const samples:Verdict[] = []
    for (let i=0; i<plan.samples; i++) {
      samples.push(await run(candidate))
      count++
    }
    const stable = samples.every(x => x === 'duplicate')
    attempts.push({events:candidate, samples, stable})
    return stable
  }
  check(await test(events),'unstable-baseline')
  let i = 0
  while (i < events.length) {
    const shorter = events.filter((_,j) => i !== j)
    const pass = await test(shorter)
    if (pass === null) return {events, attempts, count, oneMinimal:false}
    if (pass) { events = shorter; i = 0 }
    else i++
  }
  return {events, attempts, count, oneMinimal:true}
}
