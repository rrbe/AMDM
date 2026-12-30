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
  // Keep interaction checks outside the timed samples.
  const bar = $('.view-switch')
  const indicator = bar.querySelector('.selection-indicator')
  const tree = bar.querySelector('[aria-label="Tree"]')
  tree.click()
  await until(() => tree.classList.contains('is-selected'))
  await frame()
  await until(() => !bar.getAnimations({ subtree: true }).length)
  const motion = getComputedStyle(indicator)
  const label = getComputedStyle(tree)
  const easing = document.createElement('span').style
  easing.transitionTimingFunction = motion.getPropertyValue('--ease-standard')
  check(
    motion.transitionProperty === 'transform' &&
      motion.transitionTimingFunction === easing.transitionTimingFunction &&
      label.transitionTimingFunction.includes(motion.transitionTimingFunction) &&
      (matchMedia('(prefers-reduced-motion: reduce)').matches
        ? parseFloat(motion.transitionDuration) < 0.001 &&
          parseFloat(label.transitionDuration) < 0.001
        : motion.transitionDuration === '0.18s' &&
          label.transitionDuration.split(',').every((duration) => duration.trim() === '0.12s')),
    'Expected the original 180 ms indicator and 120 ms label transitions'
  )
  const fill = indicator.getBoundingClientRect()
  const target = tree.getBoundingClientRect()
  check(
    Math.abs(fill.left - target.left + 1) < 0.5 && Math.abs(fill.right - target.right - 1) < 0.5,
    'Selection fill does not cover the selected button and its dividers'
  )
  if (navigator.platform.includes('Mac')) {
    // The native command delivers a paste event. Exercise CodeMirror without
    // reading or modifying the system clipboard.
    const text = 'value-50-0'
    editor.focus()
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    editor.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    )
    await until(() => editor.textContent.includes(text))
    check(editor.textContent.split(text).length === 2, 'Duplicate query paste')
  }
  report.editor = samples
  return report
}
