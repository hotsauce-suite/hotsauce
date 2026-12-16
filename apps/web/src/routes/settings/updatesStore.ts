import { useCallback, useEffect, useState } from 'react'
import { type UpdateStatus, updatesApi } from '../../api/updates'
import { BUILD_VERSION, fetchNewWorker } from '../../lib/appUpdate'
import {
  installedMacAppVersion,
  MAC_APP_INFO,
  type MacAppLatest,
  type MacAppUpdateState,
  macAppUpdateState,
  offeredUpdateLabel,
  parseLatest,
} from '../../lib/macAppVersion'
import { hasMacNotifications } from '../../lib/macNotifications'
import {
  checkMacUpdate,
  hasMacUpdate,
  installMacUpdate,
  type MacUpdate,
  macUpdateState,
} from '../../lib/macUpdate'

export interface UpdatesSnapshot {
  server: UpdateStatus | null
  macLatest: MacAppLatest | null
  macSelf: MacUpdate | null
  webNeedsReload: string | null
  checking: boolean
  lastResult: string | null
}

let snapshot: UpdatesSnapshot = {
  server: null,
  macLatest: null,
  macSelf: null,
  webNeedsReload: null,
  checking: false,
  lastResult: null,
}

const listeners = new Set<() => void>()
let macLoaded = false
let macSelfLoaded = false
let serverLoaded = false
let pollTimer: ReturnType<typeof setTimeout> | null = null

function clearPoll() {
  if (pollTimer !== null) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
}

function scheduleDownloadPoll() {
  if (pollTimer !== null || listeners.size === 0 || !hasMacUpdate()) return
  if (snapshot.macSelf?.state !== 'downloading') return
  pollTimer = setTimeout(() => {
    pollTimer = null
    if (listeners.size === 0 || !hasMacUpdate()) return
    void macUpdateState().then((macSelf) => {
      if (macSelf) emit({ macSelf })
      if (macSelf?.state === 'downloading') scheduleDownloadPoll()
    })
  }, 4_000)
}

function emit(patch: Partial<UpdatesSnapshot>) {
  snapshot = { ...snapshot, ...patch }
  if (snapshot.macSelf?.state === 'downloading') scheduleDownloadPoll()
  else clearPoll()
  for (const fn of listeners) fn()
}

/** For tests: reset shared update state and module flags between renders. */
export function resetUpdatesStore() {
  clearPoll()
  macLoaded = false
  macSelfLoaded = false
  serverLoaded = false
  snapshot = {
    server: null,
    macLatest: null,
    macSelf: null,
    webNeedsReload: null,
    checking: false,
    lastResult: null,
  }
}

/** Update the shared server status when UpdatesSection saves, checks, or starts an update. */
export function publishServerUpdateStatus(status: UpdateStatus) {
  serverLoaded = true
  emit({ server: status, lastResult: null })
}

async function fetchMacLatest(): Promise<MacAppLatest | null> {
  try {
    const res = await fetch(MAC_APP_INFO, { headers: { Accept: 'application/json' } })
    return res.ok ? parseLatest(await res.json()) : null
  } catch {
    return null
  }
}

async function checkWebBuild(): Promise<string | null> {
  try {
    await fetchNewWorker(navigator.serviceWorker, 2_000)
  } catch {
    // Offline or no service worker.
  }
  if (!BUILD_VERSION) return null
  try {
    const res = await fetch('/api/health', { headers: { Accept: 'application/json' } })
    if (!res.ok) return null
    const data = (await res.json()) as { version?: unknown }
    if (typeof data.version === 'string' && data.version && data.version !== BUILD_VERSION) {
      return data.version
    }
  } catch {
    // Ignore health fetch failure during manual check.
  }
  return null
}

export function deriveMacStatus(
  inMacApp: boolean,
  installed: string | null,
  macLatest: MacAppLatest | null,
  macSelf: MacUpdate | null,
): {
  state: MacAppUpdateState
  ready: boolean
  downloading: boolean
  offered: string | null
  offeredLabel: string | null
} {
  if (!inMacApp) {
    return { state: 'unknown', ready: false, downloading: false, offered: null, offeredLabel: null }
  }
  const ready = macSelf?.state === 'ready'
  const downloading = macSelf?.state === 'downloading'
  const selfKnows = ready || downloading || macSelf?.state === 'available'
  const state: MacAppUpdateState = selfKnows ? 'outdated' : macAppUpdateState(installed, macLatest)
  const offered = (selfKnows ? macSelf?.version : null) ?? macLatest?.version ?? null
  const offeredLabel = offered ? offeredUpdateLabel(offered, installed, macLatest) : null
  return { state, ready, downloading, offered, offeredLabel }
}

