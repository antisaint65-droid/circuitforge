import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { registerServiceWorker } from './app/platform';
import { createServices } from './app/services';
import { StorageBusyError } from './shared/persistence/driver';
import { ServicesProvider } from './shared/services/context';
import './index.css';

const root = createRoot(document.getElementById('root')!);

createServices().then(
  (services) => {
    root.render(
      <StrictMode>
        <ServicesProvider value={services}>
          <App />
        </ServicesProvider>
      </StrictMode>,
    );
  },
  (error: unknown) => {
    const message =
      error instanceof StorageBusyError ? error.message : 'CircuitForge could not read its saved data. Reload the page to try again.';
    root.render(
      <p role="alert" style={{ padding: 24 }}>
        {message}
      </p>,
    );
  },
);

registerServiceWorker();
