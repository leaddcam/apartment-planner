import { defineConfig } from 'vite'
import { savedDataPlugin } from './server/savedData.js'

// npm run build:pages makes the GitHub Pages version (mode "pages"): served from
// /apartment-planner/ and saving only in the browser. Everything else is unchanged.
export default defineConfig(({ mode }) => ({
  plugins: [savedDataPlugin()],
  server: { watch: { ignored: ['**/saved-data/**'] } },
  build: { target: 'es2022' },
  base: mode === 'pages' ? '/apartment-planner/' : '/',
}))
