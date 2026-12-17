// Per-browser spellcheck & grammar preferences for Docs (enabled + English dialect).
// Stored in localStorage and broadcast via a lightweight custom event so changes from
// Properties, More menu, or Command-K immediately update open editors.

import { useEffect, useState } from 'react'
import { PROOF_LANGS, type ProofLang } from './proofWasm'

export interface ProofPrefs {
  enabled: boolean
  lang: ProofLang
}

const KEY_ENABLED = 'hotsauce.proof.enabled'
const KEY_LANG = 'hotsauce.proof.lang'
const EVENT = 'hotsauce:proof-prefs'

const VALID_LANGS = new Set<string>(PROOF_LANGS.map((l) => l.id))

export function getProofPrefs(): ProofPrefs {
  try {
    const rawEnabled = window.localStorage.getItem(KEY_ENABLED)
    const rawLang = window.localStorage.getItem(KEY_LANG)
    return {
      enabled: rawEnabled === null ? true : rawEnabled !== 'false',
      lang: rawLang && VALID_LANGS.has(rawLang) ? (rawLang as ProofLang) : 'en-US',
    }
  } catch {
    return { enabled: true, lang: 'en-US' }
  }
}

function notify() {
  try {
    window.dispatchEvent(new CustomEvent(EVENT))
  } catch {
    // ignore in non-browser test envs
  }
}

export function setProofEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(KEY_ENABLED, enabled ? 'true' : 'false')
  } catch {
    // ignore storage quota / private mode errors
  }
  notify()
}

export function setProofLang(lang: ProofLang): void {
  try {
    window.localStorage.setItem(KEY_LANG, lang)
  } catch {
    // ignore
  }
  notify()
}

export function subscribeProofPrefs(listener: (prefs: ProofPrefs) => void): () => void {
  const onUpdate = () => listener(getProofPrefs())
  window.addEventListener(EVENT, onUpdate)
  window.addEventListener('storage', onUpdate)
  return () => {
    window.removeEventListener(EVENT, onUpdate)
    window.removeEventListener('storage', onUpdate)
  }
}

export function useProofPrefs(): ProofPrefs {
  const [prefs, setPrefs] = useState<ProofPrefs>(() => getProofPrefs())
  useEffect(() => subscribeProofPrefs(setPrefs), [])
  return prefs
}
