import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createPublicKey, verify } from 'node:crypto'
import { readFileSync, statSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import pkg from '../../package.json' with { type: 'json' }

const { version } = pkg
const arch = process.arch
const dir = 'dist/release'
const zip = 'AMDM-' + version + '-' + arch + '-mac.zip'
const base = 'https://github.com/rrbe/AMDM/releases/download/v' + version + '/'
const plist = 'dist/nsh/AMDM.app/Contents/Info.plist'
const field = (key) =>
  execFileSync('plutil', ['-extract', key, 'raw', plist], { encoding: 'utf8' }).trim()
const publicKey = createPublicKey({
  format: 'jwk',
  key: {
    kty: 'OKP',
    crv: 'Ed25519',
    x: Buffer.from(field('SUPublicEDKey'), 'base64').toString('base64url')
  }
})
const { SPARKLE_ED_PRIVATE_KEY, ...env } = process.env
assert.ok(SPARKLE_ED_PRIVATE_KEY)
function enclosure(name, from) {
  const path = join(dir, name)
  const signature = execFileSync(
    'build/sparkle/bin/sign_update',
    ['--ed-key-file', '-', '-p', path],
    { env, encoding: 'utf8', input: SPARKLE_ED_PRIVATE_KEY.trim() + '\n' }
  ).trim()
  assert.ok(
    verify(null, readFileSync(path), publicKey, Buffer.from(signature, 'base64')),
    'Invalid Sparkle signature for ' + name
  )
  return `<enclosure url="${base}${name}" length="${statSync(path).size}" type="application/octet-stream" sparkle:edSignature="${signature}"${from ? ' sparkle:deltaFrom="' + from + '"' : ''}/>`
}
const full = enclosure(zip)
const deltas = readdirSync(dir)
  .filter((name) => name.endsWith('-' + arch + '.delta'))
  .map((name) => enclosure(name, name.split('-')[1]))
for (const language of ['zh', 'en']) {
  const notes = readFileSync('release-notes/' + language + '.md', 'utf8')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\n', '<br/>')
  const xml = `<?xml version="1.0" encoding="utf-8"?>
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" version="2.0">
<channel><title>AMDM</title><item>
<title>${version}</title>
<pubDate>${new Date().toUTCString()}</pubDate>
<sparkle:version>${version}</sparkle:version>
<sparkle:shortVersionString>${version}</sparkle:shortVersionString>
<sparkle:minimumSystemVersion>${field('LSMinimumSystemVersion')}</sparkle:minimumSystemVersion>
${arch === 'arm64' ? '<sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>' : ''}
<description><![CDATA[${notes}]]></description>
${full}
${deltas.length ? '<sparkle:deltas>' + deltas.join('\n') + '</sparkle:deltas>' : ''}
</item></channel></rss>
`
  writeFileSync(join(dir, 'appcast-' + arch + (language === 'zh' ? '-cn' : '') + '.xml'), xml)
}
