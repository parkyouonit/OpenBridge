// Keep known brands local. Wallet-provided images are rendered only by <img>.
// A wallet announcement must never make the visitor fetch an arbitrary remote URL.
const files = new Map([
  ['metamask','metamask.png'], ['okx','okxwallet.png'], ['rabby','rabby.png'],
  ['jupiter','jupiter.png'], ['trust','trustwallet.png'], ['safepal','safepal.png'],
  ['tokenpocket','tokenpocket.png'], ['exodus','exodus.png'], ['phantom','phantom.png'],
  ['solflare','solflare.png'], ['binance','binance.jpg'], ['keplr','keplr.png'],
  ['kaia','kaiawallet.png'], ['kaikas','kaiawallet.png'], ['nightly','nightly.jpg'],
  ['walletconnect','walletconnect.png'],
])
export function walletBrand(name: string) {
  return name.toLowerCase().trim().replace(/\s*(?:web3\s*)?wallet$/, '').replace(/\s+/g, '')
}
export function walletLogo(name: string) {
  const filename = files.get(walletBrand(name))
  return filename && '/wallet-logos/' + filename
}
export function walletImage(icon: unknown) {
  if (typeof icon !== 'string' || icon.length > 262144) return
  if (/^data:image\/(?:png|webp|jpeg|gif|svg\+xml)(?:;charset=utf-8)?;base64,[a-z0-9+/]+=*$/i.test(icon)) return icon
  if (/^data:image\/svg\+xml(?:;charset=utf-8|;utf8)?,(?:%3c|<)svg/i.test(icon)) return icon
}
export function walletLetters(name: string) {
  const parts = name.trim().split(/\s+/)
  return Array.from(parts[0]).slice(0, parts.length > 1 ? 1 : 2).join('').toUpperCase() +
    (Array.from(parts[1] || '')[0]?.toUpperCase() || '')
}
