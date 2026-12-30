import { pressKey } from '../helpers/quickSearch.mjs'
import assert from 'node:assert/strict'
import { cp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { packagedRuntime } from '../../prototypes/nsh-webview/host.mjs'
import { assertRuntimeHealthy, clickElement, waitForExpression } from '../helpers/browser.mjs'
import { createProfile, launchRuntime } from '../helpers/desktop.mjs'

test('macOS menu closes tabs before requesting native shutdown and speaks only selected text', async () => {
  const { home } = await createProfile()
  let app
  try {
    const runtime = join(home, 'runtime')
    await cp(packagedRuntime, runtime, { recursive: true })
    const preload = join(runtime, 'web/preload.js')
    // Supply just the WebView host boundary in this isolated Chrome profile.
    await writeFile(
      preload,
      `
      Object.defineProperty(navigator, 'platform', {value:'MacIntel'})
      window.hostMessages = []
      window.nsh = {postMessage: (value) => hostMessages.push(value)}
      window.menu = data => window.dispatchEvent(new MessageEvent('message', {data}))
    ;` + (await readFile(preload, 'utf8'))
    )
    app = await launchRuntime(home, runtime, {})
    const { renderer } = app
    await waitForExpression(renderer, '!!document.querySelector(".qtab-new")')
    await clickElement(renderer, 'document.querySelector(".qtab-new")')
    await waitForExpression(renderer, 'document.querySelectorAll(".qtab").length === 2')
    await renderer.evaluate('menu("close:tab")')
    await waitForExpression(renderer, 'document.querySelectorAll(".qtab").length === 1')
    assert.deepEqual(await renderer.evaluate('hostMessages'), [])
    await renderer.evaluate('menu("close:tab")')
    assert.deepEqual(await renderer.evaluate('hostMessages'), ['close:window'])

    await clickElement(renderer, 'document.querySelector(".cm-content")')
    await pressKey(renderer, 'v', 'KeyV', 86, 4)
    assert.deepEqual(await renderer.evaluate('hostMessages'), ['close:window', 'edit paste'])

    const spoken = await renderer.evaluate(`(() => {
      const result = []
      const input = document.body.appendChild(document.createElement('input'))
      input.value = 'only selected words'
      input.focus()
      input.setSelectionRange(5,13)
      const voices = [{default:true,localService:false},{localService:true}]
      const synth = new EventTarget()
      synth.getVoices = () => []
      synth.speak = u => result.push([u.text,u.voice.localService])
      synth.cancel = () => {}
      Object.defineProperty(window, 'speechSynthesis', {value:synth})
      window.SpeechSynthesisUtterance = class { constructor(text){this.text=text} }
      menu('speech:start')
      menu('speech:stop')
      synth.getVoices = () => voices
      synth.dispatchEvent(new Event('voiceschanged'))
      menu('speech:start')
      input.type = 'password'
      input.select()
      menu('speech:start')
      return result
    })()`)
    assert.deepEqual(spoken, [['selected', true]])
    assertRuntimeHealthy([renderer])
  } finally {
    app?.renderer.close()
    await app?.stop()
    await rm(home, { recursive: true, force: true })
  }
})
