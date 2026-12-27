import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ensureWorkbenchCsrfToken } from './api/client';
import './styles.css';

void ensureWorkbenchCsrfToken();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
