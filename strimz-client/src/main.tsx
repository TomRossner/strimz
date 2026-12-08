import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import StoreProvider from './StoreProvider'
import { createHashRouter, RouterProvider } from 'react-router-dom';

// A data router, so pages can hold navigation back (Settings asks before leaving unsaved changes).
// App keeps its own <Routes> under the catch-all.
const router = createHashRouter([{ path: '*', element: <App /> }]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StoreProvider>
      <RouterProvider router={router} />
    </StoreProvider>
  </StrictMode>,
)
