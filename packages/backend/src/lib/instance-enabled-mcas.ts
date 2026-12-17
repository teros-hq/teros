/**
 * The MCAs this instance enables although their manifests disable them or
 * their editions leave this instance out: the setting `TEROS_ENABLE_MCAS`,
 * comma-separated ids. Unset, none.
 *
 * @spec AASTN-REQ-21
 */
export function instanceEnabledMcas(raw: string | undefined = process.env.TEROS_ENABLE_MCAS): ReadonlySet<string> {
  return new Set((raw ?? '').split(',').map((id) => id.trim()).filter(Boolean));
}
