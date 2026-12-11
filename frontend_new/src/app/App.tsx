import { AppProviders } from './providers/AppProviders';
import { Dashboard } from '../features/discovery/Dashboard';
import { ErrorBoundary } from '../shared/ui/ErrorBoundary';

export default function App() {
  return (
    <ErrorBoundary>
      <AppProviders>
        <Dashboard />
      </AppProviders>
    </ErrorBoundary>
  );
}
