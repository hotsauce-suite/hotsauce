// Which mic browser dictation opens. A Bluetooth headset's mic (AirPods) has to switch the
// headset into call mode first, which takes 1 to 3 seconds on every start and makes music sound
// muffled. When the default mic is one, dictate with the Mac's own mic instead and leave the
// headset as speakers. The Mac app's Dictate key follows the same rule (InputPolicy.swift).

// A manufacturer alone doesn't tell us how a headset is connected. Prefer the system default
// unless we see the transport or a recognizable Bluetooth model, even with a familiar brand.
const WIRED = /\b(usb|wired|line[ -]?in|headphone jack|3\.5\s*mm)\b/i
const BLUETOOTH = /\b(bluetooth|airpods|beats fit pro|powerbeats|bose qc45|galaxy buds\w*)\b/i
const BUILT_IN = /\(built-in\)|built-in microphone|macbook.*microphone|imac.*microphone/i

/** The deviceId to open instead of the default, or null to open the default. */
export function pickDictationMic(devices: readonly MediaDeviceInfo[]): string | null {
  const mics = devices.filter((d) => d.kind === 'audioinput' && d.label)
  // Chrome lists the default as its own "default" entry; WebKit lists the default first.
  const def = mics.find((d) => d.deviceId === 'default') ?? mics[0]
  if (!def || WIRED.test(def.label) || !BLUETOOTH.test(def.label)) return null
  const builtIn = mics.find((d) => d.deviceId !== 'default' && BUILT_IN.test(d.label))
  return builtIn ? builtIn.deviceId : null
}

/** Report what opened, including a fallback after the requested mic was unplugged. */
export function dictationMicLabel(stream: MediaStream | null): string | null {
  return stream?.getAudioTracks?.()[0]?.label?.trim() || null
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
