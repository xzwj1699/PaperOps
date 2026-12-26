import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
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
