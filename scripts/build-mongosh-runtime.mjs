import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { Script } from 'node:vm'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outputDirectory = resolve(process.argv[2] ?? 'out/main')
const common = {
  bundle: true,
  format: 'esm',
  // Official mongosh packages use dynamic require() for Node built-ins.
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);'
  },
  platform: 'node',
  target: 'node22',
  minify: true,
  sourcemap: false,
  external: [
    'kerberos',
    'mongodb-client-encryption',
    '@mongodb-js/zstd',
    'snappy',
    'gcp-metadata',
    'bindings',
    'cpu-features',
    'pac-proxy-agent',
    '@babel/preset-typescript/package.json'
  ],
  logLevel: 'info'
}

await mkdir(outputDirectory, { recursive: true })
const cached = process.argv.includes('--cached')
const outfile = resolve(outputDirectory, cached ? 'mongosh-bundle.js' : 'mongosh-runtime.mjs')
await build({
  ...common,
  ...(cached && {
    format: 'cjs',
    banner: { js: '(function (module, require) {' },
    footer: { js: '})' }
  }),
  entryPoints: [resolve('src/main/mongo/mongoshVendor.ts')],
  outfile,
  plugins: [
    {
      name: 'exclude-unreachable-mongosh-connect',
      setup(build) {
        build.onResolve({ filter: /^@mongodb-js\/devtools-connect$/ }, () => ({
          path: 'mongosh-connect-shim',
          namespace: 'amdm'
        }))
        build.onLoad({ filter: /.*/, namespace: 'amdm' }, () => ({
          contents:
            'exports.connectMongoClient = async () => { throw new Error("Explicit new Mongo connections are not supported by AMDM"); };',
          loader: 'js'
        }))
      }
    }
  ]
})

if (cached) {
  // The desktop ships this exact Node executable. Capture the code V8 compiles
  // during module initialization without opening a connection or running a query.
  const script = new Script(await readFile(outfile, 'utf8'), { filename: 'mongosh-bundle.js' })
  script.runInThisContext()({}, createRequire(outfile))
  await writeFile(resolve(outputDirectory, 'mongosh-cache.bin'), script.createCachedData())
}
