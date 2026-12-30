// Executed inside either renderer. All input is synthetic DOM input, so a
// sample measures renderer work and frame opportunities, not device latency.
export async function desktopScenario(iterations) {
  const $ = (selector) => document.querySelector(selector)
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  const check = (condition, message) => {
    if (!condition) throw new Error(message)
  }
  async function until(predicate) {
    const deadline = performance.now() + 10000
    while (!predicate()) {
      check(performance.now() < deadline, 'Timed out waiting for ' + predicate)
      await frame()
    }
    return predicate()
  }
  const doubleClick = (element) =>
    element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  const treeNode = (text) =>
    [...document.querySelectorAll('.tree-label')]
      .find((label) => label.textContent === text)
      ?.closest('.tree-node')
  await until(() => $('.conn-item') && $('.cm-content'))
  check(
    document.documentElement.getAttribute('spellcheck') === 'false',
    'Document spellcheck enabled'
  )
  for (const selector of ['.explorer-search input', '.cm-content']) {
    const field = $(selector)
    check(field?.spellcheck === false, 'Spellcheck enabled on ' + selector)
    check(field.getAttribute('autocorrect') === 'off', 'Autocorrect enabled on ' + selector)
  }
  await document.fonts.ready
  const report = {
    viewport: [innerWidth, innerHeight, devicePixelRatio],
    userAgent: navigator.userAgent,
    queries: [],
    views: [],
    scroll: []
  }
  check(
    typeof window.require === 'undefined' && typeof window.process === 'undefined',
    'Node exposed to UI'
  )
  function editorSample() {
    // A transparent CodeMirror layer shows its parent. Check the surface
    // behind the text, including the gutter, from the first visible frame.
    const editor = $('.editor-wrap .cm-editor')
    const layers = []
    for (let node = editor; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      layers.push({ element: node.className, background: style.backgroundColor })
      if (style.backgroundColor !== 'rgba(0, 0, 0, 0)') break
    }
    return {
      theme: document.documentElement.dataset.theme,
      palette: getComputedStyle(editor).getPropertyValue('--editor-background').trim(),
      gutter: getComputedStyle(editor.querySelector('.cm-gutters')).backgroundColor,
      layers,
      forcedColors: matchMedia('(forced-colors: active)').matches
    }
  }
  const samples = [editorSample()]
  await frame()
  samples.push(editorSample())
  for (const view of ['Saved', 'History', 'Data']) {
    const button = $('.explorer-nav [aria-label="' + view + '"]')
    button.click()
    await until(() => button.hasAttribute('aria-current'))
    await until(() => !$('.explorer-nav').getAnimations({ subtree: true }).length)
    check($('.side-section-title')?.getBoundingClientRect().height > 0, 'Blank Explorer in ' + view)
  }
  doubleClick(await until(() => $('.conn-item')))
  await until(() => $('.conn-status[aria-label=Connected]'))
  const database = await until(() => treeNode('amdm_benchmark'))
  if (!treeNode('items')) database.click()
  const items = await until(() => treeNode('items'))
  // Run before browsing the collection, so the lazy Mongosh load is in sample 0.
  for (let i = 0; i <= iterations; ++i) {
    const started = performance.now()
    const result = await window.api.shell.execute({
      connectionId: 'benchmark',
      database: 'amdm_benchmark',
      code: 'db.items.find().sort({n:1})',
      pageSize: 50,
      execId: crypto.randomUUID()
    })
    report.queries.push(performance.now() - started)
    check(
      result.kind === 'documents' &&
        result.count === 50 &&
        result.truncated &&
        result.data[0].n.$numberInt === '0' &&
        result.data[49].n.$numberInt === '49',
      'Unexpected BSON page'
    )
    await window.api.shell.release(result.resultId)
  }
  doubleClick(items)
  await until(
    () =>
      $('.database-title')?.textContent === 'amdm_benchmark' &&
      $('.result-range')?.textContent.includes('50')
  )
  const editor = $('.cm-content')
  editor.focus()
  const selection = window.getSelection()
  selection.selectAllChildren(editor)
  const code = 'db.items.find().sort({n:1})'
  check(document.execCommand('insertText', false, code), 'Editor input failed')
  await until(() => $('.cm-content')?.textContent === code)
  const oldResult = $('.rtab.active').dataset.tabId
  const run = [...document.querySelectorAll('.work-actions button')].find(
    (b) => b.innerText.trim() === 'Run'
  )
  run.click()
  await until(
    () =>
      $('.rtab.active') &&
      $('.rtab.active').dataset.tabId !== oldResult &&
      $('.result-range')?.textContent.includes('50')
  )
  for (let i = 0; i <= iterations; ++i) {
    for (const [name, selector] of [
      ['Tree', '.kv-row'],
      ['JSON', '.json-line'],
      ['Table', '.tbl-row']
    ]) {
      const button = $('.view-switch [aria-label="' + name + '"]')
      await frame()
      const started = performance.now()
      button.click()
      await until(() => $(selector))
      await frame()
      const ms = performance.now() - started
      check($('.result-body')?.textContent.includes('value-0-0'), 'Missing first field in ' + name)
      if (i) report.views.push({ name, ms })
    }
    const table = $('.table-scroller')
    const maxX = table.scrollWidth - table.clientWidth
    const maxY = table.scrollHeight - table.clientHeight
    check(maxX > 0 && maxY > 0, 'Expected an overflowing table')
    for (const end of [true, false]) {
      await frame()
      const started = performance.now()
      table.scrollTo(end ? maxX : 0, end ? maxY : 0)
      const value = end ? 'value-49-39' : 'value-0-0'
      await until(() => table.textContent.includes(value))
      await frame()
      const ms = performance.now() - started
      const cells = table.querySelectorAll('.tbl-row .tbl-td').length
      check(cells > 0 && cells < 50 * 40, 'Table cell budget exceeded')
      if (i) report.scroll.push({ end, ms, cells })
    }
  }
  $('button[aria-label="Next page"]').click()
  await until(
    () =>
      $('.result-range')?.textContent.endsWith('100') &&
      $('.tbl-row')?.textContent.includes('value-50-0')
  )
  samples.push(editorSample())
  const expected = 'rgb(27, 27, 30)'
  check(
    samples.every(
      (s) =>
        s.theme === 'dark' &&
        s.layers.at(-1).background === expected &&
        [expected, 'rgba(0, 0, 0, 0)'].includes(s.gutter)
    ),
    'Expected Pine dark editor and gutter, got ' + JSON.stringify(samples)
  )
  // Round trips exercise remounting and retained page/view state separately.
  const tabs = [...document.querySelectorAll('.rtab')]
  check(tabs.length === 2, 'Expected the collection and query results')
  report.returnToTable = []
  for (let i = 0; i <= iterations; i++) {
    tabs[0].click()
    await until(() => tabs[0].classList.contains('active') && $('.kv-row'))
    await frame()
    const start = performance.now()
    tabs[1].click()
    await until(() => tabs[1].classList.contains('active') && $('.tbl-row'))
    await frame()
    if (i) report.returnToTable.push(performance.now() - start)
    check(
      $('.result-range')?.textContent.endsWith('100') &&
        $('.tbl-row').textContent.includes('value-50-0'),
      'Returning to Table lost the second page'
    )
  }

  const mac = navigator.platform.includes('Mac')
  function shortcut(target, key) {
    target.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        code: 'Key' + key.toUpperCase(),
        metaKey: mac,
        ctrlKey: !mac,
        bubbles: true,
        cancelable: true
      })
    )
  }
  if (mac) {
    // Only the OS clipboard is substituted. Exercise the actual cell menu,
    // selection replacement, CodeMirror command and undo in the WebView.
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    let copied
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          copied = text
        },
        readText: async () => copied
      }
    })
    try {
      const cell = [...document.querySelectorAll('.tbl-row .tbl-td')].find(
        (el) => el.textContent === 'value-50-0'
      )
      check(cell, 'Missing cell to copy')
      cell.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
      )
      const menuItem = (label) =>
        until(() =>
          [...document.querySelectorAll('[role=menuitem]')].find(
            (el) => el.querySelector('.ctx-label')?.textContent === label
          )
        )
      const submenu = await menuItem('Copy')
      submenu.focus()
      submenu.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'ArrowRight',
          code: 'ArrowRight',
          bubbles: true,
          cancelable: true
        })
      )
      const copy = await menuItem('Copy Field Value')
      copy.click()
      await until(() => copied && !$('.ctx-menu'))
      check(copied === 'value-50-0', 'Unexpected field value copied')
      await frame()
      editor.focus()
      shortcut(editor, 'a')
      await until(() => selection.toString() === code)
      // NSH delivers the native paste command as a clipboard event.
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', copied)
      editor.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
      )
      await until(() => editor.textContent === copied)
      check(document.activeElement === editor, 'Paste lost Query focus')
      shortcut(editor, 'z')
      await until(() => editor.textContent === code)
    } finally {
      if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor)
      else delete navigator.clipboard
    }
  }

  const bar = $('.view-switch')
  const indicator = bar.querySelector('.selection-indicator')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const forced = matchMedia('(forced-colors: active)').matches
  await until(() => !bar.getAnimations({ subtree: true }).length)
  report.motion = []
  for (const view of ['Tree', 'JSON', 'Table']) {
    const button = bar.querySelector('[aria-label="' + view + '"]')
    const initial = indicator.getBoundingClientRect().left
    const inactiveColor = getComputedStyle(button).color
    const started = performance.now()
    button.click()
    await until(() => button.classList.contains('is-selected'))
    const frames = []
    do {
      await frame()
      frames.push({ ms: performance.now() - started, x: indicator.getBoundingClientRect().left })
    } while (bar.getAnimations({ subtree: true }).length && performance.now() - started < 1000)
    const fill = indicator.getBoundingClientRect()
    const target = button.getBoundingClientRect()
    const motion = getComputedStyle(indicator)
    const label = getComputedStyle(button)
    const easing = document.createElement('span').style
    easing.transitionTimingFunction = motion.getPropertyValue('--ease-standard')
    check(
      motion.transitionProperty === 'transform' &&
        motion.transitionTimingFunction === easing.transitionTimingFunction &&
        label.transitionTimingFunction.includes(motion.transitionTimingFunction) &&
        (reduced
          ? parseFloat(motion.transitionDuration) < 0.001 &&
            parseFloat(label.transitionDuration) < 0.001
          : motion.transitionDuration === '0.18s' &&
            label.transitionProperty.split(', ').includes('color') &&
            label.transitionDuration.split(',').every((duration) => duration.trim() === '0.12s')),
      'Unexpected indicator or label transition for ' + view
    )
    if (!forced)
      check(inactiveColor !== label.color, 'Selected label retained the inactive color in ' + view)
    check(
      Math.abs(fill.left - target.left + 1) < 0.5 && Math.abs(fill.right - target.right - 1) < 0.5,
      'Selection fill does not cover ' + view + ' and its dividers'
    )
    const intermediate = frames.filter(({ x }) => {
      const progress = (x - initial) / (fill.left - initial)
      return progress > 0.05 && progress < 0.95
    }).length
    report.motion.push({ view, reduced, initial, frames, intermediate })
  }

  // Exercise the catalog reveal path in the native WebView as well as Chrome.
  const tabCount = document.querySelectorAll('.qtab').length
  editor.focus()
  shortcut(editor, 'k')
  const input = await until(() => document.activeElement?.closest('[data-quick-search] input'))
  check(document.execCommand('insertText', false, 'items'), 'Quick Search input failed')
  await until(
    () =>
      input.value === 'items' &&
      $('[data-quick-search] [data-search-query="items"][aria-busy="false"]')
  )
  const hit = await until(() =>
    [...document.querySelectorAll('[data-search-id]')].find(
      (row) =>
        JSON.parse(row.dataset.searchId)[0] === 'connections' && row.textContent.includes('items')
    )
  )
  hit.click()
  // Dismissing the search dialog can restore focus before the virtualized
  // Explorer finishes scrolling to the requested row on the next two frames.
  await until(() => !$('[data-quick-search]'))
  const row = await until(() => {
    const item = treeNode('items')
    return item?.matches('.active[data-revealed]') && item === document.activeElement && item
  })
  await frame()
  check(document.querySelectorAll('.qtab').length === tabCount, 'Reveal opened another query')
  if (!forced) {
    await until(() => !row.getAnimations().some((a) => a.transitionProperty?.startsWith('outline')))
    const style = getComputedStyle(row)
    const { outlineColor, outlineWidth, outlineStyle } = style
    check(
      outlineColor === 'rgb(229, 151, 0)' && outlineWidth === '2px' && outlineStyle === 'solid',
      'Missing amber catalog focus outline ' +
        JSON.stringify({
          outlineColor,
          outlineWidth,
          outlineStyle,
          focused: document.hasFocus(),
          revealed: row.hasAttribute('data-revealed'),
          active: document.activeElement === row
        })
    )
  }
  // An inactive WebView can change activeElement without dispatching blur.
  // The Chrome test also checks a pointer-driven focus transfer on every OS.
  if (document.hasFocus()) {
    editor.focus()
    await until(() => document.activeElement === editor && !row.hasAttribute('data-revealed'))
  }
  report.editor = samples
  return report
}
