// The relay dashboard must also enforce the origin. A client-side check only controls this build.
function relayForSite(projectId: string | undefined, origin: string | undefined): string {
  const id = projectId?.trim() ?? ''
  const expected = origin?.trim()
  if (!/^[a-f0-9]{32}$/i.test(id) || !expected?.startsWith('https://')) return ''
  if (typeof location === 'undefined' || location.origin !== expected) return ''
  return id
}

export const siteRelayId = relayForSite(
  import.meta.env?.VITE_WALLETCONNECT_PROJECT_ID,
  import.meta.env?.VITE_WALLETCONNECT_ORIGIN,
)
