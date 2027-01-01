import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { signAfdianParams } from '../afdian-api.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.join(__dirname, '..')
const USER_ID = '69cc8ddc0c1911ed8f3452540025c377'
const BUYER_ID = 'adf397fe8374811eaacee52540025c377'
const TOKEN = 'test-afdian-api-token'
const PLAN_ID = '9aaffb3a98bc11f1966a5254001e7c00'
const SKU_ID = '9ab8cb6698bc11f1b0615254001e7c00'
const ORDER_NO = '202612250000000000000000001'
const ORDER_NO_2 = '202612250000000000000000002'
const ORDER_NO_3 = '202612250000000000000000003'
const ADMIN_KEY = 'test-admin-key'

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      srv.close(() => resolve(port))
    })
  })
}

async function waitFor(fn, timeoutMs = 15000, intervalMs = 80) {
  const started = Date.now()
  let lastError = null
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await fn()
      if (value) return value
    } catch (e) { lastError = e }
    await new Promise(r => setTimeout(r, intervalMs))
  }
  throw lastError || new Error('condition not met in time')
}

function makeOrder(overrides = {}) {
  return {
    out_trade_no: ORDER_NO,
    user_id: BUYER_ID,
    plan_id: PLAN_ID,
    month: 1,
    total_amount: '6.88',
    show_amount: '6.88',
    status: 2,
    remark: '0001234567',
    redeem_id: '',
    product_type: 1,
    discount: '0.00',
    sku_detail: [{ sku_id: SKU_ID, count: 1, name: 'Ring Reader 高级版' }],
    custom_order_id: 'r-reader-0001234567-deadbeef',
    ...overrides
  }
}

function adminKeyHash(key) {
  const salt = crypto.randomBytes(8).toString('hex')
  const hash = crypto.scryptSync(key, salt, 64).toString('hex')
  return salt + ':' + hash
}

async function startMockAfdian() {
  const orders = new Map()
  const requests = []
  const messages = []
  let seq = 0
  let sendAttempts = 0
  let sendMode = 'ok'
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      const allowed = ['/api/open/query-order', '/api/open/send-msg']
      if (req.method !== 'POST' || !allowed.includes(req.url)) {
        res.statusCode = 404
        res.end('{}')
        return
      }
      let body
      try { body = JSON.parse(raw) } catch (e) { res.statusCode = 400; res.end('{}'); return }
      requests.push({ path: req.url, body })
      const expected = signAfdianParams({ token: TOKEN, userId: USER_ID, params: body.params, ts: body.ts })
      if (body.user_id !== USER_ID || body.sign !== expected) {
        res.end(JSON.stringify({ ec: 400005, em: 'sign validation failed' }))
        return
      }
      let params
      try { params = JSON.parse(body.params) } catch (e) {
        res.end(JSON.stringify({ ec: 400003, em: 'params was not valid json string' }))
        return
      }
      if (req.url === '/api/open/send-msg') {
        sendAttempts += 1
        if (sendMode === 'rate_limit') {
          res.end(JSON.stringify({ ec: 400006, em: 'rate limit' }))
          return
        }
        if (sendMode === 'permanent') {
          res.end(JSON.stringify({ ec: 400004, em: 'no valid token found' }))
          return
        }
        messages.push({ recipient: params.recipient, content: params.content })
        res.end(JSON.stringify({ ec: 200, em: 'success', data: {} }))
        return
      }
      if (params.out_trade_no) {
        const order = orders.get(String(params.out_trade_no))
        const list = order ? [order] : []
        res.end(JSON.stringify({ ec: 200, em: '', data: { list, total_count: list.length, total_page: list.length ? 1 : 0 } }))
        return
      }
      const page = Math.max(1, Number(params.page) || 1)
      const all = [...orders.values()].sort((a, b) => b._seq - a._seq)
      const list = all.slice((page - 1) * 50, page * 50)
      res.end(JSON.stringify({
        ec: 200,
        em: '',
        data: { list, total_count: all.length, total_page: Math.max(1, Math.ceil(all.length / 50)) }
      }))
    })
  })
  const port = await freePort()
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve))
  return {
    baseUrl: 'http://127.0.0.1:' + port + '/api/open',
    requests,
    messages,
    addOrder(order) {
      seq += 1
      orders.set(order.out_trade_no, { ...order, _seq: seq })
      return order
    },
    setSendMode(mode) { sendMode = mode },
    getSendAttempts: () => sendAttempts,
    close: () => new Promise(resolve => server.close(resolve))
  }
}

