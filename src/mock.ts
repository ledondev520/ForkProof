import { mkdtempSync, copyFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Checkout } from '../guest/ledger.mjs'
import { check } from './model.ts'
import { Plane, id, base, type Item, type Kind } from './plane.ts'

function copyLedger(from:string,to:string) {
  // Single-threaded, no concurrent writers while copying the quiescent WAL.
  for (const suffix of ['','-wal']) if (existsSync(from+suffix)) copyFileSync(from+suffix,to+suffix)
}

type Row = Item & { file?:string, data?:string, boot?:string, network?:string, app?:Checkout, ram?:Checkout["ram"] }
export function mockPlane() {
  const root = mkdtempSync(join(tmpdir(),'fp-plane-'))
  const live = new Map<string,Row>()
  const history:string[] = []
  let issued = 0
  const get = (ref:string|Item) => {
    const row = live.get(id(ref))
    check(row,'unknown-id')
    return row
  }
  const put = (kind:Kind, desc:any, extra:object={}) => {
    const key = kind+'-'+(++issued)
    const row:Row = {id:key, name:desc.name, labels:{...desc.labels},...extra}
    if (kind==='disk') row.file = join(root,key)
    live.set(key,row)
    history.push('create '+kind)
    return row
  }
  const view = ({id,name,labels,disks,phase,ready,frozen}:Row) =>
    structuredClone({id,name,labels,disks,phase,ready,frozen})
  const api = (kind:Kind) => ({
    get: async (ref:string) => view(get(ref)),
    list: async () => Array.from(live.values()).filter(r => r.id.startsWith(kind+'-')).map(view),
    remove: async (key:string) => {
      const row = get(key)
      check(!row.frozen,'frozen-disk-removal')
      if (kind==='machine') check(row.phase==='stopped','still-running')
      if (kind==='point') for (const disk of Object.values(row.disks!)) live.delete(id(disk))
      for (const other of live.values()) {
        check(![other.boot,other.data,other.network].includes(key),'in-use')
      }
      history.push('remove '+kind)
      live.delete(key)
    }
  })
  const sdk = {
    network:{...api('network'),create:async (d:any) => view(put('network',d))},
    point:api('point'),
    disk:{
      ...api('disk'),
      create:async (d:any,opt:any) => {
        check(d.size===1024**3 && opt.wait,'bad-data')
        return view(put('disk',d,{ready:true}))
      },
      copy:async (ref:string,d:any,opt:any) => {
        const src = get(ref)
        check(src.frozen && opt.wait,'bad-copy')
        const target = put('disk',d,{ready:true})
        copyLedger(src.file!,target.file!)
        return view(target)
      }
    },
    image:{point:async (p:Item,opt:any) => {
      check(get(p).ready && !get(opt.disk).frozen && get(opt.disk).ready,'bad-point')
      history.push('resolve point')
      return {point:p.id,disk:opt.disk}
    }},
    machine:{
      ...api('machine'),
      capture:async (key:string,d:any,opt:any) => {
        const src = get(key)
        check(src.app?.ram.phase==='waiting' && opt.wait && src.phase==='running','unsafe-cut')
        const disks:Record<string,string> = {}
        for (const role of ['boot','data'] as const) {
          const old = get(src[role]!)
          const frozen = put('disk',old,{frozen:true})
          copyLedger(old.file!,frozen.file!)
          disks[role] = frozen.id
        }
        // Explicit local simulation of memory, never used by the guest protocol.
        return view(put('point',d,{ready:true,disks,ram:structuredClone(src.app.ram)}))
      },
      exec:async (key:string,argv:string[],opt:any) => {
        const machine = get(key)
        check(machine.phase==='running' && argv[0]==='node' && argv[1]==='/opt/forkproof/send.mjs' &&
          opt.timeout>0 && !opt.signal.aborted, 'bad-exec')
        history.push('exec '+argv[2])
        try {
          const output = machine.app!.dispatch(argv[2],argv[3])
          return {code:0,output:Buffer.from(JSON.stringify(output))}
        } catch (e) {
          if (e instanceof Error && e.message==='illegal transition') return {code:65}
          throw e
        }
      },
      until:async (key:string,state:string,opt:any) => {
        check(!opt.signal.aborted && get(key).phase===state,'wrong-phase')
        return view(get(key))
      },
      stop:async (key:string) => {
        const machine = get(key)
        machine.app!.ledger.close()
        machine.phase = 'stopped'
      }
    },
    close:async () => {
      for (const row of live.values()) if (row.phase==='running') row.app!.ledger.close()
      rmSync(root,{recursive:true,force:true})
    }
  }
  const vx = async (args:string[],signal:AbortSignal) => {
    check(!signal.aborted,'cancelled')
    const [kind,op,ref] = args
    const arg = (key:string) => args.includes(key) ? args[args.indexOf(key)+1] : ''
    if (op==='wait') {
      get(ref).ready = true
      return ''
    }
    check(/^forkproof=.+/.test(arg('--label')) && arg('--name') && args.includes('--json'),'untagged')
    const d = {name:arg('--name'),labels:{forkproof:arg('--label').split('=')[1]}}
    if (kind==='disk') {
      check(op==='from-image' && ref===base,'wrong-oci')
      return JSON.stringify(view(put('disk',d)))
    }
    check(kind==='machine' && op==='create' && arg('--egress')==='eth0=none' &&
      arg('--net').startsWith('eth0=') && /^data=[^:]+:\/data$/.test(arg('--block')),'unsafe-launch')
    const data = get(arg('--block').slice(5,-6))
    const network = get(arg('--net').slice(5))
    check(data.ready && get(ref).ready && !data.frozen && !get(ref).frozen,'wrong-disk')
    for (const obj of live.values()) {
      check(obj.data!==data.id && obj.boot!==ref && obj.network!==network.id,'shared-resource')
    }
    const point = arg('--point')
    if (point) check(!args.includes('--') && !arg('--memory') && !arg('--cpus'),'changed-resume')
    else check(arg('--cpus')==='1' && arg('--memory')==='1G' && arg('--')==='node','wrong-boot')
    const app = new Checkout(data.file!)
    if (point) app.ram = structuredClone(get(point).ram!)
    return JSON.stringify(view(put('machine',d,{app,phase:'running',data:data.id,boot:ref,network:network.id})))
  }
  return Object.assign(new Plane(sdk,vx,'local-contract'),{live,history,put})
}
