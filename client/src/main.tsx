import './lib/zod-config';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { applyInitialTheme } from './contexts/theme-context';

// Apply the saved or system theme before React paints to avoid a flash on reload.
applyInitialTheme();

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Root element #root not found in DOM');

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
