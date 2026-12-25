import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(),'fp-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  return {FP_DB:join(dir,'test.sqlite'), FP_SOCKET:join(dir,'s')}
}

export async function service(t, env) {
  const child = spawn(process.execPath,['guest/server.mjs'], {env, stdio:['ignore','pipe','inherit']})
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
      await once(child,'exit')
    }
  })
  const ready = await Promise.race([
    once(child.stdout,'data'), once(child,'exit').then(() => { throw Error('startup failed') })
  ])
  assert.equal(String(ready[0]).trim(),'listening')
  return {child, send: a => JSON.parse(execFileSync(process.execPath,['guest/send.mjs',a,'cart-17'],{env,timeout:5000}))}
}
