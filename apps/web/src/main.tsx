import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ensureWorkbenchSessionToken } from './api/client';
import './styles.css';

void ensureWorkbenchSessionToken();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
