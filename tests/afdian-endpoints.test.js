import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.join(__dirname, '..')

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

async function waitForHealth(base, timeoutMs = 15000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(base + '/api/health')
      if (res.ok) return
    } catch (e) {}
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('server did not start in time')
}

test('Afdian purchase link, PNG and SVG endpoints work end to end', async () => {
  const port = await freePort()
  const base = 'http://127.0.0.1:' + port
  const child = spawn(process.execPath, ['server.js'], {
    cwd: rootDir,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let logs = ''
  child.stdout.on('data', d => { logs += d })
  child.stderr.on('data', d => { logs += d })
  try {
    await waitForHealth(base)

    const linkRes = await fetch(base + '/api/afdian/purchase-link?product=reader&deviceCode=0012345678')
    assert.equal(linkRes.status, 200)
    const body = await linkRes.json()
    assert.equal(body.ok, true)
    assert.equal(body.product, 'reader')
    assert.equal(body.deviceCode, '0012345678')
    const orderUrl = new URL(body.orderUrl)
    assert.equal(orderUrl.origin + orderUrl.pathname, 'https://afdian.com/order/create')
    assert.equal(orderUrl.searchParams.get('remark'), '0012345678')
    assert.equal(orderUrl.searchParams.get('custom_order_id'), body.customOrderId)
    assert.equal(orderUrl.searchParams.get('plan_id'), '9aaffb3a98bc11f1966a5254001e7c00')
    assert.deepEqual(JSON.parse(orderUrl.searchParams.get('sku')), [{ sku_id: '9ab8cb6698bc11f1b0615254001e7c00', count: 1 }])
    assert.match(body.qrPngUrl, /^\/api\/afdian\/purchase-qr\.png\?product=reader&deviceCode=0012345678$/)
    assert.match(body.qrSvgUrl, /^\/api\/afdian\/purchase-qr\.svg\?product=reader&deviceCode=0012345678$/)

    const pngRes = await fetch(base + body.qrPngUrl + '&size=256')
    assert.equal(pngRes.status, 200)
    assert.match(pngRes.headers.get('content-type') || '', /image\/png/)
    const png = Buffer.from(await pngRes.arrayBuffer())
    assert.equal(png[0], 0x89)
    assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG')
    assert.equal(png.readUInt32BE(16), 256)

    const svgRes = await fetch(base + body.qrSvgUrl)
    assert.equal(svgRes.status, 200)
    assert.match(svgRes.headers.get('content-type') || '', /image\/svg\+xml/)
    const svg = await svgRes.text()
    assert.match(svg, /<svg[\s>]/)

    const claimPage = await fetch(base + '/claim')
    assert.equal(claimPage.status, 200)
    assert.match(claimPage.headers.get('content-type') || '', /text\/html/)
    assert.match(await claimPage.text(), /\/claim\.js/)
    const homePage = await fetch(base + '/')
    assert.equal(homePage.status, 200)
    const homeHtml = await homePage.text()
    assert.match(homeHtml, /\/claim\.js/)
    assert.match(homeHtml, /Ring Activator v1\.4\.8/)
    const healthBody = await (await fetch(base + '/api/health')).json()
    assert.equal(healthBody.version, '1.4.8')
    assert.equal((await fetch(base + '/redeem.html')).status, 404)
    const claimScript = await fetch(base + '/claim.js')
    assert.equal(claimScript.status, 200)
    assert.match(claimScript.headers.get('content-type') || '', /javascript/)

    const badCode = await fetch(base + '/api/afdian/purchase-link?product=reader&deviceCode=12345')
    assert.equal(badCode.status, 400)
    assert.equal((await badCode.json()).ok, false)

    const badProduct = await fetch(base + '/api/afdian/purchase-link?product=nope&deviceCode=0012345678')
    assert.equal(badProduct.status, 400)

    const notConfigured = await fetch(base + '/api/afdian/purchase-link?product=notes&deviceCode=0012345678')
    assert.equal(notConfigured.status, 404)
    assert.match((await notConfigured.json()).error, /not configured/i)
  } catch (e) {
    if (logs) console.error('server logs:\n' + logs)
    throw e
  } finally {
    if (child.exitCode === null) {
      child.kill()
      await new Promise(resolve => {
        const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch (e) {} resolve() }, 2000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
      })
    }
  }
})

test('container-style env: HOST=0.0.0.0 and PRODUCTS_B64 inject products without products.json', async () => {
  const port = await freePort()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-products-env-'))
  fs.mkdirSync(path.join(tmp, 'files'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'files', 'hello.txt'), '你好，Ring\r\nline2\r\n', 'utf8')
  const products = [{ code: 'reader', name: 'Reader From Env', watchSecret: 'dummy-watch-secret' }]
  const base = 'http://127.0.0.1:' + port
  const child = spawn(process.execPath, ['server.js'], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '0.0.0.0',
      RING_DATA_DIR: tmp,
      PRODUCTS_B64: Buffer.from(JSON.stringify(products), 'utf8').toString('base64')
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let logs = ''
  child.stdout.on('data', d => { logs += d })
  child.stderr.on('data', d => { logs += d })
  try {
    await waitForHealth(base)
    assert.match(logs, /http:\/\/0\.0\.0\.0:/)
    const productsRes = await fetch(base + '/api/products')
    assert.equal(productsRes.status, 200)
    const productsBody = await productsRes.json()
    assert.equal(productsBody.products[0].name, 'Reader From Env')
    const linkRes = await fetch(base + '/api/afdian/purchase-link?product=reader&deviceCode=0012345678')
    assert.equal(linkRes.status, 200)
    assert.equal((await linkRes.json()).productName, 'Reader From Env')
    const fileRes = await fetch(base + '/file/hello.txt')
    assert.equal(fileRes.status, 200)
    assert.match(fileRes.headers.get('content-type') || '', /text\/plain/)
    assert.equal(await fileRes.text(), '你好，Ring\r\nline2\r\n')
    assert.equal((await fetch(base + '/file/not-found.txt')).status, 404)
    assert.equal((await fetch(base + '/file/' + encodeURIComponent('../products.json'))).status, 400)
  } catch (e) {
    console.error('server logs:\n' + logs)
    throw e
  } finally {
    if (child.exitCode === null) {
      child.kill()
      await new Promise(resolve => {
        const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch (e) {} resolve() }, 2000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
      })
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('expired /file entries are cleaned on startup while fresh files remain', async () => {
  const port = await freePort()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-file-cleanup-'))
  const filesDir = path.join(tmp, 'files')
  fs.mkdirSync(filesDir, { recursive: true })
  const oldFile = path.join(filesDir, 'old.txt')
  fs.writeFileSync(oldFile, 'old file', 'utf8')
  const past = new Date(Date.now() - 2 * 60 * 60 * 1000)
  fs.utimesSync(oldFile, past, past)
  fs.writeFileSync(path.join(filesDir, 'fresh.txt'), 'fresh file', 'utf8')
  const base = 'http://127.0.0.1:' + port
  const child = spawn(process.execPath, ['server.js'], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(port),
      RING_DATA_DIR: tmp,
      AFDIAN_API_TOKEN: '',
      FILE_RETENTION_HOURS: '1',
      FILE_CLEANUP_INTERVAL_MS: '1000'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  try {
    await waitForHealth(base)
    assert.equal((await fetch(base + '/file/old.txt')).status, 404)
    assert.equal(await (await fetch(base + '/file/fresh.txt')).text(), 'fresh file')
  } finally {
    if (child.exitCode === null) {
      child.kill()
      await new Promise(resolve => {
        const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch (e) {} resolve() }, 2000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
      })
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('public TXT upload returns a working /file direct link and rejects invalid input', async () => {
  const port = await freePort()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-upload-test-'))
  const base = 'http://127.0.0.1:' + port
  const child = spawn(process.execPath, ['server.js'], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(port),
      RING_DATA_DIR: tmp,
      AFDIAN_API_TOKEN: '',
      FILE_RETENTION_HOURS: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  try {
    await waitForHealth(base)
    const page = await fetch(base + '/upload')
    assert.equal(page.status, 200)
    const uploadHtml = await page.text()
    assert.match(uploadHtml, /\/upload\.js/)
    assert.match(uploadHtml, /historySection/)
    const content = '你好，Ring 上传测试\r\nline 2\r\n'
    const up = await fetch(base + '/api/files/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from(content, 'utf8')
    })
    assert.equal(up.status, 200)
    const body = await up.json()
    assert.equal(body.ok, true)
    assert.match(body.url, /^\/file\/[a-f0-9]{24}\.txt$/)
    assert.equal(body.retentionHours, 1)
    const file = await fetch(base + body.url)
    assert.equal(file.status, 200)
    assert.match(file.headers.get('content-type') || '', /text\/plain/)
    assert.equal(await file.text(), content)

    const empty = await fetch(base + '/api/files/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.alloc(0)
    })
    assert.equal(empty.status, 400)
    const invalidUtf8 = await fetch(base + '/api/files/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.from([0xff, 0xfe, 0xfd])
    })
    assert.equal(invalidUtf8.status, 400)
  } finally {
    if (child.exitCode === null) {
      child.kill()
      await new Promise(resolve => {
        const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch (e) {} resolve() }, 2000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
      })
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('upload auto-deletes oldest files when storage quota would be exceeded', async () => {
  const port = await freePort()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ring-quota-test-'))
  const base = 'http://127.0.0.1:' + port
  const child = spawn(process.execPath, ['server.js'], {
    cwd: rootDir,
    env: {
      ...process.env,
      PORT: String(port),
      RING_DATA_DIR: tmp,
      AFDIAN_API_TOKEN: '',
      UPLOAD_MAX_TOTAL_MB: '1',
      UPLOAD_MAX_PER_HOUR: '100'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  try {
    await waitForHealth(base)
    const a = Buffer.alloc(600 * 1024, 'a')
    const b = Buffer.alloc(600 * 1024, 'b')
    const upA = await fetch(base + '/api/files/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'x-real-ip': '10.60.0.1' },
      body: a
    })
    assert.equal(upA.status, 200)
    const jsonA = await upA.json()
    assert.equal(jsonA.quotaRemoved, 0)
    const upB = await fetch(base + '/api/files/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'x-real-ip': '10.60.0.2' },
      body: b
    })
    assert.equal(upB.status, 200)
    const jsonB = await upB.json()
    assert.equal(jsonB.quotaRemoved, 1)
    assert.equal((await fetch(base + jsonA.url)).status, 404)
    const fileB = await fetch(base + jsonB.url)
    assert.equal(fileB.status, 200)
    assert.equal((await fileB.text())[0], 'b')
  } finally {
    if (child.exitCode === null) {
      child.kill()
      await new Promise(resolve => {
        const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch (e) {} resolve() }, 2000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
      })
    }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
