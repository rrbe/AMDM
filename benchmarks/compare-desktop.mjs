import assert from 'node:assert/strict'
import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const [base, candidate] = await Promise.all(
  process.argv
    .slice(2)
    .map(async (dir) => JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')))
)
for (const key of [
  'platform',
  'arch',
  'cpu',
  'osRelease',
  'runnerNode',
  'mongoVersion',
  'host',
  'iterations'
]) {
  assert.equal(candidate.metadata[key], base.metadata[key], 'Mismatched ' + key)
}
assert.deepEqual(candidate.sample.viewport, base.sample.viewport, 'Mismatched viewport')
assert.ok(base.metadata.iterations >= 10, 'Use at least ten measured iterations')

const lines = [
  '### Desktop interactions (ms)',
  '',
  '| Operation | Base median | PR median | Base P95 | PR P95 |',
  '|---|---:|---:|---:|---:|'
]
for (const [name, before] of Object.entries(base.summary)) {
  const after = candidate.summary[name]
  assert.equal(after?.count, before.count, 'Mismatched sample count for ' + name)
  lines.push(
    '| ' +
      [
        name,
        ...[before.median, after.median, before.p95, after.p95].map((ms) => ms.toFixed(1))
      ].join(' | ') +
      ' |'
  )
  // Require both a relative increase and an absolute margin on shared runners.
  for (const metric of ['median', 'p95']) {
    if (after[metric] - before[metric] > Math.max(5, before[metric] * 0.2)) {
      console.log(
        '::warning::' +
          name +
          ' ' +
          metric +
          ' increased from ' +
          before[metric].toFixed(1) +
          ' to ' +
          after[metric].toFixed(1) +
          ' ms'
      )
    }
  }
}
const markdown = lines.join('\n') + '\n'
console.log(markdown)
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, markdown)
