import { workerData, parentPort } from 'node:worker_threads'
import { Ledger } from '../guest/ledger.mjs'
const db = new Ledger(workerData.file)
parentPort.postMessage('ready')
Atomics.wait(new Int32Array(workerData.barrier),0,0,10000)
const receipt = db.apply('race','safe')
db.close()
parentPort.postMessage(receipt)
