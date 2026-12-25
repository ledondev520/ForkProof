import net from 'node:net'
const [action, request] = process.argv.slice(2)
const client = net.connect(process.env.FP_SOCKET || '/tmp/forkproof.sock')
let wire = ''
client.setTimeout(4000, () => client.destroy(Error('timeout')))
client.once('connect', () => client.end(JSON.stringify({action, request})))
client.on('data', bytes => { wire += bytes })
client.on('error', () => { process.exitCode = 75 })
client.on('end', () => {
  try {
    if (JSON.parse(wire).error) process.exitCode = 65
    else console.log(wire)
  } catch {
    process.exitCode = 74
  }
})
