import '@fontsource-variable/inter'
import '@fontsource-variable/space-grotesk'
import '@fontsource-variable/jetbrains-mono'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { OrbitMark } from './components/BrandIcons'
import { Button } from './components/ui/Button'
import './styles.css'

interface ErrorBoundaryState {
  error: Error | null
}

class ErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Pulse] Uncaught render error:', error, info.componentStack)
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="fixed inset-0 grid place-items-center bg-bg p-6 text-fg">
          <div role="alert" className="panel w-full max-w-md rounded-2xl p-6 text-center">
            <OrbitMark size={32} className="mx-auto text-accent" />
            <h1 className="mt-3 font-display text-md font-semibold">Something went wrong</h1>
            <p className="mt-2 break-words text-sm text-muted">
              {this.state.error.message || 'An unexpected rendering error occurred.'}
            </p>
            <Button variant="primary" className="mt-4" onClick={() => window.location.reload()}>
              Reload shell
            </Button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

const container = document.getElementById('root')
if (container) {
  createRoot(container).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  )
}
