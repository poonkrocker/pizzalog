import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NetworkProvider } from '@/lib/network';
import { AuthProvider } from '@/lib/auth';
import { BusinessProvider } from '@/lib/business';
import { SyncProvider } from '@/offline/sync';
import { ToastProvider } from '@/ui/Feedback';
import { App } from '@/app/App';
import './styles.css';
import './theme-prototype.css';
import './retro-full-redesign.css';
import './calm.css';
import { ThemeProvider } from '@/app/ThemeProvider';

const queryClient = new QueryClient();

const root = document.getElementById('root');
if (!root) throw new Error('No se encontró #root');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <NetworkProvider>
          <AuthProvider>
            <BusinessProvider>
              <SyncProvider>
                <ToastProvider>
                  <App />
                </ToastProvider>
              </SyncProvider>
            </BusinessProvider>
          </AuthProvider>
        </NetworkProvider>
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
);