/**
 * Shared live update status for the Settings lower-left footer and `/settings/updates`.
 * Deduplicates initial fetches and Mac download polling across mounted subscribers.
 */
export function useUpdatesSummary({
  isAdmin,
  fetchBrowserMacLatest = false,
}: {
  isAdmin: boolean
  fetchBrowserMacLatest?: boolean
}) {
  const [state, setState] = useState<UpdatesSnapshot>(snapshot)
  const inMacApp = hasMacNotifications()
  const installedMac = inMacApp ? installedMacAppVersion() : null

  useEffect(() => {
    const onChange = () => setState(snapshot)
    listeners.add(onChange)
    onChange()
    if (snapshot.macSelf?.state === 'downloading') scheduleDownloadPoll()
    return () => {
      listeners.delete(onChange)
      if (listeners.size === 0) clearPoll()
    }
  }, [])

  useEffect(() => {
    if ((inMacApp || fetchBrowserMacLatest) && !macLoaded) {
      macLoaded = true
      void fetchMacLatest().then((macLatest) => {
        if (macLatest) emit({ macLatest })
      })
    }
    if (hasMacUpdate() && !macSelfLoaded) {
      macSelfLoaded = true
      void macUpdateState().then((macSelf) => {
        if (macSelf) emit({ macSelf })
      })
    }
    if (isAdmin && !serverLoaded) {
      serverLoaded = true
      void updatesApi.status().then(
        (server) => {
          emit({ server })
        },
        () => {
          // Stay quiet in the sidebar if the check endpoint fails; retry next mount or manual check.
          serverLoaded = false
        },
      )
    }
  }, [inMacApp, fetchBrowserMacLatest, isAdmin])

  const checkAll = useCallback(async () => {
    if (snapshot.checking) return
    emit({ checking: true, lastResult: null })
    try {
      let serverFailed = false
      const [macLatest, macSelf, server, webNeedsReload] = await Promise.all([
        fetchMacLatest(),
        hasMacUpdate() ? checkMacUpdate() : Promise.resolve(null),
        isAdmin
          ? updatesApi.check().catch(() => {
              serverFailed = true
              return snapshot.server
            })
          : Promise.resolve(null),
        checkWebBuild(),
      ])

      const nextMacLatest = macLatest ?? snapshot.macLatest
      const nextServer = isAdmin ? server : snapshot.server
      const nextMacSelf = macSelf ?? snapshot.macSelf
      const mac = deriveMacStatus(inMacApp, installedMac, nextMacLatest, nextMacSelf)

      const notices: string[] = []
      if (mac.ready) {
        notices.push(
          mac.offeredLabel
            ? `Mac app ${mac.offeredLabel} ready to install`
            : 'Mac app update ready to install',
        )
      } else if (mac.downloading) {
        notices.push(
          mac.offeredLabel
            ? `Downloading Mac app ${mac.offeredLabel}…`
            : 'Downloading Mac app update…',
        )
      } else if (mac.state === 'outdated') {
        notices.push(
          mac.offeredLabel ? `Mac app ${mac.offeredLabel} available` : 'Mac app update available',
        )
      }
      if (nextServer?.updateAvailable && nextServer.latest) {
        notices.push(`Server ${nextServer.latest.version} available`)
      } else if (isAdmin && (serverFailed || nextServer?.checkError)) {
        notices.push('Couldn’t check for server updates')
      }
      if (webNeedsReload) {
        notices.push(`New web version ${webNeedsReload} ready — reload`)
      }

      emit({
        macLatest: nextMacLatest,
        macSelf: nextMacSelf,
        server: nextServer,
        webNeedsReload,
        checking: false,
        lastResult: notices.length > 0 ? notices.join(' · ') : 'Up to date',
      })
    } catch {
      emit({ checking: false, lastResult: 'Couldn’t check right now' })
    }
  }, [inMacApp, installedMac, isAdmin])

  const restartMacToUpdate = useCallback(() => {
    void installMacUpdate().then((macSelf) => {
      if (macSelf) emit({ macSelf })
    })
  }, [])

  const mac = deriveMacStatus(inMacApp, installedMac, state.macLatest, state.macSelf)
  const serverUpdateAvailable = Boolean(
    isAdmin && state.server?.updateAvailable && state.server.latest && !state.server.updating,
  )
  const macUpdateAvailable = inMacApp && mac.state === 'outdated'
  const anyUpdateAvailable =
    serverUpdateAvailable || macUpdateAvailable || Boolean(state.webNeedsReload)

  return {
    ...state,
    inMacApp,
    installedMac,
    mac,
    serverUpdateAvailable,
    macUpdateAvailable,
    anyUpdateAvailable,
    checkAll,
    restartMacToUpdate,
  }
}
