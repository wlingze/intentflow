import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@intentflow/ui/styles.css';
import { DirIndex } from './DirIndex';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DirIndex />
  </StrictMode>,
);
