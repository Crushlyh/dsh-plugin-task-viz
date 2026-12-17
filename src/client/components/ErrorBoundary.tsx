import { Component, type ErrorInfo, type ReactNode } from 'react'
import { theme } from '../theme.js'

interface ErrorBoundaryProps {
  label?: string
  children?: ReactNode
}

interface ErrorBoundaryState {
  error: Error | null
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[dsh-plugin-task-viz] ${this.props.label ?? 'UI'} render error:`, error, info)
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: '10px 12px',
            borderRadius: '8px',
            border: `1px solid ${theme.error}`,
            backgroundColor: theme.bgLayer1,
            color: theme.error,
            fontSize: '12px',
            fontFamily: theme.mono,
            whiteSpace: 'pre-wrap',
          }}
        >
          [dsh-plugin-task-viz] {this.props.label ?? 'UI'} 渲染异常: {this.state.error.message}
        </div>
      )
    }
    return this.props.children ?? null
  }
}
