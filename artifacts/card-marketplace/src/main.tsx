import { createRoot } from 'react-dom/client';

import App, { queryClient } from './App';
import SellerApp from './seller-app';
import AdminApp from './admin-app';
import { LocalAuthProvider } from './auth-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import './index.css';

createRoot(document.getElementById('root')!, {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <ErrorBoundary>
    {window.location.pathname === '/admin' ||
    window.location.pathname.startsWith('/admin/')
      ? <LocalAuthProvider accountType="admin"><QueryClientProvider client={queryClient}><AdminApp /></QueryClientProvider></LocalAuthProvider>
      : window.location.pathname === '/seller.html' ||
    window.location.pathname === '/seller' ||
    window.location.pathname.startsWith('/seller/')
      ? <SellerApp />
      : <App />}
  </ErrorBoundary>,
);
