// The plan lives in files on this computer (saved-data/), reached through the
// app's own server (server/savedData.js). The browser keeps a copy too, written
// straight away, which covers the moment before a change reaches the disk and
// any time the disk can't be reached.
//
// The GitHub Pages version (built with --mode pages) has no server, so there the
// browser's copy is the only one, photos included.

const PREFIX = 'apartment-planner.'
const KEYS = ['plan', 'ui', 'images']
const ADDRESS = '/api/saved'
export const hosted = import.meta.env.MODE === 'pages'
const SAVE_DELAY_MS = 300
const RETRY_MS = 5000

// Keys changed in the browser that haven't reached the disk yet.
const UNSYNCED_FLAG = `${PREFIX}unsynced`

let memory = {}
let ready = false
let connected = false
let problem = false
let sending = false
let timer
const onDisk = new Map()
const waiting = new Map()
const listeners = new Set()
// Keys the browser refused to store (hosted version only), usually because it's full.
const refused = new Set()

function setProblem(next) {
  if (problem === next) return
  problem = next
  for (const listener of listeners) listener(next)
}

function readBrowser(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

// Returns false when the browser won't store it, usually because it's full.
function writeBrowser(key, value) {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

// Photos stay out of the browser when there is a disk. Its store is small, and
// filling it would stop the plan being copied there.
function copyToBrowser(key, text) {
  return (hosted || key !== 'images') && writeBrowser(PREFIX + key, text)
}

function readBrowserCopy() {
  const copy = {}
  for (const key of KEYS) {
    try {
      const raw = readBrowser(PREFIX + key)
      if (raw !== null) copy[key] = JSON.parse(raw)
    } catch {
      // A damaged browser copy is no use, and the disk has the real data.
    }
  }
  return copy
}

function unsyncedKeys() {
  try {
    return JSON.parse(readBrowser(UNSYNCED_FLAG) ?? '[]')
  } catch {
    return []
  }
}

function markUnsynced(key, unsynced) {
  const others = unsyncedKeys().filter((candidate) => candidate !== key)
  writeBrowser(UNSYNCED_FLAG, JSON.stringify(unsynced ? [...others, key] : others))
}

function schedule(delay) {
  clearTimeout(timer)
  timer = setTimeout(send, delay)
}

async function send() {
  if (sending) return
  sending = true
  for (const [key, text] of [...waiting]) {
    try {
      const response = await fetch(`${ADDRESS}/${key}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: text,
      })
      if (!response.ok) throw new Error(`Saving ${key} failed`)
      onDisk.set(key, text)
      if (waiting.get(key) === text) {
        waiting.delete(key)
        markUnsynced(key, false)
      }
      setProblem(false)
    } catch {
      setProblem(true)
      break
    }
  }
  sending = false
  if (waiting.size > 0) schedule(problem ? RETRY_MS : SAVE_DELAY_MS)
}

// Loads everything before the app starts. If the files can't be read, nothing is
// written to them, so a damaged file is never replaced by this browser's copy.
export async function connectStorage() {
  const browser = readBrowserCopy()
  if (hosted) {
    memory = browser
    ready = true
    return
  }
  try {
    const response = await fetch(ADDRESS)
    if (!response.ok) throw new Error('Reading saved data failed')
    const disk = await response.json()
    // The disk wins, except for changes this browser made while it couldn't reach it.
    const merged = { ...disk }
    for (const key of KEYS) if (!(key in disk) && key in browser) merged[key] = browser[key]
    for (const key of unsyncedKeys()) if (key in browser) merged[key] = browser[key]
    memory = merged
    connected = true
    for (const key of KEYS) {
      const text = JSON.stringify(merged[key])
      if (text === undefined) continue
      copyToBrowser(key, text)
      if (text === JSON.stringify(disk[key])) onDisk.set(key, text)
      else waiting.set(key, text)
    }
    ready = true
    if (waiting.size > 0) void send()
  } catch {
    memory = browser
    ready = true
    setProblem(true)
  }
}

export function load(key, fallback) {
  const value = memory[key]
  return value === undefined ? fallback : value
}

// Does nothing until the real data has loaded, so a page that hasn't got it yet
// can never save its empty starting state over the plan.
export function save(key, value) {
  if (!ready) return
  memory[key] = value
  const text = JSON.stringify(value)
  if (hosted) {
    if (copyToBrowser(key, text)) refused.delete(key)
    else refused.add(key)
    setProblem(refused.size > 0)
    return
  }
  if (onDisk.get(key) === text && !waiting.has(key)) return
  if (copyToBrowser(key, text)) markUnsynced(key, true)
  if (!connected) return
  waiting.set(key, text)
  schedule(SAVE_DELAY_MS)
}

// Calls back now and whenever saving starts or stops failing.
export function watchSaveProblem(listener) {
  listeners.add(listener)
  listener(problem)
  return () => listeners.delete(listener)
}
