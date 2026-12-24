import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BridgeApp } from './BridgeApp'
import './styles.css'
import './standalone.css'
import './bridgeShell.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BridgeApp />
  </StrictMode>,
)
