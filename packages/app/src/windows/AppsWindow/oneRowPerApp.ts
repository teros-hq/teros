/**
 * The Apps list shows one row per app while a provisioned MCA is moved to the
 * Station (AASTN-REQ-18/20): the MCA app is parked as `<name>-moved` and its
 * replacement (`app.*`) holds the name and the agents. The parked row is not
 * shown; the replacement keeps the MCA's icon, colour and category.
 */
const PARKED = /-moved(-\d+)?$/

export function oneRowPerApp<
  T extends { mcaId: string; name: string; icon?: string; color?: string; category?: string },
>(apps: T[]): T[] {
  const live = new Map(apps.filter((a) => a.mcaId.startsWith("app.") && !PARKED.test(a.name)).map((a) => [a.name, a]))
  const parkedFor = new Map<T, T>()
  const shown = apps.filter((a) => {
    if (!a.mcaId.startsWith("mca.") || !PARKED.test(a.name)) return true
    const replacement = live.get(a.name.replace(PARKED, ""))
    if (!replacement) return true
    parkedFor.set(replacement, a)
    return false
  })
  return shown.map((a) => {
    const parked = parkedFor.get(a)
    return parked ? { ...a, icon: parked.icon ?? a.icon, color: parked.color ?? a.color, category: parked.category ?? a.category } : a
  })
}
