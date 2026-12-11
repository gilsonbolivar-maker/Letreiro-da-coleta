import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);

// PWA: registra o service worker (escopo = base do GitHub Pages)
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    const base = import.meta.env.BASE_URL;
    navigator.serviceWorker.register(base + 'sw.js', { scope: base }).catch(() => {
      /* sem service worker o app continua funcionando online */
    });
  });
}