async function startRingServer(env) {
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port
  let logs = ''
  const child = spawn(process.execPath, ['server.js'], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(port),
      STORE_SECRET: 'test-store-secret',
      PURCHASE_SECRET: 'test-purchase-secret',
      ADMIN_SESSION_SECRET: 'test-session-secret',
      PUBLIC_CLAIM_URL: 'https://ring.berrynion.online/claim',
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout.on('data', d => { logs += d })
  child.stderr.on('data', d => { logs += d })
  const stop = async () => {
    if (child.exitCode !== null) return
    child.kill()
    await new Promise(resolve => {
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch (e) {} resolve() }, 2500)
      child.once('exit', () => { clearTimeout(timer); resolve() })
    })
  }
  try {
    await waitFor(async () => {
      try {
        const res = await fetch(base + '/api/health')
        return res.ok
      } catch (e) { return false }
    })
  } catch (e) {
    await stop()
    throw new Error('server did not start: ' + logs)
  }
  return { base, child, stop, logs: () => logs }
}

function verifyWatchCheck(activationCode, deviceCode) {
  const products = JSON.parse(fs.readFileSync(path.join(rootDir, 'products.json'), 'utf8'))
  const product = products.find(p => p.code === 'reader')
  assert.ok(product && product.watchSecret, 'reader watchSecret must exist')
  const prefix = activationCode.slice(0, 8)
  const hex = crypto.createHmac('sha256', product.watchSecret).update(deviceCode + ':' + prefix).digest('hex')
  const expected = String(parseInt(hex.substring(0, 8), 16) % 10000).padStart(4, '0')
  assert.equal(activationCode.slice(8), expected)
}

async function postWebhook(base, order) {
  const res = await fetch(base + '/api/afdian/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ec: 200, em: 'ok', data: { type: 'order', order } })
  })
  return { status: res.status, body: await res.json() }
}

async function claim(base, outTradeNo, deviceCode) {
  const res = await fetch(base + '/api/afdian/claim?outTradeNo=' + encodeURIComponent(outTradeNo) + '&deviceCode=' + encodeURIComponent(deviceCode))
  return { status: res.status, body: await res.json() }
}

async function adminLogin(base, key) {
  const res = await fetch(base + '/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key })
  })
  assert.equal(res.status, 200)
  const setCookie = res.headers.get('set-cookie') || ''
  const match = /rr_admin_session=[^;]+/.exec(setCookie)
  assert.ok(match, 'admin session cookie missing')
  return match[0]
}

async function adminOrders(base, cookie) {
  const res = await fetch(base + '/api/afdian/orders', { headers: { Cookie: cookie } })
  assert.equal(res.status, 200)
  return (await res.json()).orders
}

