import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { normalizeDeviceCode, parseAfdianConfig, makeCustomOrderId, buildAfdianOrderUrl } from '../afdian-link.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.join(__dirname, '..')
const PLAN_ID = '9aaffb3a98bc11f1966a5254001e7c00'
const SKU_ID = '9ab8cb6698bc11f1b0615254001e7c00'

function loadConfig() {
  return parseAfdianConfig(JSON.parse(fs.readFileSync(path.join(rootDir, 'afdian-products.json'), 'utf8')))
}

test('device code must be exactly 10 digits and keep leading zeros', () => {
  assert.equal(normalizeDeviceCode('0001234567'), '0001234567')
  assert.equal(normalizeDeviceCode(' 1234567890 '), '1234567890')
  assert.equal(normalizeDeviceCode('123456789'), null)
  assert.equal(normalizeDeviceCode('12345678901'), null)
  assert.equal(normalizeDeviceCode('12345abcde'), null)
  assert.equal(normalizeDeviceCode(''), null)
  assert.equal(normalizeDeviceCode(undefined), null)
})

test('reader config maps to the hidden Afdian item plan and sku', () => {
  const cfg = loadConfig()
  assert.equal(cfg.site, 'https://afdian.com')
  assert.equal(cfg.userId, '69cc8ddc0c1911ed8f3452540025c377')
  const entry = cfg.products.reader
  assert.equal(entry.planId, PLAN_ID)
  assert.equal(entry.skuId, SKU_ID)
  assert.equal(entry.productType, 1)
  assert.equal(entry.price, '8.88')
  assert.equal(entry.priceCents, 888)
})

test('purchase URL carries plan, sku, remark and custom_order_id', () => {
  const cfg = loadConfig()
  const customOrderId = 'r-reader-0001234567-deadbeef'
  const raw = buildAfdianOrderUrl(cfg.products.reader, {
    site: cfg.site,
    deviceCode: '0001234567',
    customOrderId
  })
  const url = new URL(raw)
  assert.equal(url.origin + url.pathname, 'https://afdian.com/order/create')
  assert.equal(url.searchParams.get('product_type'), '1')
  assert.equal(url.searchParams.get('plan_id'), PLAN_ID)
  assert.equal(url.searchParams.get('remark'), '0001234567')
  assert.equal(url.searchParams.get('custom_order_id'), customOrderId)
  assert.deepEqual(JSON.parse(url.searchParams.get('sku')), [{ sku_id: SKU_ID, count: 1 }])
  assert.equal(url.searchParams.has('utm_source'), false)
})

test('custom order id is well formed and unique per link', () => {
  const a = makeCustomOrderId('reader', '0001234567')
  const b = makeCustomOrderId('reader', '0001234567')
  assert.match(a, /^r-reader-0001234567-[a-f0-9]{8}$/)
  assert.match(b, /^r-reader-0001234567-[a-f0-9]{8}$/)
  assert.notEqual(a, b)
  assert.throws(() => makeCustomOrderId('reader', '123'))
  assert.throws(() => makeCustomOrderId('reader', '0001234567', 'zzzz'))
})

test('malformed Afdian config is rejected', () => {
  assert.throws(() => parseAfdianConfig(null))
  assert.throws(() => parseAfdianConfig({ products: { reader: { planId: 'x', productType: 1, skuId: SKU_ID } } }))
  assert.throws(() => parseAfdianConfig({ products: { reader: { planId: PLAN_ID, productType: 1, skuId: '' } } }))
  assert.throws(() => parseAfdianConfig({ products: { reader: { planId: PLAN_ID, productType: 2, skuId: SKU_ID } } }))
  assert.throws(() => parseAfdianConfig({ userId: 'not-a-user-id', products: { reader: { planId: PLAN_ID, productType: 1, skuId: SKU_ID } } }))
  assert.throws(() => parseAfdianConfig({ products: { reader: { planId: PLAN_ID, productType: 1, skuId: SKU_ID, price: 'abc' } } }))
})
