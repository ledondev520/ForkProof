import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { check, reason, scenario } from './model.ts'
import { connectReal } from './plane.ts'
import { mockPlane } from './mock.ts'
import { experiment, markdown } from './run.ts'
import { Resources } from './resources.ts'

process.umask(0o077)
const [mode, file='scenarios/checkout.json']=process.argv.slice(2)
function write(name:string,value:any) {
  writeFileSync(name+'.partial',typeof value==='string'?value:JSON.stringify(value,null,2)+'\n')
  renameSync(name+'.partial',name)
}
async function main() {
  check(['real','simulate','recover'].includes(mode),'use-real-simulate-or-recover')
  const input=JSON.parse(readFileSync(file,'utf8'))
  if (mode!=='recover') scenario(input)
  else {
    check(input.mode==='virtax' && Array.isArray(input.entries) &&
      input.entries.every((e:any)=>['machine','network','point','disk'].includes(e.kind) &&
      typeof e.name==='string' && e.name.startsWith(input.tag+'-')), 'invalid-live-journal')
  }
  const controller=new AbortController()
  for (const event of ['SIGINT','SIGTERM']) process.once(event,()=>controller.abort())
  const plane=mode==='simulate'?mockPlane():await connectReal()
  try {
    if (mode==='recover') {
      const lab=new Resources(plane,input,j=>write(file,j))
      await lab.release()
      const audit=await lab.audit()
      check(audit.clean,'cleanup-unconfirmed')
      console.log('Verified empty')
      return
    }
    console.log(mode==='simulate'?'LOCAL CONTRACT SIMULATION | NO KVM':'LIVE VIRTAX 0.1.20')
    let dir=''
    const report=await experiment(plane,input,{
      signal:controller.signal,
      progress:line=>console.log(line),
      save:j=>{
        if (!dir) {
          mkdirSync('runs',{recursive:true})
          dir='runs/'+j.tag
          mkdirSync(dir)
          write(dir+'/scenario.json',input)
          console.log('run '+j.tag)
        }
        write(dir+'/journal.json',{...j,mode:plane.mode})
      }
    })
    if (!dir) throw Error('no journal')
    if (report.reduction) {
      const reduced=structuredClone(input)
      reduced.branches.B=report.reduction.events
      write(dir+'/reduced.json',reduced)
    }
    write(dir+'/report.json',report)
    write(dir+'/report.md',markdown(report))
    console.log(markdown(report))
    if (!report.passed) process.exitCode=1
  } finally { await plane.close() }
}
main().catch(e=>{console.error('ForkProof:',reason(e)); process.exitCode=1})
