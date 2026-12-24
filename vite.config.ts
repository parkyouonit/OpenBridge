import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  // Expose only the two public relay settings, even when a fork has other VITE_* keys.
  const env = loadEnv(mode, process.cwd(), 'VITE_WALLETCONNECT_')
  return {
    plugins: [react()],
    envDir: false,
    envPrefix: [],
    define: {
      'import.meta.env.VITE_WALLETCONNECT_PROJECT_ID': JSON.stringify(env.VITE_WALLETCONNECT_PROJECT_ID || ''),
      'import.meta.env.VITE_WALLETCONNECT_ORIGIN': JSON.stringify(env.VITE_WALLETCONNECT_ORIGIN || ''),
    },
    resolve: { alias: { buffer: 'buffer/' } },
    build: { target: 'es2022', sourcemap: false },
  }
})
