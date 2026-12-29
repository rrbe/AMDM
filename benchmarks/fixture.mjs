export function benchmarkConnection(uri) {
  const url = new URL(uri)
  return {
    id: 'benchmark',
    name: 'Benchmark',
    useSrv: false,
    host: url.host,
    replicaSet: url.searchParams.get('replicaSet'),
    defaultDatabase: 'amdm_benchmark',
    auth: { type: 'none' },
    ssh: { enabled: false },
    tls: { enabled: false }
  }
}

export async function seedBenchmark(mongo) {
  await mongo
    .db('amdm_benchmark')
    .collection('items')
    .insertMany(
      Array.from({ length: 200 }, (_, n) => ({
        n,
        nested: { tags: ['one', 'two'], value: n },
        ...Object.fromEntries(
          Array.from({ length: 40 }, (_, k) => [`field${k}`, `value-${n}-${k}`])
        )
      }))
    )
  await mongo.db('amdm_benchmark').collection('items').createIndex({ n: 1 })
}
