// Private loopback only. Official SDK test service, no KVM or application results.
import assert from 'node:assert/strict'
import {control} from 'virtax/testing'
import {clusterBuild,connectReal} from '../src/plane.ts'
import {Resources,newJournal} from '../src/resources.ts'
const srv=await control({address:'127.0.0.1',port:7400,dial:false,
  handlers:{'Cluster.Version':()=>({build:clusterBuild,differing:[]})},
  exec:({command})=>({code:0,output:JSON.stringify({event:command[2]})})})
srv.state.controls[0].at='127.0.0.1'
process.env.VIRTAX_API='127.0.0.1'
process.env.VIRTAX_API_KEY='local-test'
let plane,lab
try {
  plane=await connectReal()
  lab=new Resources(plane,newJournal(),()=>{},undefined,8000)
  const boot=async(scope,cut,resume)=>{
    const net=await lab.make(scope,'network','net')
    const root=await lab.make(scope,'disk','boot',cut?{copy:cut.disks.boot}:{})
    const store=await lab.make(scope,'disk','data',cut?{copy:cut.disks.data}:{data:true})
    const vm=await lab.make(scope,'machine','vm',{boot:root.id,data:store.id,network:net.id,point:resume?cut:undefined})
    assert.equal(vm.phase,'running')
    assert.equal((await lab.probe(vm.id,'cart-17')).event,'probe')
    return vm
  }
  const src=await boot('source')
  const cut=await lab.make('cut','point','base',{source:src.id})
  assert.ok(cut.ready && cut.disks.boot!==cut.disks.data)
  for(const scope of ['branch','cold']){
    await boot(scope,cut,scope==='branch')
    await lab.release(scope)
  }
  await lab.release()
  assert.ok((await lab.audit()).clean)
  for (const group of ['machines','networks','points','disks']) assert.equal(srv.state[group].size,0)
  console.log('Official test service + SDK + vx passed | capture, copies, resume, cold, exec, clean | no KVM')
} finally {
  await plane?.close()
  await srv.close()
}
