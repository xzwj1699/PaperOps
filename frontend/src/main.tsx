import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-600.css'
import '@fontsource/jetbrains-mono/latin-400-italic.css'
import './index.css'
import App from './App'
import { I18nProvider } from './i18n'
import { AppearanceProvider } from './utils/themeManager'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppearanceProvider>
      <I18nProvider>
        <App />
      </I18nProvider>
    </AppearanceProvider>
  </StrictMode>,
)
