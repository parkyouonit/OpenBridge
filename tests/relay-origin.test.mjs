import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const allowed = 'https://bridge.example.org'
const id = 'a'.repeat(32)

async function buildRelay(projectId, origin = allowed) {
  const { outputFiles } = await build({
    entryPoints: ['src/lib/siteWallet.ts'], format: 'cjs', bundle: true, write: false,
    define: { 'import.meta.env': JSON.stringify({
      VITE_WALLETCONNECT_PROJECT_ID: projectId, VITE_WALLETCONNECT_ORIGIN: origin,
    }) },
  })
  return current => {
    const module = { exports: {} }
    runInNewContext(outputFiles[0].text, { module, location: { origin: current } })
    return module.exports.siteRelayId
  }
}

test('WalletConnect is enabled only at the exact configured HTTPS origin', async () => {
  const relay = await buildRelay(' ' + id + ' ')
  assert.equal(relay(allowed), id)
  for (const other of ['null', 'http://localhost', 'https://localhost', allowed + ':8443',
    allowed + '.example.org', allowed.replace('https://', 'http://'), allowed.replace('://', '://www.')])
    assert.equal(relay(other), '')
})

test('Missing or malformed relay settings leave the injected wallet flow available', async () => {
  for (const bad of [undefined, '', 'x'.repeat(32), id + 'a'])
    assert.equal((await buildRelay(bad))(allowed), '')
  for (const bad of ['', '*', allowed + '/', 'http://example.org', 'https://*.example.org'])
    assert.equal((await buildRelay(id, bad))(allowed), '')
})
