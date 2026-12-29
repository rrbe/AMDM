import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  assertRuntimeHealthy,
  clickElement,
  DebuggerClient,
  focusWorkspace,
  launchPackaged,
  quitPackaged,
  waitForExpression,
  waitForTarget
} from '../helpers/packagedElectron.mjs'

test(
  'Explorer keeps its content visible on first opening Saved and History',
  { timeout: 60_000 },
  async () => {
    const profile = await mkdtemp(join(tmpdir(), 'amdm-explorer-'))
    let application, renderer, main
    try {
      await writeFile(
        join(profile, 'settings.json'),
        JSON.stringify({ version: 1, settings: { language: 'en', automaticUpdateChecks: false } })
      )
      application = await launchPackaged(resolve(import.meta.dirname, '../..'), profile)
      const page = await waitForTarget(application.rendererPort, (target) => target.type === 'page')
      renderer = await DebuggerClient.connect(page.webSocketDebuggerUrl)
      main = await DebuggerClient.connect(
        (await waitForTarget(application.mainPort, () => true)).webSocketDebuggerUrl
      )
      await waitForExpression(
        renderer,
        `!!document.querySelector('.explorer-nav [aria-label="Data"][aria-current]')`
      )
      await focusWorkspace(main, renderer)

      for (const view of ['Saved', 'Data', 'History']) {
        // Expanding the active label moves the other navigation buttons.
        await waitForExpression(
          renderer,
          `document.querySelector('.explorer-nav').getAnimations({ subtree: true }).length === 0`
        )
        const button = `document.querySelector('.explorer-nav [aria-label="${view}"]')`
        const [visible] = await Promise.all([
          renderer.evaluate(`new Promise(resolve => {
          function checkFrame() {
            const title = document.querySelector('.explorer .side-section-title')
            if (!title?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return resolve(false)
            if (${button}.hasAttribute('aria-current')) return resolve(true)
            requestAnimationFrame(checkFrame)
          }
          requestAnimationFrame(checkFrame)
        })`),
          clickElement(renderer, button)
        ])
        assert.ok(visible, `Explorer was blank while switching to ${view}`)
      }
      assertRuntimeHealthy([renderer, main], application)
      await quitPackaged(application, main, [renderer, main])
    } finally {
      main?.close()
      renderer?.close()
      await application?.stop()
      await rm(profile, { recursive: true, force: true })
    }
  }
)
