import net from 'node:net'
import fs from 'node:fs'
import { Checkout } from './ledger.mjs'

const socket = process.env.FP_SOCKET || '/tmp/forkproof.sock'
const checkout = new Checkout(process.env.FP_DB || '/data/shop.sqlite')
process.umask(0o077)
const server = net.createServer({ allowHalfOpen: true }, stream => {
  let wire = ''
  stream.setTimeout(5000, () => stream.destroy())
  stream.on('error', () => {})
  stream.on('data', bytes => {
    wire += bytes
    if (wire.length > 512) stream.destroy()
  })
  stream.on('end', () => {
    try {
      const { action, request } = JSON.parse(wire)
      stream.end(JSON.stringify(checkout.dispatch(action, request)))
    } catch {
      stream.end('{"error":"rejected"}')
    }
  })
})
// Only unlink an abandoned socket after checking that no live peer owns it.
if (fs.existsSync(socket)) {
  if (!fs.lstatSync(socket).isSocket()) throw Error('occupied path')
  await new Promise((resolve, reject) => {
    const peer = net.connect(socket)
    peer.on('connect', () => { peer.destroy(); reject(Error('already running')) })
    peer.on('error', e => e.code === 'ECONNREFUSED' ? resolve() : reject(e))
  })
  fs.unlinkSync(socket)
}
server.listen(socket, () => console.log('listening'))
process.on('SIGTERM', () => server.close(() => checkout.ledger.close()))
