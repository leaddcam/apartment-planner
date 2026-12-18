import { connectStorage } from './storage.js'

// Load the saved plan from disk before the app draws anything.
await connectStorage()
await import('./app.js')
