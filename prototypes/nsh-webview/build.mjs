import { execFileSync } from 'node:child_process'
import { cp, mkdir, rm, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { nodeName, target } from './platform.mjs'
import { dirname, join } from 'node:path'
import { build } from 'esbuild'
import { stageHost, nshEnv } from './host.mjs'
import { build as buildRenderer } from 'vite'

const source = import.meta.dirname
process.chdir(join(source, '../..'))
const dev = process.argv.includes('--dev')
const stage = dev ? 'out/nsh-dev' : 'out/nsh'
const runtime = join(stage, 'runtime')
await rm(runtime, { recursive: true, force: true })
await mkdir(runtime, { recursive: true })
const config = await stageHost(
  stage,
  dev
    ? {
        node: process.execPath,
        server: join(process.cwd(), runtime, 'server.js')
      }
    : undefined
)
if (!dev) {
  if (process.config.variables.node_shared)
    throw new Error(
      'Packaging needs the standalone Node distribution. With fnm, run fnm exec --using ' +
        process.versions.node +
        ' pnpm build:nsh'
    )
  await cp(process.execPath, join(runtime, nodeName))
  await cp(
    join(dirname(process.execPath), process.platform === 'win32' ? 'LICENSE' : '../LICENSE'),
    join(runtime, 'node-LICENSE')
  )
}
const web = join(runtime, 'web')
await buildRenderer({
  configFile: 'vite.desktop.config.ts',
  base: './',
  build: { outDir: join(process.cwd(), web), emptyOutDir: true }
})
const html = join(web, 'index.html')
await writeFile(
  html,
  (await readFile(html, 'utf8')).replace(
    '<head>',
    '<head>\n    <link rel="stylesheet" href="/appearance.css">\n    <script defer src="/preload.js"></script>'
  )
)
await build({
  entryPoints: [join(source, 'browser.mjs')],
  platform: 'browser',
  tsconfig: 'tsconfig.web.json',
  bundle: true,
  minify: true,
  outfile: join(web, 'preload.js')
})
const require = createRequire(import.meta.url)
const os = process.platform
const abi = os === 'win32' ? '-msvc' : os === 'linux' ? '-gnu' : ''
const binding = require.resolve(`@napi-rs/keyring-${os}-${process.arch}${abi}`)
await cp(binding, join(runtime, 'keyring.node'))
await cp(
  join(dirname(require.resolve('@napi-rs/keyring')), 'LICENSE'),
  join(runtime, 'keyring-LICENSE')
)
await cp(join(source, 'credential-key.cjs'), join(runtime, 'credential-key.cjs'))
execFileSync(process.execPath, ['scripts/build-mongosh-runtime.mjs', runtime, '--cached'], {
  stdio: 'inherit'
})
await cp(join(source, 'mongosh-runtime.mjs'), join(runtime, 'mongosh-runtime.mjs'))
await writeFile(join(runtime, 'package.json'), '{"type":"module"}')
await build({
  entryPoints: {
    server: join(source, 'server.mjs'),
    'import.worker': 'src/main/workers/import.worker.ts',
    'serializer.worker': 'src/main/workers/serializer.worker.ts'
  },
  outdir: runtime,
  platform: 'node',
  target: 'node22',
  bundle: true,
  define: {
    __HAS_FEED__: JSON.stringify(
      !!config.updater?.publicKey && !!(config.updater.url || config.updater.github)
    )
  },
  external: ['./credential-key.cjs', 'cpu-features', '@aws-sdk/client-s3'],
  format: 'esm',
  splitting: true,
  minify: true,
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url); const __dirname = import.meta.dirname;'
  },
  tsconfig: 'tsconfig.node.json'
})
if (dev) {
  execFileSync('nsh', ['dev', stage], { stdio: 'inherit', env: nshEnv })
  process.exit(0)
}
execFileSync(
  'nsh',
  [
    'package',
    stage,
    '--target',
    target,
    '--icon',
    'build/icon.png',
    ...(os === 'darwin' ? ['--sign', '-'] : []),
    '--out',
    'dist/nsh'
  ],
  { stdio: 'inherit', env: nshEnv }
)
// NSH creates versioned update archives when a public key is configured.
if (!config.updater) {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const name = config.name + '-' + config.version + '-' + target + '-' + arch
  const options = { cwd: 'dist/nsh', stdio: 'inherit' }
  if (os === 'darwin')
    execFileSync(
      'ditto',
      ['-c', '-k', '--keepParent', config.name + '.app', name + '.zip'],
      options
    )
  else if (os === 'win32')
    execFileSync('tar.exe', ['-a', '-cf', name + '.zip', config.name], options)
  else execFileSync('tar', ['-czf', name + '.tar.gz', config.name], options)
}
