import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

export const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(id)

// The first response is durable. The pending delivery and its identity never are.
export class Ledger {
  constructor(file) {
    const db = this.db = new DatabaseSync(file)
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=0;')
    db.exec(`
      CREATE TABLE IF NOT EXISTS stock (sku INTEGER PRIMARY KEY, units INTEGER NOT NULL CHECK(units >= 0));
      INSERT OR IGNORE INTO stock VALUES(1,10);
      CREATE TABLE IF NOT EXISTS orders (n INTEGER PRIMARY KEY, request TEXT NOT NULL, remaining INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS responses (request TEXT PRIMARY KEY, n INTEGER NOT NULL REFERENCES orders(n));
    `)
  }
  apply(request, policy) {
    if (!validId(request) || !['safe','legacy'].includes(policy)) throw Error('bad order')
    const db = this.db
    db.exec('BEGIN IMMEDIATE')
    try {
      const prior = db.prepare('SELECT n FROM responses WHERE request=?').get(request)
      let n = prior?.n
      if (!prior || policy === 'legacy') {
        const stock = db.prepare('UPDATE stock SET units=units-1 WHERE sku=1 AND units>0 RETURNING units').get()
        if (!stock) throw Error('sold out')
        n = db.prepare('INSERT INTO orders(request,remaining) VALUES(?,?)').run(request,stock.units).lastInsertRowid
        db.prepare('INSERT OR IGNORE INTO responses VALUES(?,?)').run(request,n)
      }
      const receipt = { ...db.prepare('SELECT * FROM orders WHERE n=?').get(n) }
      db.exec('COMMIT')
      return receipt
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  read() {
    return {
      units: this.db.prepare('SELECT units FROM stock WHERE sku=1').get().units,
      orders: this.db.prepare('SELECT * FROM orders ORDER BY n').all().map(row => ({...row})),
      responses: this.db.prepare('SELECT * FROM responses ORDER BY request').all().map(row => ({...row}))
    }
  }
  close() { this.db.close() }
}

export class Checkout {
  constructor(file) {
    this.ledger = new Ledger(file)
    this.ram = { nonce: randomUUID(), seq_counter: 0, pending: [], phase: 'idle', reply: null }
  }
  dispatch(action, request) {
    const mem = this.ram
    if (action === 'probe') return { ...structuredClone(mem), ...this.ledger.read() }
    if (!validId(request)) throw Error('bad request')
    if (action === 'commit' && mem.phase === 'idle' && !this.ledger.read().orders.length) {
      const receipt = this.ledger.apply(request,'safe')
      mem.pending.push({ pending_reply_id: randomUUID(), receipt })
      mem.phase = 'waiting'
    } else if (mem.phase === 'waiting' && mem.pending[0].receipt.request === request &&
               ['deliver','drop'].includes(action)) {
      const queued = mem.pending.shift()
      if (action === 'deliver') mem.reply = queued.receipt
      mem.phase = action === 'deliver' ? 'delivered' : 'lost'
    } else if (['safe','legacy'].includes(action) && mem.phase === 'lost' &&
               this.ledger.read().responses[0]?.request === request) {
      mem.reply = this.ledger.apply(request,action)
      mem.phase = action === 'safe' ? 'recovered' : 'duplicated'
    } else {
      throw Error('illegal transition')
    }
    mem.seq_counter++
    return this.dispatch('probe')
  }
}
