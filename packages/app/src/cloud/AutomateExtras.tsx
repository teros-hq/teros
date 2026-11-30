import type React from 'react'
import { useEffect } from 'react'
import { getTerosClient } from '../services/terosClientSingleton'

export interface AutomateExtras {
  renderStrip: (onOpenStarter: (starterId: string) => void) => React.ReactNode
  renderScheduleNotice: (runsPerDay: number | null) => React.ReactNode
  skippedLabel: (error?: string) => string
}

export function useAutomateExtras({ onRun }: { windowId: string; onRun: () => void }): AutomateExtras {
  const client = getTerosClient()

  useEffect(() => {
    client.on('automate.run-recorded', onRun)
    return () => {
      client.off('automate.run-recorded', onRun)
    }
  }, [client, onRun])

  return {
    renderStrip: () => null,
    renderScheduleNotice: () => null,
    skippedLabel: (error) => error ?? '',
  }
}
