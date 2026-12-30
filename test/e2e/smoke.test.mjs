import assert from 'node:assert/strict'
import test from 'node:test'
import { clickElement, waitForExpression } from '../helpers/browser.mjs'
import { runShellScenario } from '../helpers/shellUi.mjs'

test(
  'core UI connects, executes queries by button and shortcut, and renders JSON and Table',
  { timeout: 60_000 },
  () =>
    runShellScenario('smoke-shell', async ({ renderer, report, enterQuery, key, modifier }) => {
      await enterQuery('db.items.find({n:{$lt:2}}).sort({n:1})')
      await clickElement(
        renderer,
        '[...document.querySelectorAll(".work-actions button")].find(button => button.innerText.trim() === "Run")'
      )
      await waitForExpression(
        renderer,
        'document.querySelector(".result-total")?.textContent.includes("Total results: 2")'
      )
      await clickElement(renderer, 'document.querySelector(".result-bar button[aria-label=JSON]")')
      await waitForExpression(
        renderer,
        'document.querySelector(".json-view-wrap")?.textContent.includes("e2e-visible-1")'
      )
      const jsonText = await renderer.evaluate(
        'document.querySelector(".json-view-wrap").textContent'
      )
      assert.match(jsonText, /e2e-visible-0/)
      assert.doesNotMatch(jsonText, /e2e-visible-2/)
      await clickElement(renderer, 'document.querySelector(".result-bar button[aria-label=Table]")')
      await waitForExpression(
        renderer,
        `(() => {
        const rows = document.querySelectorAll('.table-scroller .tbl-row');
        return rows.length === 2 && rows[0].textContent.includes('e2e-visible-0') && rows[1].textContent.includes('e2e-visible-1');
      })()`
      )
      const { nodes } = await renderer.call('Accessibility.getFullAXTree', {})
      const cell = nodes.find(
        (node) => node.role.value === 'cell' && node.name?.value === 'e2e-visible-0'
      )
      assert.ok(cell, 'The document field must be exposed as a table cell')
      const row = nodes.find((node) => node.nodeId === cell.parentId)
      assert.equal(row.role.value, 'row')
      assert.equal(nodes.find((node) => node.nodeId === row.parentId).role.value, 'table')
      const point = await renderer.evaluate(`(() => {
        const cell = [...document.querySelectorAll('.tbl-row .tbl-td')].find(el => el.textContent === 'e2e-visible-0')
        const rect = cell.getBoundingClientRect()
        return { x: rect.left + 8, y: rect.top + 8 }
      })()`)
      await renderer.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
      await waitForExpression(
        renderer,
        "document.querySelector('.app-tooltip')?.textContent === 'e2e-visible-0'"
      )
      await renderer.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 })
      await waitForExpression(renderer, "!document.querySelector('.app-tooltip')")
      report.steps.push('Run button produced two documents; JSON and Table views rendered')

      await enterQuery('db.items.find({n:2})')
      await key('Enter', 'Enter', 13, modifier)
      await waitForExpression(
        renderer,
        'document.querySelector(".result-total")?.textContent.includes("Total results: 1")'
      )
      await waitForExpression(
        renderer,
        'document.querySelector(".result-body")?.textContent.includes("e2e-visible-2")'
      )
      report.steps.push('editor keyboard shortcut produced the third document')
    })
)

test('Table copies a partial row selection in display order', { timeout: 60_000 }, () =>
  runShellScenario('table-copy', async ({ renderer, enterQuery, key, modifier }) => {
    await renderer.call('Browser.grantPermissions', {
      origin: await renderer.evaluate('location.origin'),
      permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']
    })
    await enterQuery('db.items.find({n:{$lt:3}}).sort({n:-1})')
    await key('Enter', 'Enter', 13, modifier)
    await waitForExpression(
      renderer,
      'document.querySelector(".result-total")?.textContent.includes("Total results: 3")'
    )
    await clickElement(renderer, 'document.querySelector(".result-bar button[aria-label=Table]")')
    const handles = 'document.querySelectorAll(".tbl-row .idx-select")'
    await waitForExpression(renderer, handles + '.length === 3')
    await clickElement(renderer, handles + '[1]')
    await renderer.evaluate(
      handles + '[0].dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }))'
    )
    await waitForExpression(renderer, 'document.querySelectorAll(".tbl-row.selected").length === 2')
    await key('c', 'KeyC', 67, modifier)
    await waitForExpression(
      renderer,
      'navigator.clipboard.readText().then(text => text.includes("e2e-visible-2"))'
    )
    const rows = JSON.parse(await renderer.evaluate('navigator.clipboard.readText()'))
    assert.deepEqual(
      rows.map((row) => row.n),
      [2, 1]
    )
  })
)
