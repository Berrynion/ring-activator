import test from 'node:test'
import assert from 'node:assert/strict'
import { signAfdianParams, makeAfdianRequest, afdianQueryOrders, afdianSendMessage } from '../afdian-api.js'

test('signature matches the official documentation vector', () => {
  assert.equal(
    signAfdianParams({ token: '123', userId: 'abc', params: '{"a":333}', ts: 1624339905 }),
    'a4acc28b81598b7e5d84ebdc3e91710c'
  )
})

test('request signs exactly the params string that is sent', () => {
  const req = makeAfdianRequest({
    token: 't0ken',
    userId: 'u1',
    params: { out_trade_no: '202612250000000000000000001' },
    ts: 1700000000
  })
  assert.equal(req.params, '{"out_trade_no":"202612250000000000000000001"}')
  assert.equal(req.user_id, 'u1')
  assert.equal(req.ts, 1700000000)
  assert.equal(req.sign, signAfdianParams({ token: 't0ken', userId: 'u1', params: req.params, ts: 1700000000 }))
})

test('query-order posts signed JSON with browser UA and returns data', async () => {
  let captured = null
  const fetchImpl = async (url, opts) => {
    captured = { url, opts }
    return { ok: true, status: 200, json: async () => ({ ec: 200, em: '', data: { list: [{ out_trade_no: '123' }] } }) }
  }
  const data = await afdianQueryOrders({
    baseUrl: 'https://afdian.example/api/open/',
    token: 'tok',
    userId: 'uid',
    params: { page: 1 },
    fetchImpl
  })
  assert.equal(captured.url, 'https://afdian.example/api/open/query-order')
  assert.equal(captured.opts.method, 'POST')
  assert.match(captured.opts.headers['User-Agent'], /Mozilla/)
  assert.match(captured.opts.headers['Content-Type'], /application\/json/)
  const body = JSON.parse(captured.opts.body)
  assert.equal(body.user_id, 'uid')
  assert.equal(body.params, '{"page":1}')
  assert.equal(body.sign, signAfdianParams({ token: 'tok', userId: 'uid', params: '{"page":1}', ts: body.ts }))
  assert.deepEqual(data.list, [{ out_trade_no: '123' }])
})

test('missing credentials and API errors reject', async () => {
  await assert.rejects(
    () => afdianQueryOrders({ baseUrl: 'http://127.0.0.1', token: '', userId: 'u', params: { page: 1 } }),
    /credentials/
  )
  const apiError = async () => ({ ok: true, status: 200, json: async () => ({ ec: 400005, em: 'sign validation failed' }) })
  await assert.rejects(
    () => afdianQueryOrders({ baseUrl: 'http://127.0.0.1', token: 't', userId: 'u', params: { page: 1 }, fetchImpl: apiError }),
    /400005/
  )
  const httpError = async () => ({ ok: false, status: 502, json: async () => ({}) })
  await assert.rejects(
    () => afdianQueryOrders({ baseUrl: 'http://127.0.0.1', token: 't', userId: 'u', params: { page: 1 }, fetchImpl: httpError }),
    /HTTP 502/
  )
})

test('send-msg posts recipient and content to /send-msg and keeps ec on API error', async () => {
  let captured = null
  const okFetch = async (url, opts) => {
    captured = { url, opts }
    return { ok: true, status: 200, json: async () => ({ ec: 200, em: 'success', data: {} }) }
  }
  await afdianSendMessage({
    baseUrl: 'https://afdian.example/api/open',
    token: 'tok',
    userId: 'uid',
    recipient: 'buyer-id',
    content: 'code 1234',
    fetchImpl: okFetch
  })
  assert.equal(captured.url, 'https://afdian.example/api/open/send-msg')
  const body = JSON.parse(captured.opts.body)
  assert.deepEqual(JSON.parse(body.params), { recipient: 'buyer-id', content: 'code 1234' })
  assert.equal(body.sign, signAfdianParams({ token: 'tok', userId: 'uid', params: body.params, ts: body.ts }))

  const rateLimited = async () => ({ ok: true, status: 200, json: async () => ({ ec: 400006, em: 'rate limit' }) })
  await assert.rejects(
    () => afdianSendMessage({ baseUrl: 'https://afdian.example/api/open', token: 't', userId: 'u', recipient: 'r', content: 'c', fetchImpl: rateLimited }),
    (err) => Number(err.afdianEc) === 400006 && /400006/.test(err.message)
  )
})
