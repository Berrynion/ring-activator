(function () {
  'use strict'

  var PAGE = 50
  var bindingsCache = []
  var tokenRows = []
  var logRows = []
  var revokedRows = []
  var tokenPage = 1
  var bindPage = 1
  var logPage = 1
  var revokedPage = 1
  var autoTimer = null

  function $(id) { return document.getElementById(id) }
  function setText(id, text) { const el = $(id); if (el) el.textContent = text }

  var pick = Math.random() < 0.5 ? 0 : 1
  var bgEl = document.querySelector('.page-bg')
  if (bgEl) {
    bgEl.style.backgroundImage =
      "linear-gradient(160deg, rgba(20, 10, 40, 0.18), rgba(20, 10, 40, 0.4)), url('/bg-" +
      (pick === 1 ? 'b' : 'a') + ".jpg')"
  }

  function toast(text, type) {
    var host = $('toastHost')
    if (!host) return
    var el = document.createElement('div')
    el.className = 'toast' + (type ? ' ' + type : '')
    el.textContent = text
    host.appendChild(el)
    setTimeout(function () {
      el.style.opacity = '0'
      el.style.transform = 'translateY(6px)'
      el.style.transition = 'opacity .2s, transform .2s'
      setTimeout(function () { el.remove() }, 220)
    }, 2400)
  }

  function setLoading(id, on) {
    var el = $(id)
    if (el) el.classList.toggle('show', !!on)
  }
  function setEmpty(id, on) {
    var el = $(id)
    if (el) el.classList.toggle('hidden', !on)
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch (e) {}
    try {
      var ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.left = '-9999px'
      document.body.appendChild(ta)
      ta.select()
      var ok = document.execCommand('copy')
      document.body.removeChild(ta)
      return ok
    } catch (e) {
      return false
    }
  }

  function downloadText(filename, text) {
    var blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    var a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(function () { URL.revokeObjectURL(a.href) }, 800)
  }

  function csvEscape(v) {
    return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'
  }
  function toCsv(rows) {
    return rows.map(function (r) {
      return r.map(csvEscape).join(',')
    }).join('\n')
  }

  function stamp() {
    var d = new Date()
    var p = function (n) { return String(n).padStart(2, '0') }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes())
  }

  function relTime(ts) {
    if (!ts) return '-'
    var d = Date.now() - ts
    if (d < 60 * 1000) return '刚刚'
    if (d < 60 * 60 * 1000) return Math.floor(d / 60000) + ' 分钟前'
    if (d < 24 * 60 * 60 * 1000) return Math.floor(d / 3600000) + ' 小时前'
    return new Date(ts).toLocaleString()
  }

  function askConfirm(title, body, danger) {
    return new Promise(function (resolve) {
      $('modalTitle').textContent = title
      $('modalBody').textContent = body
      $('modalOk').className = danger === false ? '' : 'danger'
      $('modalOk').textContent = '确定'
      $('modalRoot').classList.remove('hidden')
      function done(ok) {
        $('modalRoot').classList.add('hidden')
        $('modalOk').removeEventListener('click', onOk)
        $('modalCancel').removeEventListener('click', onCancel)
        resolve(ok)
      }
      function onOk() { done(true) }
      function onCancel() { done(false) }
      $('modalOk').addEventListener('click', onOk)
      $('modalCancel').addEventListener('click', onCancel)
    })
  }

  function showLogin() {
    $('loginBox').classList.remove('hidden')
    $('appBox').classList.add('hidden')
    $('headerActions').hidden = true
    stopAuto()
  }
  function showApp() {
    $('loginBox').classList.add('hidden')
    $('appBox').classList.remove('hidden')
    $('headerActions').hidden = false
    gotoSection(currentView())
    refreshAll()
  }

  async function api(url, options) {
    const res = await fetch(url, Object.assign({ credentials: 'same-origin' }, options || {}))
    let data = {}
    try { data = await res.json() } catch (e) {}
    if (res.status === 401) { showLogin(); throw new Error('登录已过期') }
    if (!res.ok) throw new Error(data.error || res.statusText)
    return data
  }

  function cell(text, cls) {
    const td = document.createElement('td')
    if (cls) td.className = cls
    td.textContent = text == null ? '-' : String(text)
    return td
  }

  function smallBtn(label, cls, onClick) {
    var btn = document.createElement('button')
    btn.className = (cls || 'secondary') + ' btn-small'
    btn.type = 'button'
    btn.textContent = label
    btn.addEventListener('click', onClick)
    return btn
  }

  function renderPager(id, page, totalPages, onPage) {
    var el = $(id)
    if (!el) return
    el.replaceChildren()
    if (totalPages <= 1) return
    var info = document.createElement('span')
    info.className = 'pg-info'
    info.textContent = page + ' / ' + totalPages
    el.appendChild(smallBtn('上一页', 'secondary', function () {
      if (page > 1) onPage(page - 1)
    }))
    el.appendChild(info)
    el.appendChild(smallBtn('下一页', 'secondary', function () {
      if (page < totalPages) onPage(page + 1)
    }))
  }

  function markUpdated() {
    var t = new Date().toLocaleTimeString()
    setText('liveMeta', '更新于 ' + t)
    $('liveMeta').classList.add('on')
    setText('headerSub', '激活数据看板 · 兑换码管理')
  }

  function gotoSection(id) {
    if (!document.getElementById(id)) id = 'sec-board'
    document.querySelectorAll('.admin-view').forEach(function (el) {
      el.classList.toggle('hidden', el.id !== id)
    })
    document.querySelectorAll('.nav-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-target') === id)
    })
    try { history.replaceState(null, '', '#' + id) } catch (e) {}
  }
  function currentView() {
    var id = String(location.hash || '').replace('#', '')
    return document.getElementById(id) ? id : 'sec-board'
  }

  async function refreshAll() {
    await Promise.all([
      loadStats().catch(function () {}),
      loadProducts().catch(function () {}),
      loadBindings().catch(function () {}),
      loadTokens().catch(function () {}),
      loadLogs().catch(function () {}),
      loadRevoked().catch(function () {})
    ])
    markUpdated()
  }

  async function loadStats() {
    try {
      const data = await api('/api/stats')
      setText('statTotal', data.total)
      setText('statToday', data.today)
      setText('statYesterday', data.yesterday)
      setText('statUnbound', data.unbound == null ? '-' : data.unbound)
      setText('statGenerated', data.generated == null ? '-' : data.generated)
      setText('statRevoked', data.revoked == null ? '-' : data.revoked)

      var deltaEl = $('statDelta')
      var delta = (data.today || 0) - (data.yesterday || 0)
      deltaEl.className = 'kpi-delta' + (delta > 0 ? ' up' : delta < 0 ? ' down' : '')
      deltaEl.textContent = delta > 0 ? ('较昨日 +' + delta) : delta < 0 ? ('较昨日 ' + delta) : '与昨日持平'

      const dt = $('dailyTbody')
      dt.replaceChildren()
      var weekSum = 0
      var max = 1
      ;(data.days || []).forEach(function (d) {
        weekSum += d.count
        if (d.count > max) max = d.count
        const tr = document.createElement('tr')
        tr.appendChild(cell(d.date))
        tr.appendChild(cell(d.count))
        dt.appendChild(tr)
      })
      setText('weekBadge', weekSum)
      setEmpty('dailyEmpty', !(data.days && data.days.length))

      var chart = $('weekChart')
      chart.replaceChildren()
      ;(data.days || []).forEach(function (d) {
        var col = document.createElement('div')
        col.className = 'chart-col'
        var n = document.createElement('b')
        n.textContent = d.count
        var bar = document.createElement('div')
        bar.className = 'bar'
        bar.style.height = Math.max(6, Math.round((d.count / max) * 100)) + '%'
        var lab = document.createElement('span')
        lab.textContent = String(d.date).slice(5)
        col.appendChild(n)
        col.appendChild(bar)
        col.appendChild(lab)
        chart.appendChild(col)
      })

      const ps = $('productStats')
      ps.replaceChildren()
      var pmax = 1
      ;(data.byProduct || []).forEach(function (p) { if (p.count > pmax) pmax = p.count })
      if (!data.byProduct || !data.byProduct.length) {
        setEmpty('productEmpty', true)
      } else {
        setEmpty('productEmpty', false)
        data.byProduct.forEach(function (p) {
          const div = document.createElement('div')
          const span = document.createElement('span')
          const bar = document.createElement('div')
          const fill = document.createElement('i')
          const b = document.createElement('b')
          span.textContent = p.name
          bar.className = 'product-bar'
          fill.style.width = Math.max(4, Math.round((p.count / pmax) * 100)) + '%'
          bar.appendChild(fill)
          b.textContent = p.count
          div.appendChild(span)
          div.appendChild(bar)
          div.appendChild(b)
          ps.appendChild(div)
        })
      }
    } catch (e) {
      setText('listMsg', '错误：' + e.message)
      toast(e.message, 'err')
    }
  }

  function fillSelect(sel, products, withAll, keep) {
    sel.replaceChildren()
    if (withAll) {
      const all = document.createElement('option')
      all.value = ''
      all.textContent = '全部产品'
      sel.appendChild(all)
    }
    products.forEach(function (p) {
      const o = document.createElement('option')
      o.value = p.code
      o.textContent = p.name
      sel.appendChild(o)
    })
    if (keep != null && Array.prototype.some.call(sel.options, function (o) { return o.value === keep })) {
      sel.value = keep
    }
  }

  async function loadProducts() {
    const data = await api('/api/products')
    const products = data.products || []
    fillSelect($('product'), products, false, $('product').value)
    fillSelect($('tokenProduct'), products, true, $('tokenProduct').value)
    fillSelect($('bindProduct'), products, true, $('bindProduct').value)
  }

  function syncCountChips() {
    var n = String(parseInt($('count').value || '100', 10))
    document.querySelectorAll('#countChips .chip').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-count') === n)
    })
  }

  async function genTokens() {
    const count = parseInt($('count').value || '100', 10)
    const product = $('product').value
    $('genBtn').disabled = true
    try {
      const data = await api('/api/gen-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: count, product: product })
      })
      $('tokens').value = data.tokens.join('\n')
      $('delivery').value = data.deliveryTexts.join('\n')
      setText('genMsg', '已生成 ' + data.count + ' 枚')
      toast('已生成 ' + data.count + ' 枚兑换码', 'ok')
      loadTokens().catch(function () {})
      loadStats().catch(function () {})
    } catch (e) {
      setText('genMsg', '错误：' + e.message)
      toast(e.message, 'err')
    } finally {
      $('genBtn').disabled = false
    }
  }

  async function copyField(id, okMsg) {
    const text = $(id).value || ''
    if (!text.trim()) {
      toast('没有可复制的内容', 'err')
      return
    }
    const ok = await copyText(text)
    setText('genMsg', ok ? okMsg : '复制失败，请手动选择')
    toast(ok ? okMsg : '复制失败', ok ? 'ok' : 'err')
  }

  function downloadField(id, filename, emptyMsg) {
    const text = $(id).value || ''
    if (!text.trim()) {
      toast(emptyMsg, 'err')
      return
    }
    downloadText(filename, text)
    toast('已开始下载', 'ok')
  }

  function renderTokens() {
    const tb = $('tokenTbody')
    tb.replaceChildren()
    var totalPages = Math.max(1, Math.ceil(tokenRows.length / PAGE))
    if (tokenPage > totalPages) tokenPage = totalPages
    var slice = tokenRows.slice((tokenPage - 1) * PAGE, tokenPage * PAGE)
    slice.forEach(function (t) {
      const tr = document.createElement('tr')
      var timeTd = cell(relTime(t.created_at))
      timeTd.title = t.created_at ? new Date(t.created_at).toLocaleString() : ''
      tr.appendChild(timeTd)
      tr.appendChild(cell(t.productName || t.product || '-'))
      tr.appendChild(cell(t.token, 'mono'))
      const st = document.createElement('td')
      const badge = document.createElement('span')
      badge.className = 'badge ' + (t.bound ? 'badge-ok' : 'badge-muted')
      badge.textContent = t.bound ? '已绑定' : '未绑定'
      st.appendChild(badge)
      tr.appendChild(st)
      const td = document.createElement('td')
      td.className = 'table-actions'
      td.appendChild(smallBtn('复制', 'secondary', async function () {
        var ok = await copyText(t.token)
        toast(ok ? '已复制兑换码' : '复制失败', ok ? 'ok' : 'err')
      }))
      td.appendChild(smallBtn('删', 'danger', function () { delToken(t.token_hash) }))
      tr.appendChild(td)
      tb.appendChild(tr)
    })
    setEmpty('tokenEmpty', tokenRows.length === 0)
    renderPager('tokenPager', tokenPage, totalPages, function (p) {
      tokenPage = p
      renderTokens()
    })
  }

  async function loadTokens() {
    setLoading('tokenLoading', true)
    try {
      const product = $('tokenProduct').value || ''
      const status = $('tokenStatus').value || 'all'
      const q = $('tokenQuery').value.trim()
      const params = new URLSearchParams({ limit: '5000', status: status })
      if (product) params.set('product', product)
      if (q) params.set('q', q)
      const data = await api('/api/tokens?' + params.toString())
      tokenRows = data.tokens || []
      tokenPage = 1
      setText('tokenBadge', data.total)
      setText('tokenMsg', tokenRows.length ? ('显示 ' + tokenRows.length + ' 条') : '')
      renderTokens()
    } catch (e) {
      setText('tokenMsg', '错误：' + e.message)
      toast(e.message, 'err')
    } finally {
      setLoading('tokenLoading', false)
    }
  }

  async function delToken(hash) {
    var ok = await askConfirm('删除兑换码', '删除后该兑换码将无法再激活，对应绑定也会被撤销。')
    if (!ok) return
    try {
      const data = await api('/api/tokens/' + encodeURIComponent(hash), { method: 'DELETE' })
      setText('tokenMsg', '已删除，并撤销了 ' + (data.bindingRemoved || 0) + ' 条绑定')
      toast('兑换码已删除并撤销', 'ok')
      loadTokens().catch(function () {})
      loadBindings().catch(function () {})
      loadStats().catch(function () {})
      loadRevoked().catch(function () {})
    } catch (e) {
      setText('tokenMsg', '错误：' + e.message)
      toast(e.message, 'err')
    }
  }

  function filteredLogs() {
    var event = $('logEvent').value || ''
    var q = ($('logQuery').value || '').trim().toLowerCase()
    return logRows.filter(function (l) {
      if (event && l.event !== event) return false
      if (!q) return true
      var hay = [l.ip, l.event, l.extra, l.t].map(function (x) { return String(x || '').toLowerCase() }).join(' ')
      return hay.indexOf(q) >= 0
    })
  }

  function renderLogs() {
    var list = filteredLogs()
    const tb = $('logTbody')
    tb.replaceChildren()
    var totalPages = Math.max(1, Math.ceil(list.length / PAGE))
    if (logPage > totalPages) logPage = totalPages
    list.slice((logPage - 1) * PAGE, logPage * PAGE).forEach(function (l) {
      const tr = document.createElement('tr')
      tr.appendChild(cell(l.t ? new Date(l.t).toLocaleString() : '-'))
      tr.appendChild(cell(l.ip || '-', 'mono'))
      tr.appendChild(cell(l.event || '-'))
      tr.appendChild(cell(l.extra || ''))
      tb.appendChild(tr)
    })
    setEmpty('logEmpty', list.length === 0)
    renderPager('logPager', logPage, totalPages, function (p) {
      logPage = p
      renderLogs()
    })
  }

  async function loadLogs() {
    setLoading('logLoading', true)
    try {
      const data = await api('/api/logs?limit=300')
      logRows = data.logs || []
      var events = {}
      logRows.forEach(function (l) { if (l.event) events[l.event] = true })
      var sel = $('logEvent')
      var cur = sel.value
      sel.replaceChildren()
      var all = document.createElement('option')
      all.value = ''
      all.textContent = '全部事件'
      sel.appendChild(all)
      Object.keys(events).sort().forEach(function (ev) {
        var o = document.createElement('option')
        o.value = ev
        o.textContent = ev
        sel.appendChild(o)
      })
      if (cur && events[cur]) sel.value = cur
      setText('logBadge', data.count)
      setText('logMsg', '')
      logPage = 1
      renderLogs()
    } catch (e) {
      setText('logMsg', '错误：' + e.message)
      toast(e.message, 'err')
    } finally {
      setLoading('logLoading', false)
    }
  }

  async function clearLogs() {
    var ok = await askConfirm('清空后台日志', '只清空最近 1 小时日志文件，不影响兑换码和绑定。')
    if (!ok) return
    try {
      await api('/api/logs/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      setText('logMsg', '日志已清空')
      toast('日志已清空', 'ok')
      loadLogs().catch(function () {})
    } catch (e) {
      setText('logMsg', '错误：' + e.message)
      toast(e.message, 'err')
    }
  }

  function filteredBindings() {
    const product = $('bindProduct').value || ''
    const q = ($('bindQuery').value || '').trim().toLowerCase()
    return bindingsCache.filter(function (b) {
      if (product && b.product !== product) return false
      if (!q) return true
      const hay = [b.device_code, b.activation_code, b.product_name, b.product]
        .map(function (x) { return String(x || '').toLowerCase() })
        .join(' ')
      return hay.indexOf(q) >= 0
    })
  }

  function renderBindings() {
    const tb = $('tbody')
    tb.replaceChildren()
    var list = filteredBindings()
    var totalPages = Math.max(1, Math.ceil(list.length / PAGE))
    if (bindPage > totalPages) bindPage = totalPages
    list.slice((bindPage - 1) * PAGE, bindPage * PAGE).forEach(function (b) {
      const tr = document.createElement('tr')
      tr.appendChild(cell(b.product_name || b.product || '-'))
      tr.appendChild(cell(b.device_code, 'mono'))
      tr.appendChild(cell(b.activation_code, 'mono'))
      var timeTd = cell(relTime(b.created_at))
      timeTd.title = b.created_at ? new Date(b.created_at).toLocaleString() : ''
      tr.appendChild(timeTd)
      const td = document.createElement('td')
      td.className = 'table-actions'
      td.appendChild(smallBtn('复制激活码', 'secondary', async function () {
        var ok = await copyText(b.activation_code)
        toast(ok ? '已复制激活码' : '复制失败', ok ? 'ok' : 'err')
      }))
      td.appendChild(smallBtn('删', 'danger', function () { delBinding(b.token_hash) }))
      tr.appendChild(td)
      tb.appendChild(tr)
    })
    setText('statBadge', bindingsCache.length)
    setEmpty('bindEmpty', list.length === 0)
    renderPager('bindPager', bindPage, totalPages, function (p) {
      bindPage = p
      renderBindings()
    })
  }

  async function loadBindings() {
    setLoading('bindLoading', true)
    try {
      const data = await api('/api/bindings')
      bindingsCache = data.bindings || []
      setText('listMsg', '')
      bindPage = 1
      renderBindings()
    } catch (e) {
      setText('listMsg', '错误：' + e.message)
      toast(e.message, 'err')
    } finally {
      setLoading('bindLoading', false)
    }
  }

  async function delBinding(hash) {
    var ok = await askConfirm('删除绑定', '删除后对应兑换码将无法再激活。')
    if (!ok) return
    try {
      await api('/api/bindings/' + encodeURIComponent(hash), { method: 'DELETE' })
      toast('绑定已删除并撤销兑换码', 'ok')
      loadBindings().catch(function () {})
      loadTokens().catch(function () {})
      loadStats().catch(function () {})
      loadRevoked().catch(function () {})
    } catch (e) {
      toast(e.message, 'err')
    }
  }

  function renderRevoked() {
    const tb = $('revokedTbody')
    tb.replaceChildren()
    var totalPages = Math.max(1, Math.ceil(revokedRows.length / PAGE))
    if (revokedPage > totalPages) revokedPage = totalPages
    revokedRows.slice((revokedPage - 1) * PAGE, revokedPage * PAGE).forEach(function (r) {
      const tr = document.createElement('tr')
      var timeTd = cell(r.revoked_at ? new Date(r.revoked_at).toLocaleString() : '-')
      tr.appendChild(timeTd)
      tr.appendChild(cell(String(r.token_hash || '').substring(0, 16) + '…', 'mono'))
      tb.appendChild(tr)
    })
    setEmpty('revokedEmpty', revokedRows.length === 0)
    renderPager('revokedPager', revokedPage, totalPages, function (p) {
      revokedPage = p
      renderRevoked()
    })
  }

  async function loadRevoked() {
    setLoading('revokedLoading', true)
    try {
      const data = await api('/api/revoked')
      revokedRows = data.revoked || []
      setText('revokedBadge', data.count || 0)
      setText('revokedMsg', '')
      revokedPage = 1
      renderRevoked()
    } catch (e) {
      setText('revokedMsg', '错误：' + e.message)
      toast(e.message, 'err')
    } finally {
      setLoading('revokedLoading', false)
    }
  }

  async function clearAll() {
    const c = $('clearConfirm').value.trim()
    if (c !== 'DELETE ALL') {
      setText('clearMsg', '请先输入 DELETE ALL')
      toast('请先输入 DELETE ALL', 'err')
      return
    }
    var ok = await askConfirm('再次确认清空', '所有已生成兑换码都会失效，且进入撤销名单。')
    if (!ok) return
    try {
      const data = await api('/api/clear-bindings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: c })
      })
      setText('clearMsg', '已清空绑定 ' + data.removedBindings + ' 条、兑换码 ' + data.removedTokens + ' 条，全部已撤销')
      toast('已清空全部数据', 'ok')
      $('clearConfirm').value = ''
      refreshAll()
    } catch (e) {
      setText('clearMsg', '错误：' + e.message)
      toast(e.message, 'err')
    }
  }

  async function login() {
    const key = $('adminKey').value.trim()
    setText('loginMsg', '')
    $('loginBtn').disabled = true
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: key })
      })
      const data = await res.json()
      if (!data.ok) throw new Error(data.error || '登录失败')
      toast('登录成功', 'ok')
      showApp()
    } catch (e) {
      setText('loginMsg', '错误：' + e.message)
      toast(e.message, 'err')
    } finally {
      $('loginBtn').disabled = false
    }
  }

  async function logout() {
    stopAuto()
    try {
      await fetch('/api/admin/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      })
    } catch (e) {}
    $('adminKey').value = ''
    showLogin()
    toast('已退出登录', 'ok')
  }

  function startAuto() {
    stopAuto()
    autoTimer = setInterval(function () { refreshAll() }, 30000)
    $('autoRefreshBtn').setAttribute('aria-pressed', 'true')
    $('autoRefreshBtn').textContent = '自动刷新中'
    $('liveMeta').classList.add('on')
  }
  function stopAuto() {
    if (autoTimer) clearInterval(autoTimer)
    autoTimer = null
    if ($('autoRefreshBtn')) {
      $('autoRefreshBtn').setAttribute('aria-pressed', 'false')
      $('autoRefreshBtn').textContent = '自动刷新'
    }
  }

  document.querySelectorAll('.nav-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { gotoSection(btn.getAttribute('data-target')) })
  })
  window.addEventListener('hashchange', function () { gotoSection(currentView()) })
  document.querySelectorAll('#countChips .chip').forEach(function (btn) {
    btn.addEventListener('click', function () {
      $('count').value = btn.getAttribute('data-count')
      syncCountChips()
    })
  })
  $('count').addEventListener('input', syncCountChips)

  $('loginBtn').addEventListener('click', login)
  $('adminKey').addEventListener('keydown', function (e) { if (e.key === 'Enter') login() })
  $('toggleKeyBtn').addEventListener('click', function () {
    var input = $('adminKey')
    var show = input.type === 'password'
    input.type = show ? 'text' : 'password'
    $('toggleKeyBtn').textContent = show ? '隐藏' : '显示'
  })
  $('logoutBtn').addEventListener('click', logout)
  $('refreshAllBtn').addEventListener('click', function () { refreshAll() })
  $('autoRefreshBtn').addEventListener('click', function () {
    if (autoTimer) stopAuto()
    else startAuto()
  })
  $('genBtn').addEventListener('click', genTokens)
  $('copyRawBtn').addEventListener('click', function () { copyField('tokens', '已复制原始码') })
  $('copyDeliveryBtn').addEventListener('click', function () { copyField('delivery', '已复制发货文案') })
  $('dlRawBtn').addEventListener('click', function () {
    downloadField('tokens', 'ring-tokens-' + stamp() + '.txt', '没有可下载的原始码')
  })
  $('dlDeliveryBtn').addEventListener('click', function () {
    downloadField('delivery', 'ring-delivery-' + stamp() + '.txt', '没有可下载的发货文案')
  })
  $('refreshBtn').addEventListener('click', function () { loadBindings().catch(function () {}) })
  $('loadTokensBtn').addEventListener('click', function () { loadTokens().catch(function () {}) })
  $('exportTokensBtn').addEventListener('click', function () {
    if (!tokenRows.length) return toast('没有可导出的兑换码', 'err')
    var csv = toCsv([['时间', '产品', '兑换码', '状态']].concat(tokenRows.map(function (t) {
      return [t.created_at ? new Date(t.created_at).toLocaleString() : '', t.productName || t.product || '', t.token, t.bound ? '已绑定' : '未绑定']
    })))
    downloadText('ring-tokens-' + stamp() + '.csv', csv)
    toast('已导出兑换码 CSV', 'ok')
  })
  $('loadLogsBtn').addEventListener('click', function () { loadLogs().catch(function () {}) })
  $('clearLogsBtn').addEventListener('click', function () { clearLogs().catch(function () {}) })
  $('exportLogsBtn').addEventListener('click', function () {
    var list = filteredLogs()
    if (!list.length) return toast('没有可导出的日志', 'err')
    var csv = toCsv([['时间', 'IP', '事件', '详情']].concat(list.map(function (l) {
      return [l.t || '', l.ip || '', l.event || '', l.extra || '']
    })))
    downloadText('ring-logs-' + stamp() + '.csv', csv)
    toast('已导出日志 CSV', 'ok')
  })
  $('tokenProduct').addEventListener('change', function () { loadTokens().catch(function () {}) })
  $('tokenStatus').addEventListener('change', function () { loadTokens().catch(function () {}) })
  $('tokenQuery').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') loadTokens().catch(function () {})
  })
  $('bindProduct').addEventListener('change', function () { bindPage = 1; renderBindings() })
  $('bindQuery').addEventListener('input', function () { bindPage = 1; renderBindings() })
  $('exportBindsBtn').addEventListener('click', function () {
    var list = filteredBindings()
    if (!list.length) return toast('没有可导出的绑定', 'err')
    var csv = toCsv([['产品', '设备码', '激活码', '时间']].concat(list.map(function (b) {
      return [b.product_name || b.product || '', b.device_code, b.activation_code, b.created_at ? new Date(b.created_at).toLocaleString() : '']
    })))
    downloadText('ring-bindings-' + stamp() + '.csv', csv)
    toast('已导出绑定 CSV', 'ok')
  })
  $('logEvent').addEventListener('change', function () { logPage = 1; renderLogs() })
  $('logQuery').addEventListener('input', function () { logPage = 1; renderLogs() })
  $('loadRevokedBtn').addEventListener('click', function () { loadRevoked().catch(function () {}) })
  $('clearBtn').addEventListener('click', clearAll)
  $('modalRoot').addEventListener('click', function (e) {
    if (e.target === $('modalRoot')) $('modalCancel').click()
  })

  api('/api/stats').then(function () { showApp() }).catch(function () { showLogin() })
})()
