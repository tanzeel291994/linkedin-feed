import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/ui/app.css';
import { Archive } from './Archive';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Archive />
  </StrictMode>,
);
