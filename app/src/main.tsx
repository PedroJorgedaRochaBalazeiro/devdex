import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { rpc, startSession } from './rpc.ts'
import './styles.css'

const root = createRoot(document.getElementById('root') as HTMLElement)
const session = await startSession()
const layout = session.ok ? await rpc('layout.get', null) : session

root.render(
  <StrictMode>
    {layout.ok ? (
      <App initialLayout={layout.data} />
    ) : (
      <p className="fatal" role="alert">
        {layout.error}
      </p>
    )}
  </StrictMode>,
)
