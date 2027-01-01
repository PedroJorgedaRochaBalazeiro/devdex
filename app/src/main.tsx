import './cspStyles.ts'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { rpc, startSession } from './rpc.ts'
import './styles.css'

const root = createRoot(document.getElementById('root') as HTMLElement)
const session = await startSession()
const [layout, selection] = session.ok
  ? await Promise.all([rpc('layout.get', null), rpc('selection.get', null)])
  : [session, session]

root.render(
  <StrictMode>
    {layout.ok ? (
      <App initialLayout={layout.data} initialTask={selection.ok ? selection.data : null} />
    ) : (
      <p className="fatal" role="alert">
        {layout.error}
      </p>
    )}
  </StrictMode>,
)
