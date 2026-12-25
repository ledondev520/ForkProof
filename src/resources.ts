import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { check, Fault } from './model.ts'
import { id, type Kind, type Item, type Plane } from './plane.ts'

export type Entry = {kind:Kind, name:string, scope:string, id?:string, removed?:boolean}
export type Journal = {tag:string, entries:Entry[], frozen:string[], recovered:string[]}
export const newJournal = ():Journal => ({
  tag:'fp-'+randomBytes(8).toString('hex'), entries:[], frozen:[], recovered:[]
})
export async function bounded<T>(ms:number, parent:AbortSignal|undefined,
                                 work:(s:AbortSignal)=>Promise<T>):Promise<T> {
  const c = new AbortController()
  const cancel = () => c.abort(new Fault('cancelled'))
  if (parent?.aborted) cancel()
  parent?.addEventListener('abort',cancel,{once:true})
  const timer = setTimeout(() => c.abort(new Fault('timeout')),ms)
  try {
    c.signal.throwIfAborted()
    const abort = new Promise<never>((_,reject) =>
      c.signal.addEventListener('abort',()=>reject(c.signal.reason),{once:true}))
    return await Promise.race([work(c.signal),abort])
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener('abort',cancel)
  }
}

const kinds:Kind[] = ['point','machine','disk','network']
export class Resources {
  plane:Plane
  journal:Journal
  save:(j:Journal)=>void
  cancel?:AbortSignal
  timeout:number
  constructor(plane:Plane, journal:Journal, save:(j:Journal)=>void, cancel?:AbortSignal, timeout=120000) {
    check(/^fp-[0-9a-f]{16}$/.test(journal.tag),'bad-journal')
    this.plane=plane
    this.journal=journal
    this.save=save
    this.cancel=cancel
    this.timeout=timeout
  }
  remember(e:Entry, item:Item) {
    check(item.id && item.name===e.name && item.labels?.forkproof===this.journal.tag &&
      (!e.id || item.id===e.id),'identity-mismatch')
    check(!this.journal.entries.some(other=>other!==e && other.id===item.id),'reused-id')
    e.id=item.id
    if (e.kind==='point' && item.disks) this.journal.frozen=Object.values(item.disks).map(id)
    this.save(this.journal)
  }
  async find(e:Entry) {
    const rows=await bounded(this.timeout,undefined,()=>this.plane.inventory(e.kind,this.journal.tag,e.id?[e.id]:[]))
    check(!rows.some(r=>r.id===e.id && (r.labels?.forkproof!==this.journal.tag || r.name!==e.name)),
      'identity-drift')
    const matches=rows.filter(r=>r.name===e.name && !r.frozen && !this.journal.frozen.includes(r.id))
    check(matches.length<=1,'ambiguous-ownership')
    const row=matches[0]
    if (row) this.remember(e,row)
    return row
  }
  async make(scope:string, kind:Kind, part:string, spec:object={}):Promise<Item> {
    check(!this.cancel?.aborted,'cancelled')
    const tag=this.journal.tag
    const e:Entry={scope,kind,name:[tag,scope,part].join('-')}
    check(!this.journal.entries.some(x=>x.name===e.name),'duplicate-intent')
    this.journal.entries.push(e)
    this.save(this.journal)
    let item:Item
    try {
      item=await bounded(this.timeout,this.cancel,s=>this.plane.create(kind,{name:e.name,labels:{forkproof:tag}},spec,s))
    } catch (err) {
      // Never resend a mutation when the acknowledgement is missing.
      const found=await this.find(e)
      if (!found || err instanceof Fault || this.cancel?.aborted) throw err
      item=found
      this.journal.recovered.push(e.name)
    }
    this.remember(e,item)
    const ready=await bounded(this.timeout,this.cancel,s=>this.plane.ready(kind,item,s))
    this.remember(e,ready)
    return ready
  }
  async release(scope?:string) {
    const entries=this.journal.entries.filter(e=>!e.removed && (!scope || e.scope===scope))
    // Reverse creation order within each scope. Point before original machine.
    const errors:string[]=[]
    for (const e of entries.reverse()) {
      try {
        const item=await this.find(e)
        if (item) {
          try {
            await bounded(this.timeout,undefined,s=>this.plane.remove(e.kind,item,s))
          } catch {
            // A failed reply may still have completed. Verify without repeating it.
            if (await this.find(e)) throw new Fault('remove-failed')
          }
          check(!(await this.find(e)),'still-present')
        }
        // A missing ID after a lost create response is not proof of absence.
        check(e.id,'uncertain-create')
        e.removed=true
        this.save(this.journal)
      } catch { errors.push(e.name) }
    }
    check(errors.length===0,'cleanup-unconfirmed')
  }
  async audit() {
    const remaining:string[]=[]
    for (const k of kinds) {
      const known=this.journal.entries.filter(e=>e.kind===k && e.id).map(e=>e.id!)
      if (k==='disk') known.push(...this.journal.frozen)
      const rows=await bounded(this.timeout,undefined,()=>this.plane.inventory(k,this.journal.tag,known))
      remaining.push(...rows.map(x=>x.id))
    }
    const unresolved=this.journal.entries.filter(e=>!e.removed).map(e=>e.name)
    return {remaining,unresolved,clean:!remaining.length && !unresolved.length}
  }
  async probe(machine:string,request:string) {
    return bounded(Math.min(30000,this.timeout),this.cancel,async signal=>{
      for (;;) {
        try { return await this.plane.send(machine,'probe',request,signal) }
        catch (err) {
          if (!(err instanceof Fault && err.message==='starting')) throw err
          await delay(150,undefined,{signal})
        }
      }
    })
  }
}
