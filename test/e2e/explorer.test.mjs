import { createProfile, launchDesktop } from '../helpers/desktop.mjs'
import assert from 'node:assert/strict'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { assertRuntimeHealthy, clickElement, waitForExpression } from '../helpers/browser.mjs'

test(
  'Explorer keeps its content visible on first opening Saved and History',
  { timeout: 60_000 },
  async () => {
    const { home, profile } = await createProfile()
    let application, renderer
    try {
      await writeFile(
        join(profile, 'settings.json'),
        JSON.stringify({ version: 1, settings: { language: 'en', automaticUpdateChecks: false } })
      )
      application = await launchDesktop(home)
      renderer = application.renderer
      await waitForExpression(
        renderer,
        `!!document.querySelector('.explorer-nav [aria-label="Data"][aria-current]')`
      )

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
      assertRuntimeHealthy([renderer])
    } finally {
      renderer?.close()
      await application?.stop()
      await rm(home, { recursive: true, force: true })
    }
  }
)
