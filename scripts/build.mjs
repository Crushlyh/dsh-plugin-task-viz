import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const root = resolve(import.meta.dirname, '..')
const libDir = resolve(root, 'lib')
const pkgName = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).name

rmSync(libDir, { recursive: true, force: true })
mkdirSync(libDir, { recursive: true })

await Promise.all([
  build({
    entryPoints: [resolve(root, 'src/index.ts')],
    outfile: resolve(libDir, 'index.js'),
    platform: 'node',
    format: 'esm',
    target: 'node22',
    bundle: true,
    sourcemap: true,
    external: ['@deepseek-ai/*', 'ws', 'diff'],
  }),
  build({
    entryPoints: [resolve(root, 'src/runtime/plugin.ts')],
    outfile: resolve(libDir, 'runtime.js'),
    platform: 'node',
    format: 'esm',
    target: 'node22',
    bundle: true,
    sourcemap: true,
    external: ['@deepseek-ai/*', 'ws', 'diff'],
  }),
  // DSH client module system: the bundle must self-register through
  // window.__ModuleLoader__.load({ id: <package name>, factory: (require) => exports }).
  // Externals (react, react/jsx-runtime, react-dom, @deepseek-ai/*) resolve via the
  // factory's `require`, which the host module table provides.
  build({
    entryPoints: [resolve(root, 'src/client/index.ts')],
    outfile: resolve(libDir, 'client.js'),
    platform: 'browser',
    minify: true,
    format: 'cjs',
    target: 'es2022',
    jsx: 'automatic',
    bundle: true,
    sourcemap: false,
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', '@deepseek-ai/*'],
    banner: {
      js: `window.__ModuleLoader__.load({\n\tid: ${JSON.stringify(pkgName)},\n\tfactory: (require) => {\n\t\tvar module = { exports: {} };\n\t\tvar exports = module.exports;`,
    },
    footer: {
      js: '\t\treturn module.exports;\n\t}\n});',
    },
  }),
])

const tscScript = resolve(root, 'node_modules/typescript/bin/tsc')

execFileSync(process.execPath, [tscScript, '--emitDeclarationOnly'], {
  cwd: root,
  stdio: 'inherit',
})

console.log('Built dsh-plugin-task-viz -> lib/')
