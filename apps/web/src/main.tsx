import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { rootOptions } from './crashScreen';
import { captureInstallPrompt } from './pwa/installPrompt';
import './styles/theme.css';

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

captureInstallPrompt();

createRoot(rootEl, rootOptions(rootEl)).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
