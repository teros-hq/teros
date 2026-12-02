export type SetupPageId = 'summary' | 'memory' | 'voice' | 'mail' | 'privacy' | 'runtime'

export type SetupPageProps = {
  onBack: () => void
  onNavigate: (page: SetupPageId, params?: Record<string, string>) => void
  params?: Record<string, string>
}
