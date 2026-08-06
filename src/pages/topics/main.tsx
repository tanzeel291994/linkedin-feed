import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@/ui/app.css';
import { Topics } from './Topics';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Topics />
  </StrictMode>,
);
