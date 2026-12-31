(function () {
  'use strict'

  var $ = function (id) { return document.getElementById(id) }

  // 每次刷新随机切换背景 A/B
  var pick = Math.random() < 0.5 ? 0 : 1
  var bgEl = document.querySelector('.bg-image')
  if (bgEl) {
    bgEl.style.backgroundImage =
      "linear-gradient(160deg, rgba(20, 10, 40, 0.18), rgba(20, 10, 40, 0.42)), url('/bg-" +
      (pick === 1 ? 'b' : 'a') + ".jpg')"
  }

  function onlyDigits(s) {
    return String(s || '').replace(/\D/g, '')
  }
  function formatGroups(digits, groups) {
    var out = [], p = 0
    for (var i = 0; i < groups.length; i++) {
      if (p >= digits.length) break
      out.push(digits.substring(p, p + groups[i]))
      p += groups[i]
    }
    return out.join(' ')
  }
  function formatToken(digits) { return formatGroups(digits, [4, 4, 4, 2]) }
  function formatDevice(digits) { return formatGroups(digits, [5, 5]) }
  function formatActivation(digits) { return formatGroups(digits, [4, 4, 4]) }

  function setStatus(text, cls) {
    var el = $('status')
    el.className = 'status' + (cls ? ' ' + cls : '')
    el.replaceChildren()
    if (text) el.appendChild(document.createTextNode(text))
  }

  function showSpinner() {
    setStatus('验证中…', '')
    var spinner = document.createElement('span')
    spinner.className = 'spinner'
    $('status').insertBefore(spinner, $('status').firstChild)
    $('redeemBtn').disabled = true
    $('activationBox').classList.remove('show')
  }

  function hideSpinner() {
    $('redeemBtn').disabled = false
  }

  function showError(text) {
    setStatus('❌ ' + text, 'error')
    hideSpinner()
  }

  function showSuccess(text) {
    setStatus('✅ ' + text, 'success')
    hideSpinner()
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

  function closePickers() {
    document.querySelectorAll('.picker-panel').forEach(function (panel) {
      panel.hidden = true
    })
    document.querySelectorAll('.picker').forEach(function (box) {
      box.classList.remove('open')
    })
    document.querySelectorAll('.picker-trigger').forEach(function (btn) {
      btn.setAttribute('aria-expanded', 'false')
    })
  }

  function setPickerText(id, label, empty) {
    var el = $(id)
    el.textContent = label
    el.classList.toggle('is-placeholder', !!empty)
  }

  function fillSelect(sel, items, keep, placeholder) {
    sel.replaceChildren()
    if (placeholder) {
      var blank = document.createElement('option')
      blank.value = ''
      blank.textContent = placeholder
      sel.appendChild(blank)
    }
    items.forEach(function (item) {
      var o = document.createElement('option')
      o.value = item.id || item.code
      o.textContent = item.name
      sel.appendChild(o)
    })
    if (keep) sel.value = keep
  }

  function renderPicker(select, panel, textId, placeholder, asTiles) {
    panel.replaceChildren()
    if (!asTiles) {
      var search = document.createElement('input')
      search.type = 'search'
      search.className = 'picker-search'
      search.placeholder = '搜索型号，如 GTR 4'
      search.addEventListener('input', function () {
        var q = this.value.trim().toLowerCase()
        panel.querySelectorAll('.picker-option').forEach(function (btn) {
          btn.hidden = !!(q && btn.textContent.toLowerCase().indexOf(q) < 0)
        })
      })
      search.addEventListener('click', function (e) { e.stopPropagation() })
      panel.appendChild(search)
    }
    Array.prototype.forEach.call(select.options, function (opt) {
      if (!opt.value) return
      var btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'picker-option' + (asTiles ? ' tile' : '')
      btn.setAttribute('role', 'option')
      btn.dataset.value = opt.value
      btn.textContent = opt.textContent
      if (select.value === opt.value) btn.classList.add('is-on')
      btn.addEventListener('click', function (e) {
        e.stopPropagation()
        select.value = opt.value
        setPickerText(textId, opt.textContent, false)
        panel.querySelectorAll('.picker-option').forEach(function (el) {
          el.classList.toggle('is-on', el === btn)
        })
        select.dispatchEvent(new Event('change'))
        closePickers()
      })
      panel.appendChild(btn)
    })
    var current = select.options[select.selectedIndex]
    if (current && current.value) setPickerText(textId, current.textContent, false)
    else setPickerText(textId, placeholder, true)
  }

  function bindPicker(triggerId, panelId) {
    $(triggerId).addEventListener('click', function (e) {
      e.stopPropagation()
      var panel = $(panelId)
      var willOpen = panel.hidden
      closePickers()
      if (!willOpen) return
      panel.hidden = false
      this.setAttribute('aria-expanded', 'true')
      this.parentElement.classList.add('open')
      var search = panel.querySelector('.picker-search')
      if (search) search.focus()
    })
  }

  async function loadProducts() {
    try {
      var res = await fetch('/api/products')
      var data = await res.json()
      var productKeep = $('product').value
      var modelKeep = $('model').value
      fillSelect($('product'), data.products || [], productKeep, '')
      fillSelect($('model'), data.models || [], modelKeep, '请选择型号')
      renderPicker($('product'), $('productPanel'), 'productText', '选择要激活的应用', true)
      renderPicker($('model'), $('modelPanel'), 'modelText', '选择你的手表型号', false)
      updateSteps()
    } catch (e) {
      showError('产品列表加载失败，请刷新重试')
    }
  }

  function updateSteps() {
    var tokenOk = onlyDigits($('token').value).length === 14
    var deviceOk = onlyDigits($('device').value).length === 10
    var productOk = !!$('product').value
    var modelOk = !!$('model').value
    var steps = document.querySelectorAll('.step')
    if (steps[0]) steps[0].classList.toggle('done', productOk && modelOk)
    if (steps[1]) steps[1].classList.toggle('done', tokenOk)
    if (steps[2]) steps[2].classList.toggle('done', deviceOk)
    if (steps[3]) steps[3].classList.toggle('active', productOk && modelOk && tokenOk && deviceOk)
  }

  var pendingBind = null

  function bindSig(product, model, token, deviceCode, migrate) {
    return [product, model, token, deviceCode, migrate ? '1' : '0'].join('|')
  }

  function disarmBind() {
    pendingBind = null
    $('confirmBox').classList.remove('show')
    $('redeemBtn').textContent = '立即激活'
  }

  function armBind(product, model, token, deviceCode, migrate) {
    pendingBind = bindSig(product, model, token, deviceCode, migrate)
    $('activationBox').classList.remove('show')
    $('confirmDevice').textContent = formatDevice(deviceCode)
    var productName = $('productText').textContent
    var modelName = $('modelText').textContent
    $('confirmMeta').textContent = productName + ' · ' + modelName + (migrate ? ' · 同型号补激活' : '')
    $('confirmBox').classList.add('show')
    $('redeemBtn').textContent = '确认无误，激活'
    setStatus('请核对设备码，确认后再点一次激活', '')
  }

  async function doRedeem(migrate) {
    var product = $('product').value
    var model = $('model').value
    var token = onlyDigits($('token').value)
    var deviceCode = onlyDigits($('device').value)

    if (!product) return showError('请选择应用')
    if (!model) return showError('请选择手表型号')
    if (token.length !== 14) return showError('请输入完整 14 位兑换码')
    if (deviceCode.length !== 10) return showError('请输入 10 位设备码')

    var sig = bindSig(product, model, token, deviceCode, migrate)
    if (pendingBind !== sig) {
      armBind(product, model, token, deviceCode, migrate)
      return
    }

    showSpinner()
    $('migrateBtn').classList.remove('show')
    try {
      var res = await fetch('/api/bind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ product: product, token: token, deviceCode: deviceCode, model: model, migrate: !!migrate })
      })
      var data = {}
      try { data = await res.json() } catch (e) {}

      if (res.ok && data.ok && data.activationCode) {
        var code = onlyDigits(data.activationCode)
        $('activationCode').textContent = formatActivation(code)
        $('activationCode').dataset.raw = code
        $('activationBox').classList.add('show')
        disarmBind()
        showSuccess(migrate ? '已按同型号补激活到当前设备码' : '激活成功，设备已绑定')
        if (document.querySelectorAll('.step')[3]) {
          document.querySelectorAll('.step')[3].classList.add('done')
        }
      } else if (res.status === 429) {
        disarmBind()
        showError(data.error === 'Rebind already used'
          ? '该兑换码的同型号补激活已用完'
          : '请求过于频繁，请稍后再试')
      } else if (res.status === 409) {
        disarmBind()
        if (data.canMigrate) {
          showError('该兑换码已绑定同型号的旧设备码。更新后可点下方补激活一次')
          $('migrateBtn').classList.add('show')
        } else if (data.boundModelName) {
          showError('该兑换码已绑定 ' + data.boundModelName + '，不能补激活到其他型号')
        } else {
          showError('该兑换码已绑定其他设备')
        }
      } else if (data.error === 'Watch model required') {
        disarmBind()
        showError('请选择手表型号')
      } else {
        disarmBind()
        showError(data.error || '激活码无效，请重新输入')
      }
    } catch (e) {
      disarmBind()
      showError('网络错误，请稍后重试')
    }
  }

  $('token').addEventListener('input', function () {
    var digits = onlyDigits(this.value).substring(0, 14)
    this.value = formatToken(digits)
    disarmBind()
    updateSteps()
  })

  $('device').addEventListener('input', function () {
    var digits = onlyDigits(this.value).substring(0, 10)
    this.value = formatDevice(digits)
    disarmBind()
    updateSteps()
  })

  $('product').addEventListener('change', function () { disarmBind(); updateSteps() })
  $('model').addEventListener('change', function () { disarmBind(); updateSteps() })
  bindPicker('productTrigger', 'productPanel')
  bindPicker('modelTrigger', 'modelPanel')
  document.addEventListener('click', closePickers)
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closePickers()
  })

  $('redeemBtn').addEventListener('click', function () { doRedeem(false) })
  $('migrateBtn').addEventListener('click', function () { doRedeem(true) })

  ;['token', 'device'].forEach(function (id) {
    $(id).addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault()
        doRedeem()
      }
    })
  })

  $('copyCodeBtn').addEventListener('click', async function () {
    var raw = $('activationCode').dataset.raw || onlyDigits($('activationCode').textContent)
    if (!raw) return
    var ok = await copyText(raw)
    var btn = $('copyCodeBtn')
    var prev = btn.textContent
    btn.textContent = ok ? '已复制' : '复制失败'
    setTimeout(function () { btn.textContent = prev }, 1600)
  })

  // ── 漂浮粒子（尊重减少动态偏好）──
  ;(function initParticles() {
    var canvas = $('particles')
    if (!canvas) return
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduce) {
      canvas.style.display = 'none'
      return
    }
    var ctx = canvas.getContext('2d')
    var parts = []
    var COUNT = 22
    var dpr = Math.min(window.devicePixelRatio || 1, 2)

    function resize() {
      canvas.width = window.innerWidth * dpr
      canvas.height = window.innerHeight * dpr
      canvas.style.width = window.innerWidth + 'px'
      canvas.style.height = window.innerHeight + 'px'
    }

    function seed() {
      parts = []
      for (var i = 0; i < COUNT; i++) {
        parts.push({
          x: Math.random() * canvas.width,
          y: Math.random() * canvas.height,
          r: (Math.random() * 1.6 + 0.5) * dpr,
          vx: (Math.random() - 0.5) * 0.12 * dpr,
          vy: (Math.random() - 0.5) * 0.1 * dpr,
          a: Math.random() * 0.35 + 0.08
        })
      }
    }

    function tick() {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      for (var j = 0; j < parts.length; j++) {
        var p = parts[j]
        p.x += p.vx
        p.y += p.vy
        if (p.x < 0 || p.x > canvas.width) p.vx *= -1
        if (p.y < 0 || p.y > canvas.height) p.vy *= -1
        ctx.beginPath()
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
        ctx.fillStyle = 'rgba(255, 225, 160, ' + p.a + ')'
        ctx.fill()
      }
      window.requestAnimationFrame(tick)
    }

    resize()
    seed()
    window.addEventListener('resize', function () { resize(); seed() })
    tick()
  })()

  loadProducts()
})()
