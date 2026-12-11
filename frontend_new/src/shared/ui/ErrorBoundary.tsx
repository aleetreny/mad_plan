import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('MadPlan UI error:', error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleResetHome = () => {
    window.location.assign(window.location.pathname);
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="grid min-h-screen place-items-center bg-background p-6 text-foreground">
        <div role="alert" className="card shadow-hard max-w-lg p-7 sm:p-9">
          <p className="label-caps text-hot">Algo ha fallado</p>
          <h1 className="display-caps mt-3 text-[32px] sm:text-[40px]">
            No hemos podido pintar esta pantalla
          </h1>
          <p className="mt-4 text-[16px] leading-relaxed text-muted-foreground">
            Puede ser un problema puntual del navegador o un enlace antiguo. Recarga la página o vuelve al inicio limpio.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <button type="button" onClick={this.handleReload} className="btn btn-ink">
              Recargar
            </button>
            <button type="button" onClick={this.handleResetHome} className="btn btn-outline">
              Volver al inicio
            </button>
          </div>
        </div>
      </div>
    );
  }
}
