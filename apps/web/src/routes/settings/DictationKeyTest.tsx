import { useEffect, useState } from 'react'
import { settingsRowPad } from '../../components/SettingsCard'
import {
  type DictationTestState,
  IDLE_TEST,
  listenToDictationTest,
  SLOW_MIC_MS,
  stepDictationTest,
} from '../../lib/dictationTest'

/**
 * Settings → Dictate → On this Mac → Test dictation key (docs/PLAN-fast-shortcut.md, R7): hold the key and
 * speak into the box; each step lights up as the Mac app reports it, so a key that "does nothing"
 * shows where it stopped.
 */
export function DictationKeyTest({ hotkeyLabel }: { hotkeyLabel: string }) {
  const [state, setState] = useState<DictationTestState>(IDLE_TEST)
  useEffect(
    () => listenToDictationTest((event) => setState((s) => stepDictationTest(s, event))),
    [],
  )

  const steps: { done: boolean; text: string; warn?: boolean }[] = [
    {
      done: state.pressed,
      text: state.pressed ? 'Key seen' : `Waiting for you to hold ${hotkeyLabel}`,
    },
    {
      done: state.mic !== null,
      warn: state.mic !== null && state.mic.ms > SLOW_MIC_MS,
      text: state.mic
        ? `${state.mic.name} heard you ${seconds(state.mic.ms)} after the press`
        : state.connectingMic
          ? `Connecting ${state.connectingMic}…`
          : 'Microphone on',
    },
    {
      done: state.textMs !== null,
      text:
        state.textMs !== null
          ? state.textMs >= 0
            ? `Words in ${seconds(state.textMs)} after you let go`
            : 'Words in'
          : 'Words written up',
    },
  ]

  return (
    <div className={settingsRowPad} data-testid="mac-dictation-test">
      <span className="block font-medium text-ink">Test dictation key</span>
      <span className="block text-sm text-ink-soft">
        Click in the box, hold {hotkeyLabel} and say a few words. Each step lights up as it happens.
      </span>
      <ol className="mt-3 space-y-1 text-sm" aria-live="polite">
        {steps.map((step) => (
          <li
            key={step.text}
            data-done={step.done}
            className={step.warn ? 'text-ember' : step.done ? 'text-ink' : 'text-ink-soft'}
          >
            <span aria-hidden="true" className="mr-2 inline-block w-4">
              {step.done ? '✓' : '○'}
            </span>
            {step.text}
          </li>
        ))}
      </ol>
      {state.mic && state.mic.ms > SLOW_MIC_MS ? (
        <p className="mt-2 text-sm text-ember" data-testid="mac-dictation-test-slow">
          That mic is slow to start. Bluetooth headsets often are: pick another under Microphone
          priority.
        </p>
      ) : null}
      {state.problem ? (
        <p
          role="alert"
          className="mt-2 text-sm text-ember"
          data-testid="mac-dictation-test-problem"
        >
          {state.problem}
        </p>
      ) : null}
      <textarea
        aria-label="Dictate here to test"
        data-testid="mac-dictation-test-box"
        rows={3}
        placeholder={`Click here, then hold ${hotkeyLabel} and speak`}
        className="mt-3 w-full rounded-lg border border-ash-strong bg-paper-raised p-2 text-sm"
      />
    </div>
  )
}

function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}
