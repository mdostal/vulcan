import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
// The look (vs-19): tokens first, then the stylesheet (which carries the
// fonts shipped in ./fonts), then what moves. Nothing is loaded from outside.
import './tokens.css';
import './app.css';
import './motion.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('root element not found');
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
);
