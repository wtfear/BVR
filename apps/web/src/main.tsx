// Slice 0.10 (N-28) bundle-baseline entry: an EMPTY React 19 customer shell. Deliberately imports
// nothing but react + react-dom so `pnpm build:web` + `pnpm measure:web` records the framework floor
// against the <= 65 KB gz customer budget (NFR:L28). Real portals land in Slice 3.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const container = document.getElementById('root');
if (container === null) throw new Error('#root missing');

createRoot(container).render(
  <StrictMode>
    <main />
  </StrictMode>,
);
