import { useEffect, useState } from 'react'
import { Link, useRouteLoaderData } from 'react-router'
import type { Health } from '../../api/types'
import { primaryButton, secondaryButton } from '../../apps/meetings/components/common'
import { product } from '../../brand/product'
import { Icon } from '../../components/Icon'
import {
  MAC_APP_DOWNLOAD,
  MAC_APP_SETTINGS,
  useMacAppBuild,
  YourMacs,
} from '../../components/MacApp'
import { SettingsBlock, SettingsCard, SettingsRow } from '../../components/SettingsCard'
import { macVersionLabel } from '../../lib/macAppVersion'
import { useSession } from '../../state/session'
import { UpdatesSection } from '../org/UpdatesSection'
import { settingsSectionTitle } from './macSettingsUi'
import { publishServerUpdateStatus, useUpdatesSummary } from './updatesStore'

/**
 * `/settings/updates`: one place to check and install updates for both the Mac app and the
 * Hotsauce server (and reload the web app when a newer build is running).
 */
export default function UpdatesPage() {
  const health = useRouteLoaderData('root') as Health | undefined
  const isAdmin = useSession().me?.principal.isAdmin === true
  const hasBuild = useMacAppBuild()
  const summary = useUpdatesSummary({ isAdmin, fetchBrowserMacLatest: true })
  const [reloading, setReloading] = useState(false)

  useEffect(() => {
    document.title = `Updates · Settings · ${product()}`
  }, [])

  const reloadWeb = async () => {
    setReloading(true)
    try {
      const reg = await navigator.serviceWorker?.getRegistration()
      await reg?.update()
    } catch {
      // Offline or no service worker: reload still picks up what's cached.
    }
    window.location.reload()
  }

  const name = product()
  const latestMac = summary.macLatest

  return (
    <div data-testid="settings-updates" className="flex flex-col gap-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className={settingsSectionTitle}>Updates</h2>
          <p className="mt-2 text-ink-soft">
            Check the {name} Mac app and your workspace server in one place.
          </p>
        </div>
        <button
          type="button"
          data-testid="updates-check-all"
          disabled={summary.checking}
          onClick={() => void summary.checkAll()}
          className={`${secondaryButton} h-9 shrink-0`}
        >
          {summary.checking ? 'Checking…' : 'Check for updates'}
        </button>
      </div>

      {summary.lastResult ? (
        <p
          role="status"
          data-testid="updates-check-status"
          className="-mt-6 text-sm font-medium text-ink-soft"
        >
          {summary.lastResult}
        </p>
      ) : null}

      <section
        id="updates-mac"
        aria-labelledby="updates-mac-title"
        data-testid="updates-mac-section"
        className="scroll-mt-6"
      >
        <h2 id="updates-mac-title" className={settingsSectionTitle}>
          Mac app
        </h2>
        <SettingsCard>
          {summary.inMacApp ? (
            <SettingsRow
              label={
                summary.installedMac
                  ? `Version ${macVersionLabel(summary.installedMac)}`
                  : 'Installed on this Mac'
              }
              hint={
                summary.mac.state === 'outdated'
                  ? summary.mac.ready
                    ? summary.mac.offeredLabel
                      ? `Version ${summary.mac.offeredLabel} is downloaded and ready.`
                      : 'An update is downloaded and ready.'
                    : summary.mac.downloading
                      ? summary.mac.offeredLabel
                        ? `Downloading version ${summary.mac.offeredLabel}…`
                        : 'Downloading the update…'
                      : summary.mac.offeredLabel
                        ? `Version ${summary.mac.offeredLabel} is available.`
                        : 'An update is available.'
                  : summary.mac.state === 'current'
                    ? 'You’re on the newest Mac app.'
                    : 'Running on this Mac.'
              }
              testId="updates-mac-status"
            >
              {summary.mac.state === 'outdated' ? (
                summary.mac.ready ? (
                  <button
                    type="button"
                    data-testid="updates-mac-restart"
                    onClick={summary.restartMacToUpdate}
                    className={primaryButton}
                  >
                    <Icon name="download" />
                    Restart to update
                  </button>
                ) : summary.mac.downloading ? (
                  <span
                    data-testid="updates-mac-downloading"
                    className="shrink-0 text-sm font-medium text-ink-soft"
                  >
                    Downloading…
                  </span>
                ) : hasBuild ? (
                  <a
                    href={MAC_APP_DOWNLOAD}
                    download
                    data-testid="updates-mac-download"
                    className={primaryButton}
                  >
                    <Icon name="download" />
                    Download update
                  </a>
                ) : null
              ) : (
                <span
                  data-testid="updates-mac-current"
                  className="flex shrink-0 items-center gap-1 text-sm font-medium text-moss"
                >
                  <Icon name="check" className="size-4" />
                  {summary.mac.state === 'current' ? 'Up to date' : 'Installed'}
                </span>
              )}
            </SettingsRow>
          ) : (
            <SettingsBlock>
              <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 sm:flex-1">
                  <p className="font-medium text-ink">
                    {latestMac ? `Latest Mac app: version ${latestMac.version}` : `${name} for Mac`}
                  </p>
                  <p className="text-sm text-ink-soft">
                    Open {name} in the Mac app to update it automatically, or download the newest
                    build from {name} Apps.
                  </p>
                </div>
                <Link to={MAC_APP_SETTINGS} className={`${secondaryButton} h-9 shrink-0`}>
                  Open {name} Apps
                </Link>
              </div>
              <YourMacs latest={latestMac} />
            </SettingsBlock>
          )}
        </SettingsCard>
      </section>

      {isAdmin ? (
        <div data-testid="updates-server-section">
          <UpdatesSection
            id="updates-server"
            headingId="updates-server-title"
            title={`${name} server`}
            externalStatus={summary.server}
            onStatus={publishServerUpdateStatus}
          />
        </div>
      ) : (
        <section
          id="updates-server"
          aria-labelledby="updates-server-title"
          data-testid="updates-server-section"
          className="scroll-mt-6"
        >
          <h2 id="updates-server-title" className={settingsSectionTitle}>
            {name} server
          </h2>
          <SettingsCard>
            <SettingsRow
              label={health?.version ? `Version ${health.version}` : name}
              hint="Server updates are managed by your workspace admins."
              testId="updates-server-member"
            >
              <Link to="/settings/whats-new" className={`${secondaryButton} h-9 shrink-0`}>
                What’s new
              </Link>
            </SettingsRow>
          </SettingsCard>
        </section>
      )}

      <section
        id="updates-web"
        aria-labelledby="updates-web-title"
        data-testid="updates-web-section"
        className="scroll-mt-6"
      >
        <h2 id="updates-web-title" className={settingsSectionTitle}>
          This window
        </h2>
        <SettingsCard>
          <SettingsRow
            label={
              summary.webNeedsReload
                ? `Version ${summary.webNeedsReload} is ready`
                : 'Reload into the newest web build'
            }
            hint="Open windows reload on their own at a quiet moment; reload now to pick up changes right away."
          >
            <button
              type="button"
              data-testid="updates-reload"
              disabled={reloading}
              onClick={() => void reloadWeb()}
              className={`${summary.webNeedsReload ? primaryButton : secondaryButton} h-9 shrink-0`}
            >
              {reloading ? 'Reloading…' : 'Reload'}
            </button>
          </SettingsRow>
        </SettingsCard>
      </section>

      <p className="text-sm text-ink-soft">
        Curious what changed? See{' '}
        <Link to="/settings/whats-new" className="text-ember-strong underline">
          What’s new
        </Link>
        .
      </p>
    </div>
  )
}
