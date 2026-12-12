import { type DictationSettings, dictationApi } from '../api/dictation'

// Dictate's choices that other places use too: the send key and the sound style (Dictate's
// buttons, and the small-win sounds, docs/PLAN-win-sounds.md). Kept apart from the Dictate button
// so the app shell can read them without loading it.

// The member's choices, asked for once per page load; Space and Soft until the server answers.
let choices: Promise<Pick<DictationSettings, 'sendKey' | 'sounds'>> | null = null
export function memberChoices() {
  choices ??= dictationApi.settings().then(
    (s) => ({ sendKey: s.sendKey ?? 'space', sounds: s.sounds ?? 'soft' }),
    () => {
      choices = null
      return { sendKey: 'space' as const, sounds: 'soft' as const }
    },
  )
  return choices
}
/** Forget the cached choices (tests, and after the member changes them). */
export function forgetDictateChoices() {
  choices = null
}
