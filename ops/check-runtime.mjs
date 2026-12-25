import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { version } from '../src/plane.ts'

// No server connection. Use this with the installed release before provisioning.
const [major,minor] = process.versions.node.split('.').map(Number)
if (major < 24 || (major===24 && minor<12)) throw Error('Node 24.12 or later required')
const manifest = JSON.parse(readFileSync(new URL('../node_modules/virtax/package.json',import.meta.url)))
if (manifest.version !== version) throw Error('wrong Virtax SDK')
const sdk = await import('virtax')
if (sdk.sdkVersion !== version || typeof sdk.connect!=='function' || typeof sdk.GiB!=='function') throw Error('wrong SDK exports')
const cli = JSON.parse(execFileSync('vx',['version','--json'],{encoding:'utf8',timeout:5000}))
if (cli.release !== version) throw Error('wrong vx release')
for (const [group, op, flags] of [
  ['machine','create',['--point','--block','--net','--egress','--label','--memory','--cpus']],
  ['disk','from-image',['--label','--name']],
  ['point','wait',[]], ['disk','wait',[]]
]) {
  const help = execFileSync('vx',[group,op,'--help'],{encoding:'utf8',timeout:5000})
  if (flags.some(flag=>!help.includes(flag))) throw Error('incompatible vx command')
}
console.log('Release exports and CLI flags verified offline')