test('webhook re-queries signed Afdian API, binds once, sends private message and survives restart', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-afdian-flow-'))
  const mock = await startMockAfdian()
  let srv = null
  try {
    mock.addOrder(makeOrder({ out_trade_no: ORDER_NO }))
    const env = {
      RING_DATA_DIR: tmp,
      AFDIAN_USER_ID: USER_ID,
      AFDIAN_API_TOKEN: TOKEN,
      AFDIAN_API_BASE: mock.baseUrl,
      AFDIAN_POLL_INTERVAL_MS: '600000'
    }
    srv = await startRingServer(env)

    // 伪造回调体里的 remark/status/amount，服务端必须忽略，改用官方 API 回查结果。
    const forged = await postWebhook(srv.base, makeOrder({ remark: '9999999999', status: 2, total_amount: '0.01' }))
    assert.equal(forged.status, 200)
    assert.deepEqual(forged.body, { ec: 200, em: '' })
    assert.ok(mock.requests.some(r => r.path === '/api/open/query-order'))

    const okClaim = await claim(srv.base, ORDER_NO, '0001234567')
    assert.equal(okClaim.status, 200)
    assert.equal(okClaim.body.ok, true)
    assert.equal(okClaim.body.product, 'reader')
    assert.equal(okClaim.body.productName, 'Ring Reader')
    assert.equal(okClaim.body.deviceCode, '0001234567')
    assert.match(okClaim.body.activationCode, /^\d{12}$/)
    verifyWatchCheck(okClaim.body.activationCode, '0001234567')

    // 自动私信：发给订单买家，内容含 12 位激活码、设备码、产品名和订单号。
    await waitFor(() => mock.messages.length === 1)
    const msg = mock.messages[0]
    assert.equal(msg.recipient, BUYER_ID)
    assert.match(msg.content, /Ring Reader/)
    assert.ok(msg.content.includes(okClaim.body.activationCode))
    assert.match(msg.content, /0001234567/)
    assert.ok(msg.content.includes(ORDER_NO))
    assert.match(msg.content, /https:\/\/ring\.berrynion\.online\/claim/)
    assert.match(msg.content, /Thank you for purchasing Ring Reader/)
    assert.match(msg.content, /Your 12-digit activation code: /)
    assert.match(msg.content, /Afdian order number: /)

    // 伪造 remark 里的设备码不能领取，错误订单号也不能领取。
    assert.equal((await claim(srv.base, ORDER_NO, '9999999999')).status, 404)
    assert.equal((await claim(srv.base, ORDER_NO_3, '0001234567')).status, 404)
    assert.equal((await claim(srv.base, 'bad', '0001234567')).status, 400)

    // 重复回调必须幂等：同一个激活码、不重复发私信。
    const again = await postWebhook(srv.base, makeOrder({ out_trade_no: ORDER_NO }))
    assert.equal(again.status, 200)
    await new Promise(r => setTimeout(r, 250))
    assert.equal(mock.messages.length, 1)
    assert.equal((await claim(srv.base, ORDER_NO, '0001234567')).body.activationCode, okClaim.body.activationCode)

    // 重启后从加密库重新加载：领取结果不变，也不重复发私信。
    await srv.stop()
    srv = await startRingServer(env)
    await new Promise(r => setTimeout(r, 500))
    const afterRestart = await claim(srv.base, ORDER_NO, '0001234567')
    assert.equal(afterRestart.status, 200)
    assert.equal(afterRestart.body.activationCode, okClaim.body.activationCode)
    assert.equal(mock.messages.length, 1)
  } catch (e) {
    if (srv) console.error('server logs:\n' + srv.logs())
    throw e
  } finally {
    if (srv) await srv.stop()
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('invalid, unpaid and unknown orders never bind or send messages', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-afdian-invalid-'))
  const mock = await startMockAfdian()
  let srv = null
  try {
    mock.addOrder(makeOrder({ out_trade_no: ORDER_NO, remark: 'not-a-device-code' }))
    mock.addOrder(makeOrder({ out_trade_no: ORDER_NO_2, status: 1 }))
    mock.addOrder(makeOrder({ out_trade_no: ORDER_NO_3, plan_id: 'ffffffffffffffffffffffffffffffff' }))
    srv = await startRingServer({
      RING_DATA_DIR: tmp,
      AFDIAN_USER_ID: USER_ID,
      AFDIAN_API_TOKEN: TOKEN,
      AFDIAN_API_BASE: mock.baseUrl,
      AFDIAN_POLL_INTERVAL_MS: '600000'
    })
    // 自动流程：Webhook 对这三类订单都应应答成功，但不会绑定/发私信
    for (const orderNo of [ORDER_NO, ORDER_NO_2, ORDER_NO_3]) {
      const res = await postWebhook(srv.base, makeOrder({ out_trade_no: orderNo, remark: '0001234567', status: 2 }))
      assert.equal(res.status, 200)
      assert.equal(res.body.ec, 200)
    }
    // 未付款、方案不符的订单即使手动领取也不能绑定
    assert.equal((await claim(srv.base, ORDER_NO_2, '0001234567')).status, 404)
    assert.equal((await claim(srv.base, ORDER_NO_3, '0001234567')).status, 404)
    const unknown = await postWebhook(srv.base, makeOrder({ out_trade_no: '202612250000000000000000099' }))
    assert.equal(unknown.status, 200)
    assert.equal(unknown.body.ec, 200)
    assert.equal((await claim(srv.base, '202612250000000000000000099', '0001234567')).status, 404)
    await new Promise(r => setTimeout(r, 250))
    assert.equal(mock.messages.length, 0)
  } catch (e) {
    if (srv) console.error('server logs:\n' + srv.logs())
    throw e
  } finally {
    if (srv) await srv.stop()
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('polling fallback binds a paid order and sends the private message without any webhook', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-afdian-poll-'))
  const mock = await startMockAfdian()
  let srv = null
  try {
    srv = await startRingServer({
      RING_DATA_DIR: tmp,
      AFDIAN_USER_ID: USER_ID,
      AFDIAN_API_TOKEN: TOKEN,
      AFDIAN_API_BASE: mock.baseUrl,
      AFDIAN_POLL_INTERVAL_MS: '1000'
    })
    mock.addOrder(makeOrder({
      out_trade_no: ORDER_NO_2,
      remark: '5555555555',
      custom_order_id: 'r-reader-5555555555-deadbeef'
    }))
    // 不调用 claim，等后台轮询自己绑定并发送私信
    await waitFor(() => mock.messages.length === 1, 8000)
    assert.ok(mock.requests.some(r => {
      try { return r.path === '/api/open/query-order' && JSON.parse(r.body.params).page === 1 } catch (e) { return false }
    }), 'polling must query page 1')
    const got = await claim(srv.base, ORDER_NO_2, '5555555555')
    assert.equal(got.status, 200)
    assert.match(got.body.activationCode, /^\d{12}$/)
    verifyWatchCheck(got.body.activationCode, '5555555555')
    assert.equal(mock.messages[0].recipient, BUYER_ID)
    assert.ok(mock.messages[0].content.includes(got.body.activationCode))
  } catch (e) {
    if (srv) console.error('server logs:\n' + srv.logs())
    throw e
  } finally {
    if (srv) await srv.stop()
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('rate-limited message is retried by rescan and already-sent message requires force to resend', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-afdian-retry-'))
  const mock = await startMockAfdian()
  let srv = null
  try {
    mock.setSendMode('rate_limit')
    mock.addOrder(makeOrder({ out_trade_no: ORDER_NO }))
    srv = await startRingServer({
      RING_DATA_DIR: tmp,
      ADMIN_KEY_HASH: adminKeyHash(ADMIN_KEY),
      AFDIAN_USER_ID: USER_ID,
      AFDIAN_API_TOKEN: TOKEN,
      AFDIAN_API_BASE: mock.baseUrl,
      AFDIAN_POLL_INTERVAL_MS: '600000'
    })
    await waitFor(() => mock.getSendAttempts() >= 1, 5000)
    const cookie = await adminLogin(srv.base, ADMIN_KEY)
    const pendingRow = await waitFor(async () => {
      const rows = await adminOrders(srv.base, cookie)
      const row = rows.find(o => o.out_trade_no === ORDER_NO)
      return row && row.delivery_status === 'pending' ? row : null
    }, 5000)
    assert.equal(pendingRow.status, 'bound')
    assert.ok(Number(pendingRow.delivery_attempts) >= 1)
    assert.match(pendingRow.delivery_error, /400006/)
    assert.equal(mock.messages.length, 0)

    mock.setSendMode('ok')
    const rescan = await fetch(srv.base + '/api/afdian/rescan', { method: 'POST', headers: { Cookie: cookie } })
    assert.equal(rescan.status, 200)
    assert.equal((await rescan.json()).ok, true)
    await waitFor(() => mock.messages.length === 1, 5000)
    const sentRow = await waitFor(async () => {
      const rows = await adminOrders(srv.base, cookie)
      const row = rows.find(o => o.out_trade_no === ORDER_NO)
      return row && row.delivery_status === 'sent' ? row : null
    }, 5000)
    assert.ok(sentRow.delivered_at > 0)

    const claimed = await claim(srv.base, ORDER_NO, '0001234567')
    assert.equal(claimed.status, 200)
    assert.ok(mock.messages[0].content.includes(claimed.body.activationCode))

    const noForce = await fetch(srv.base + '/api/afdian/orders/' + ORDER_NO + '/resend', {
      method: 'POST',
      headers: { Cookie: cookie }
    })
    assert.equal(noForce.status, 409)
    const forced = await fetch(srv.base + '/api/afdian/orders/' + ORDER_NO + '/resend', {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true })
    })
    assert.equal(forced.status, 200)
    assert.equal((await forced.json()).ok, true)
    await waitFor(() => mock.messages.length === 2, 5000)
    assert.equal(mock.messages[1].content, mock.messages[0].content)
  } catch (e) {
    if (srv) console.error('server logs:\n' + srv.logs())
    throw e
  } finally {
    if (srv) await srv.stop()
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('permanent send failure is parked and can be resent manually after fixing the cause', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-afdian-permanent-'))
  const mock = await startMockAfdian()
  let srv = null
  try {
    mock.setSendMode('permanent')
    mock.addOrder(makeOrder({
      out_trade_no: ORDER_NO_3,
      remark: '3333333333',
      custom_order_id: 'r-reader-3333333333-deadbeef'
    }))
    srv = await startRingServer({
      RING_DATA_DIR: tmp,
      ADMIN_KEY_HASH: adminKeyHash(ADMIN_KEY),
      AFDIAN_USER_ID: USER_ID,
      AFDIAN_API_TOKEN: TOKEN,
      AFDIAN_API_BASE: mock.baseUrl,
      AFDIAN_POLL_INTERVAL_MS: '600000'
    })
    await waitFor(() => mock.getSendAttempts() >= 1, 5000)
    const cookie = await adminLogin(srv.base, ADMIN_KEY)
    const failedRow = await waitFor(async () => {
      const rows = await adminOrders(srv.base, cookie)
      const row = rows.find(o => o.out_trade_no === ORDER_NO_3)
      return row && row.delivery_status === 'failed' ? row : null
    }, 5000)
    assert.match(failedRow.delivery_error, /400004/)

    mock.setSendMode('ok')
    const rescan = await fetch(srv.base + '/api/afdian/rescan', { method: 'POST', headers: { Cookie: cookie } })
    assert.equal(rescan.status, 200)
    await new Promise(r => setTimeout(r, 300))
    assert.equal(mock.messages.length, 0, 'permanent failures must not be auto-retried')

    const resend = await fetch(srv.base + '/api/afdian/orders/' + ORDER_NO_3 + '/resend', {
      method: 'POST',
      headers: { Cookie: cookie }
    })
    assert.equal(resend.status, 200)
    assert.equal((await resend.json()).outcome, 'sent')
    await waitFor(() => mock.messages.length === 1, 5000)
    const claimed = await claim(srv.base, ORDER_NO_3, '3333333333')
    assert.equal(claimed.status, 200)
    assert.ok(mock.messages[0].content.includes(claimed.body.activationCode))
  } catch (e) {
    if (srv) console.error('server logs:\n' + srv.logs())
    throw e
  } finally {
    if (srv) await srv.stop()
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('manual claim binds the entered device code when the order remark is missing/invalid', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-afdian-manual-'))
  const mock = await startMockAfdian()
  let srv = null
  try {
    srv = await startRingServer({
      RING_DATA_DIR: tmp,
      AFDIAN_USER_ID: USER_ID,
      AFDIAN_API_TOKEN: TOKEN,
      AFDIAN_API_BASE: mock.baseUrl,
      AFDIAN_POLL_INTERVAL_MS: '600000'
    })
    // 等首次启动轮询跑完，此时还没有新订单
    await new Promise(r => setTimeout(r, 600))
    const noRemark = makeOrder({ out_trade_no: ORDER_NO_2, remark: '', custom_order_id: '', total_amount: '0.00' })
    mock.addOrder(noRemark)
    // 自动流程先收到 Webhook：没有备注会被拒绝，不会绑定也不会发私信
    const webhookRes = await postWebhook(srv.base, noRemark)
    assert.equal(webhookRes.status, 200)
    await new Promise(r => setTimeout(r, 150))
    assert.equal(mock.messages.length, 0)

    // 忘记填备注：买家进领取页输入订单号 + 自己的设备码，核验付款后现场绑定
    const res = await claim(srv.base, ORDER_NO_2, '5555555555')
    assert.equal(res.status, 200)
    assert.equal(res.body.ok, true)
    assert.match(res.body.activationCode, /^\d{12}$/)
    verifyWatchCheck(res.body.activationCode, '5555555555')
    await waitFor(() => mock.messages.length === 1, 5000)
    assert.equal(mock.messages[0].recipient, BUYER_ID)
    assert.ok(mock.messages[0].content.includes(res.body.activationCode))
    assert.match(mock.messages[0].content, /Thank you for purchasing Ring Reader/)

    // 已经绑定后换设备码：拒绝
    assert.equal((await claim(srv.base, ORDER_NO_2, '5555555556')).status, 404)
    // 重复领取同一订单 + 同一设备码：同一个激活码，不重复发私信
    const again = await claim(srv.base, ORDER_NO_2, '5555555555')
    assert.equal(again.status, 200)
    assert.equal(again.body.activationCode, res.body.activationCode)
    await new Promise(r => setTimeout(r, 200))
    assert.equal(mock.messages.length, 1)

    // 未付款订单不能手动领取
    mock.addOrder(makeOrder({
      out_trade_no: ORDER_NO_3,
      status: 1,
      remark: '3333333333',
      custom_order_id: 'r-reader-3333333333-deadbeef'
    }))
    assert.equal((await claim(srv.base, ORDER_NO_3, '3333333333')).status, 404)
  } catch (e) {
    if (srv) console.error('server logs:\n' + srv.logs())
    throw e
  } finally {
    if (srv) await srv.stop()
    await mock.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
