import assert from 'node:assert/strict'
import { createPublicKey, verify, hash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stageHost, nshEnv } from './host.mjs'
import { target } from './platform.mjs'

// CI signs one native archive with a disposable key. A release must include
// all desktop architectures in one manifest, signed on the publishing runner.
const test = process.argv.includes('--test')
const dir = test ? 'dist/nsh' : 'artifacts'
const stage = await mkdtemp(join(tmpdir(), 'amdm-update-'))
try {
  const config = await stageHost(stage)
  assert.ok(config.updater?.publicKey, 'Missing NSH_UPDATE_PUBLIC_KEY')
  const tag = 'v' + config.version
  const base = 'https://github.com/' + config.updater.github + '/releases/download/' + tag
  const platforms = test
    ? [target + '-' + (process.arch === 'arm64' ? 'aarch64' : 'x86_64')]
    : ['macos-aarch64', 'macos-x86_64', 'windows-x86_64', 'linux-x86_64']
  const previous = test ? [] : (await readdir('previous')).map((name) => join('previous', name))
  const files = await readdir(dir)
  const archives = platforms.map((platform) => {
    const ext = platform.startsWith('windows-') ? '.zip' : '.tar.gz'
    const matches = files.filter((name) =>
      name.endsWith('-' + config.version + '-' + platform + ext)
    )
    assert.equal(matches.length, 1, 'Expected one NSH archive for ' + platform)
    return join(dir, matches[0])
  })
  const key = test
    ? join(process.env.RUNNER_TEMP, 'test-update.secret')
    : join(stage, 'update.secret')
  if (!test) {
    assert.equal(process.env.RELEASE_TAG, tag)
    assert.ok(process.env.NSH_UPDATE_PRIVATE_KEY, 'Missing NSH_UPDATE_PRIVATE_KEY')
    await writeFile(key, process.env.NSH_UPDATE_PRIVATE_KEY.trim(), {
      mode: 0o600
    })
  }
  const { NSH_UPDATE_PRIVATE_KEY, ...env } = nshEnv
  execFileSync(
    'nsh',
    [
      'update-manifest',
      '--entry',
      stage,
      '--key',
      key,
      '--base-url',
      base,
      '--out',
      dir,
      ...(test ? [] : ['--notes', 'release-notes/zh.md', '--notes', 'en=release-notes/en.md']),
      ...previous.flatMap((path) => ['--previous', path]),
      ...archives
    ],
    { stdio: 'inherit', env }
  )
  const manifest = JSON.parse(await readFile(join(dir, 'latest.json'), 'utf8'))
  assert.deepEqual(Object.keys(manifest.platforms).sort(), platforms.sort())
  assert.equal(manifest.version, config.version)
  assert.equal(manifest.id, config.id)
  const publicKey = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: Buffer.from(config.updater.publicKey, 'base64').toString('base64url')
    }
  })
  const raw = await readFile(join(dir, 'latest.json'))
  const signature = Buffer.from(await readFile(join(dir, 'latest.json.sig'), 'utf8'), 'base64')
  assert.ok(
    verify(null, Buffer.concat([Buffer.from('nsh-updater-manifest\0'), raw]), publicKey, signature)
  )
  for (const [platform, entry] of Object.entries(manifest.platforms)) {
    const path = archives.find((file) => file.includes('-' + platform + '.'))
    assert.equal(entry.url, base + '/' + path.slice(dir.length + 1))
    const bytes = await readFile(path)
    assert.equal(entry.size, bytes.length)
    assert.equal(entry.sha256, hash('sha256', bytes))
  }
  if (!test) {
    assert.equal(manifest.notes.trim(), (await readFile('release-notes/zh.md', 'utf8')).trim())
    assert.equal(
      (await readFile(join(dir, 'notes.en.md'), 'utf8')).trim(),
      (await readFile('release-notes/en.md', 'utf8')).trim()
    )
  }
} finally {
  await rm(stage, { recursive: true, force: true })
}
