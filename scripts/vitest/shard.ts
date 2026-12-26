// Splits test files into shards of about equal running time, from the last measured time of each
// file (test-durations.json). Vitest's own --shard splits by a hash of the path, which put
// 9.5 minutes of integration tests on one runner and 5.5 on the other (docs/PLAN-faster-ci.md).
//
// Greedy longest-first: the slowest file goes to the emptiest shard, and so on. A file with no
// recorded time counts as the median, so a new test file is never lost, only less well placed.
// Every runner computes the same answer from the same files, so no file runs twice or not at all.
// What a test file costs before its first test starts (environment, imports, beforeAll), which the
// recorded times leave out. It also spreads files recorded at 0 s instead of stacking them.
export const FILE_OVERHEAD_S = 0.5

export function assignShards(
  files: readonly string[],
  durations: Readonly<Record<string, number>>,
  count: number,
): string[][] {
  const known = Object.values(durations)
    .filter((d) => Number.isFinite(d) && d >= 0)
    .sort((a, b) => a - b)
  const fallback = known[Math.floor(known.length / 2)] ?? 1
  const weight = (f: string) => {
    const d = durations[f]
    return (d !== undefined && Number.isFinite(d) && d >= 0 ? d : fallback) + FILE_OVERHEAD_S
  }
  const order = [...new Set(files)].sort(
    (a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0),
  )
  const shards = Array.from({ length: count }, () => ({ files: [] as string[], total: 0 }))
  for (const f of order) {
    let lightest = 0
    shards.forEach((s, i) => {
      if (s.total < (shards[lightest]?.total ?? 0)) lightest = i
    })
    shards[lightest]?.files.push(f)
    const target = shards[lightest]
    if (target) target.total += weight(f)
  }
  return shards.map((s) => s.files)
}
