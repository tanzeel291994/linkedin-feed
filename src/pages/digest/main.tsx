import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/ui/app.css';
import { Digest } from './Digest';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Digest />
  </StrictMode>,
);
