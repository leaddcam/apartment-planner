import { defineConfig } from 'vite'
import { savedDataPlugin } from './server/savedData.js'

export default defineConfig({
  plugins: [savedDataPlugin()],
  server: { watch: { ignored: ['**/saved-data/**'] } },
  build: { target: 'es2022' },
})
