import { defineConfig } from 'vite'
import { savedDataPlugin } from './server/savedData.js'

// npm run build:pages makes the GitHub Pages version (mode "pages"): served from
// /apartment-planner/ and saving only in the browser. Everything else is unchanged.
export default defineConfig(({ mode }) => ({
  plugins: [savedDataPlugin()],
  server: { watch: { ignored: ['**/saved-data/**'] } },
  // three.js is loaded only when 3D opens; bundling it at startup keeps an open page
  // from asking for an outdated copy ("504 Outdated Optimize Dep").
  optimizeDeps: { include: ['three'] },
  build: { target: 'es2022' },
  base: mode === 'pages' ? '/apartment-planner/' : '/',
}))
