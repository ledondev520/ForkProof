import { readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { check, Fault, type State } from './model.ts'

export type Kind = 'machine'|'disk'|'network'|'point'
export type Description = {name:string, labels:{forkproof:string}}
export type Item = Description & {
  id:string, phase?:string, wanted?:string, ready?:boolean, frozen?:boolean,
  disks?: Record<string,string|{id:string}>
}
export type Launch = {boot:string,data:string,network:string,point?:Item}
type Api = {
  get:(key:string)=>Promise<Item>
  list:(filter?:{frozen:boolean})=>Promise<Item[]>
  remove:(key:string)=>Promise<unknown>
}
type Waiting = {wait:boolean, signal:AbortSignal}
type Client = {
  network: Api & { create:(d:Description)=>Promise<Item> }
  point: Api
  disk: Api & {
    create:(d:Description & {size:number|bigint},o:Waiting)=>Promise<Item>
    copy:(key:string,d:Description,o:Waiting)=>Promise<Item>
  }
  image:{ point:(p:Item,o:{disk:string,signal:AbortSignal})=>Promise<unknown> }
  machine: Api & {
    capture:(key:string,d:Description,o:Waiting)=>Promise<Item>
    until:(key:string,phase:string,o:{signal:AbortSignal})=>Promise<Item>
    stop:(key:string)=>Promise<unknown>
    exec:(key:string,argv:string[],o:{timeout:number,signal:AbortSignal})=>Promise<{
      code:number, output?:Uint8Array|string
    }>
  }
  close:()=>Promise<unknown>
}
type Vx = (args:string[], signal:AbortSignal)=>Promise<string>
export const version = '0.1.20'
// Release 0.1.20 manifest, cluster build reported by Cluster.Version.
export const clusterBuild = 'd9ad17fef3331ffd'
export const base = 'docker.io/library/node:24.12.0-bookworm-slim'
export const id = (ref:string|{id:string}) => typeof ref === 'string' ? ref : ref.id

// Ship the exact Dockerfile payload without needing a private registry or a push.
// Only a fresh boot runs this command. A resume must inherit the captured command.
export function bootstrap() {
  const files = ['ledger.mjs','server.mjs','send.mjs'].map(name =>
    [name,readFileSync(new URL('../guest/'+name,import.meta.url),'utf8')])
  return 'const fs=require("node:fs"),dir="/opt/forkproof/";fs.mkdirSync(dir,{recursive:true});'+
    'for(const [file,body] of '+JSON.stringify(files)+')fs.writeFileSync(dir+file,body);'+
    'import(dir+"server.mjs")'
}

// CLI creation makes the deny-all policy explicit before the guest can run.
// All labels and resource IDs come from the journal or a control-plane response.
export function machineArgs(desc:Description, disks:Launch) {
  const args = ['machine','create',disks.boot,'--name',desc.name,'--label','forkproof='+desc.labels.forkproof,
    '--net','eth0='+disks.network,'--egress','eth0=none','--block','data='+disks.data+':/data','--json']
  return disks.point ? [...args,'--point',disks.point.id] :
    [...args,'--cpus','1','--memory','1G','--','node','-e',bootstrap()]
}

export class Plane {
  sdk: Client
  vx: Vx
  gib:(size:number)=>number|bigint
  mode: 'local-contract'|'virtax'
  constructor(sdk:Client, vx:Vx, mode:'local-contract'|'virtax', gib=(n:number):number|bigint=>n*1024**3) {
    this.sdk = sdk
    this.vx = vx
    this.mode = mode
    this.gib = gib
  }
  async inventory(kind:Kind, tag:string, knownIds:string[]=[]):Promise<Item[]> {
    const rows = await this.sdk[kind].list()
    check(Array.isArray(rows),'invalid-inventory')
    if (kind==='disk') {
      const frozen=await this.sdk.disk.list({frozen:true})
      check(Array.isArray(frozen),'invalid-frozen-inventory')
      for (const disk of frozen) if (!rows.some((row:Item)=>row.id===disk.id)) rows.push(disk)
    }
    return rows.filter(x => x.labels?.forkproof === tag || knownIds.includes(x.id))
  }
  async cliCreate(kind:'disk'|'machine', args:string[], signal:AbortSignal) {
    const created=JSON.parse(await this.vx(args,signal))
    check(typeof created.id==='string' && created.id.length>0,'invalid-cli-id')
    return this.sdk[kind].get(created.id)
  }
  async create(kind:Kind, desc:Description, spec:any, signal:AbortSignal):Promise<Item> {
    const sdk = this.sdk, wait = {wait:true, signal}
    switch (kind) {
      case 'network': return sdk.network.create(desc)
      case 'point': return sdk.machine.capture(spec.source,desc,wait)
      case 'disk':
        if (spec.copy) return sdk.disk.copy(spec.copy,desc,wait)
        if (spec.data) return sdk.disk.create({...desc,size:this.gib(1)},wait)
        return this.cliCreate('disk',['disk','from-image',base,'--name',desc.name,
          '--label','forkproof='+desc.labels.forkproof,'--json'],signal)
      case 'machine':
        if (spec.point) {
          // Resolve the explicit copy, never allow the SDK to create an untracked boot disk.
          await sdk.image.point(spec.point,{disk:spec.boot,signal})
        }
        return this.cliCreate('machine',machineArgs(desc,spec),signal)
    }
  }
  async ready(kind:Kind,item:Item,signal:AbortSignal) {
    if (kind==='machine') {
      await this.sdk.machine.until(item.id,'running',{signal})
      return this.sdk.machine.get(item.id)
    }
    if (kind==='disk' && !item.ready) await this.vx(['disk','wait',item.id],signal)
    if (kind==='point' && !item.ready) {
      await this.vx(['point','wait',item.id],signal)
      return this.sdk.point.get(item.id)
    }
    return item
  }
  async send(machine:string, event:string, request:string, signal:AbortSignal):Promise<State> {
    const result = await this.sdk.machine.exec(machine,['node','/opt/forkproof/send.mjs',event,request],
      {timeout:6,signal})
    if (result.code===65) throw new Fault('invalid-event')
    if (result.code===75 || (event==='probe' && result.code===1)) throw new Fault('starting')
    check(result.code===0 && result.output,'guest-exec-failed')
    return JSON.parse(Buffer.from(result.output).toString())
  }
  async remove(kind:Kind, item:Item, signal:AbortSignal) {
    // During OCI boot, phase can still be stopped while the worker is pursuing a start.
    if (kind==='machine' && (item.phase !== 'stopped' || item.wanted === 'running')) {
      await this.sdk.machine.stop(item.id)
      await this.sdk.machine.until(item.id,'stopped',{signal})
    }
    await this.sdk[kind].remove(item.id)
  }
  async close() { await this.sdk.close() }
}

export async function connectReal() {
  const vx:Vx = async (args, signal) => (await promisify(execFile)('vx',args,{signal, timeout:120000})).stdout
  check(process.env.VIRTAX_API && process.env.VIRTAX_API_KEY,'missing-private-connection')
  const pkg = JSON.parse(readFileSync(new URL('../node_modules/virtax/package.json',import.meta.url),'utf8'))
  check(pkg.version===version,'wrong-sdk')
  const cli=JSON.parse(await vx(['version','--json'],AbortSignal.timeout(5000)))
  check(cli.release===version,'wrong-cli')
  const sdkPackage:string='virtax'
  const {connect,GiB} = await import(sdkPackage)
  const sdk = await connect()
  try {
    const build = await sdk.cluster.version()
    check([clusterBuild,version,cli.commit].includes(build.build) && build.build && !build.differing.length,'wrong-cluster')
    return new Plane(sdk,vx,'virtax',GiB)
  } catch (e) {
    await sdk.close()
    throw e
  }
}
