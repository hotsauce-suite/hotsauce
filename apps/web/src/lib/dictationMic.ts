// Which mic browser dictation opens. A Bluetooth headset's mic (AirPods) has to switch the
// headset into call mode first, which takes 1 to 3 seconds on every start and makes music sound
// muffled. When the default mic is one, dictate with the Mac's own mic instead and leave the
// headset as speakers. The Mac app's Dictate key follows the same rule (InputPolicy.swift).

const BLUETOOTH = /\(bluetooth\)|airpods|beats|bose|buds|jabra|sony wh|sony wf/i
const BUILT_IN = /\(built-in\)|built-in microphone|macbook.*microphone|imac.*microphone/i

/** The deviceId to open instead of the default, or null to open the default. */
export function pickDictationMic(devices: readonly MediaDeviceInfo[]): string | null {
  const mics = devices.filter((d) => d.kind === 'audioinput' && d.label)
  // Chrome lists the default as its own "default" entry; WebKit lists the default first.
  const def = mics.find((d) => d.deviceId === 'default') ?? mics[0]
  if (!def || !BLUETOOTH.test(def.label)) return null
  const builtIn = mics.find((d) => d.deviceId !== 'default' && BUILT_IN.test(d.label))
  return builtIn ? builtIn.deviceId : null
}

type Media = Pick<MediaDevices, 'getUserMedia'> & Partial<Pick<MediaDevices, 'enumerateDevices'>>

/** Opens the mic dictation should record from, falling back to the default mic. */
export async function openDictationMic(
  media: Media = navigator.mediaDevices,
): Promise<MediaStream> {
  const devices = (await media.enumerateDevices?.().catch(() => [])) ?? []
  const id = pickDictationMic(devices)
  if (id) {
    try {
      return await media.getUserMedia({ audio: { deviceId: { exact: id } } })
    } catch {
      // Unplugged or refused since the list was read: the default mic still works.
    }
  }
  return media.getUserMedia({ audio: true })
}
