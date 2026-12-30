import assert from 'node:assert/strict'
import test from 'node:test'
import { clickElement, waitForExpression } from '../helpers/browser.mjs'
import { runShellScenario } from '../helpers/shellUi.mjs'

test(
  'Table keeps the draft while scrolling and leaves IME confirmation to the input method',
  { timeout: 60000 },
  () =>
    runShellScenario('table-edit', async ({ renderer, runQuery, mongo, key }) => {
      const collection = mongo.db('amdm_e2e').collection('wide')
      await collection.insertMany(
        Array.from({ length: 50 }, (_, n) => ({
          n,
          ...Object.fromEntries(
            Array.from({ length: 40 }, (_, i) => ['field' + i, 'value-' + n + '-' + i])
          )
        }))
      )
      await runQuery('db.wide.find().sort({n:1})')
      await clickElement(renderer, 'document.querySelector(".view-switch [aria-label=Table]")')
      await waitForExpression(
        renderer,
        `document.querySelector('.tbl-row')?.textContent.includes('value-0-0')`
      )
      await renderer.evaluate(`[...document.querySelectorAll('.tbl-td')].find(e=>e.textContent==='value-0-0')
      .dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:500,clientY:300}))`)
      const item = (label) =>
        `[...document.querySelectorAll('[role=menuitem]')].find(e=>e.querySelector('.ctx-label')?.textContent===${JSON.stringify(label)})`
      await clickElement(renderer, item('Edit'))
      await clickElement(renderer, item('Edit cell'))
      await waitForExpression(renderer, 'document.activeElement.matches(".cell-edit-input")')
      await renderer.call('Input.insertText', { text: 'draft' })
      for (const [position, row] of [
        [100000, 51],
        [0, 2]
      ]) {
        await renderer.evaluate(
          `document.querySelector('.table-scroller').scrollTo(${position},${position})`
        )
        await waitForExpression(
          renderer,
          `(() => {
            const bounds = document.querySelector('.table-scroller').getBoundingClientRect()
            const top = document.querySelector('.tbl-row[aria-rowindex="${row}"]')?.getBoundingClientRect().top
            return top >= bounds.top && top < bounds.bottom
          })()`
        )
        assert.equal(await renderer.evaluate('document.activeElement.value'), 'draft')
      }
      await renderer.call('Input.imeSetComposition', {
        text: '中文',
        selectionStart: 2,
        selectionEnd: 2
      })
      for (const name of ['Enter', 'Escape']) {
        assert.equal(
          await renderer.evaluate(
            `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'${name}',isComposing:true,bubbles:true,cancelable:true}))`
          ),
          true
        )
      }
      await renderer.call('Input.insertText', { text: '中文' })
      assert.equal(await renderer.evaluate('document.activeElement.value'), 'draft中文')
      await key('Escape', 'Escape', 27)
      await waitForExpression(renderer, '!document.querySelector(".cell-edit-input")')
      assert.equal((await collection.findOne({ n: 0 })).field0, 'value-0-0')
    })
)
