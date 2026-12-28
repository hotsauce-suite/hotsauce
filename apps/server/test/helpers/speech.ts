/**
 * Speech-like PCM: a 4 Hz syllable rhythm over two tones (about -20 dBFS, or `gainDb` from
 * there), with a 150 ms dip between words every 0.6 s, as a voice has; "silence" is faint noise
 * around -75 dBFS.
 */
export function syntheticSpeech(
  parts: Array<{ speechMs: number; gainDb?: number } | { silenceMs: number }>,
): Buffer {
  const chunks: Buffer[] = []
  let seed = 7
  const noise = () => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff
    return (seed / 0x7fffffff - 0.5) * 20
  }
  for (const part of parts) {
    const ms = 'speechMs' in part ? part.speechMs : part.silenceMs
    const n = ms * 16
    const buf = Buffer.alloc(n * 2)
    for (let i = 0; i < n; i++) {
      let v = noise()
      if ('speechMs' in part) {
        const t = i / 16_000
        const inWord = (i / 16) % 600 < 450
        const env = inWord ? 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t) : 0.02
        const gain = 10 ** ((part.gainDb ?? 0) / 20)
        v +=
          gain *
          env *
          3_000 *
          (Math.sin(2 * Math.PI * 180 * t) + 0.6 * Math.sin(2 * Math.PI * 720 * t))
      }
      buf.writeInt16LE(Math.max(-32_768, Math.min(32_767, Math.round(v))), i * 2)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}
