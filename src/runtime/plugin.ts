import { createCliDegrader } from '../cli/degrade.js'
import type {
  DshDefineTool,
  DshHostContext,
  DshHttpRequest,
  TaskVizConfig,
} from '../shared/types.js'
import { HybridDiffEngine } from './collectors/diff-engine.js'
import { installLifecycleCollectors } from './collectors/subagent-terminal.js'
import { normalizeConfig } from './config.js'
import { ReviewGateController } from './gate.js'
import { registerTaskVizRoutes } from './http-routes.js'
import { registerPromptSection } from './prompt.js'
import { TaskVizStore } from './store.js'
import { registerTaskVizTools } from './tools.js'

export const PLUGIN_NAME = 'dsh-plugin-task-viz'

export { DEFAULT_CONFIG, normalizeConfig } from './config.js'
export { HybridDiffEngine, createUnifiedDiff } from './collectors/diff-engine.js'
export { deriveFallbackFocus } from './collectors/focus-fallback.js'
export { normalizeStepStatus } from './step-utils.js'
export { installLifecycleCollectors } from './collectors/subagent-terminal.js'
export { ReviewGateController } from './gate.js'
export { registerTaskVizRoutes } from './http-routes.js'
export { TaskVizStore, sanitizeArtifactName, sanitizeSessionId } from './store.js'
export { registerTaskVizTools } from './tools.js'

export function createTaskVizApply(deps: { defineTool: DshDefineTool }) {
  return function apply(ctx: DshHostContext, rawConfig?: TaskVizConfig): void {
    const config = normalizeConfig(rawConfig)
    const store = new TaskVizStore(config)
    const diffEngine = new HybridDiffEngine(store, config)
    const gate = new ReviewGateController(store, config.headlessReviewPolicy)

    let webRoutesMounted = false
    const cli = createCliDegrader(store, {
      isInteractiveUiAvailable: () => webRoutesMounted,
    })

    ctx.provide?.('taskViz', { store, gate, diffEngine, config })

    registerPromptSection(ctx, config, gate)
    registerTaskVizTools({
      ctx,
      defineTool: deps.defineTool,
      config,
      store,
      gate,
      isInteractiveUiAvailable: () => webRoutesMounted,
      ...(cli.cliPrompt ? { cliPrompt: cli.cliPrompt } : {}),
    })
    installLifecycleCollectors(ctx, store, diffEngine)

    // Mount HTTP & WebSocket routes only when webServer + connection + connection.authentication exist
    // (absent in CLI/Headless profiles — avoids hanging plugin boot).
    if (typeof ctx.inject === 'function') {
      const handle = ctx.inject(['webServer', 'connection', 'connection.authentication'], (scoped) => {
        const admitted = (verdict: unknown): boolean =>
          !(verdict !== null && typeof verdict === 'object' && 'rejection' in verdict)

        const conn = scoped.connection
        const admitFn =
          conn && typeof conn.admit === 'function'
            ? (req: DshHttpRequest): boolean => admitted(conn.admit.call(conn, req))
            : undefined

        const fence = (req: DshHttpRequest): boolean => {
          if (admitFn) return admitFn(req)
          throw new TypeError('connection admission requires the injected authentication provider')
        }

        const disposeRoutes = registerTaskVizRoutes({
          ctx: scoped,
          fence,
          store,
          gate,
          diffEngine,
        })
        webRoutesMounted = true

        return () => {
          webRoutesMounted = false
          disposeRoutes()
        }
      })

      ctx.effect(() => () => {
        void handle.dispose()
      }, 'dsh-plugin-task-viz: web server handle')
    }

    ctx.effect(
      () => async () => {
        cli.dispose()
        diffEngine.dispose()
        gate.dispose()
        await store.dispose()
      },
      'dsh-plugin-task-viz: runtime cleanup',
    )
  }
}
