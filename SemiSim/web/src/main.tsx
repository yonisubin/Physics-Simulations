import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { useStore } from './state/store';

// Exposed for end-to-end tests and for curious users in the devtools console.
(window as unknown as { semisim: unknown }).semisim = { store: useStore };

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
