import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/app.css'
import { App } from './App'
import { applyThemeToDocument, readStoredTheme } from './state/controller'
import { AppProvider } from './state/store'

// Apply the saved theme before the first paint (the store applies it again on start).
applyThemeToDocument(readStoredTheme())

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

createRoot(root).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
)
