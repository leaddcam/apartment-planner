import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'

// Keeps the plan in files on this computer, so clearing browser data or changing
// browser can't lose it. The app's own dev and preview servers provide this.

export const SAVED_KEYS = ['plan', 'ui', 'images']

const ADDRESS = '/api/saved'
const MAX_BACKUPS = 30

// The plan changes on every drag, so it gets one backup an hour. The others get
// one a day.
const BACKED_UP_HOURLY = new Set(['plan'])

function errorCode(error) {
  return error?.code
}

export async function readSaved(directory) {
  const saved = {}
  for (const key of SAVED_KEYS) {
    try {
      // A damaged file throws here, because treating it as empty could overwrite it.
      saved[key] = JSON.parse(await readFile(path.join(directory, `${key}.json`), 'utf8'))
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error
    }
  }
  return saved
}

async function backUp(directory, key, now) {
  const folder = path.join(directory, 'backups')
  await mkdir(folder, { recursive: true })
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  const name = `${key}-${BACKED_UP_HOURLY.has(key) ? stamp.slice(0, 13) : stamp.slice(0, 10)}.json`
  try {
    await copyFile(path.join(directory, `${key}.json`), path.join(folder, name), constants.COPYFILE_EXCL)
  } catch (error) {
    // No file yet means nothing to back up, and this hour's or day's may already exist.
    if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'EEXIST') throw error
  }
  const copies = (await readdir(folder)).filter((file) => file.startsWith(`${key}-`)).sort()
  for (const old of copies.slice(0, -MAX_BACKUPS)) await rm(path.join(folder, old))
}

// Writes to a temporary file first, so a crash mid-write can't damage the real one.
export async function writeSaved(directory, key, body, now = new Date()) {
  JSON.parse(body)
  await mkdir(directory, { recursive: true })
  await backUp(directory, key, now)

  const target = path.join(directory, `${key}.json`)
  const temporary = `${target}.${randomUUID()}.tmp`
  const file = await open(temporary, 'w')
  try {
    await file.writeFile(body)
    await file.sync()
  } finally {
    await file.close()
  }
  try {
    await rename(temporary, target)
  } catch {
    // Windows refuses to rename over a file another program has open.
    await copyFile(temporary, target)
    await rm(temporary)
  }
}

// Only pages from this app, on this computer, may read or change the files.
function isFromThisApp(request) {
  const host = (request.headers.host ?? '').replace(/:\d+$/, '')
  const site = request.headers['sec-fetch-site']
  return ['localhost', '127.0.0.1', '[::1]'].includes(host) && (site === undefined || site === 'same-origin')
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

async function handle(directory, request, response) {
  const key = (request.url ?? '').split('?')[0].replace(/^\//, '')
  if (!isFromThisApp(request)) {
    response.statusCode = 403
  } else if (request.method === 'GET' && key === '') {
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify(await readSaved(directory)))
    return
  } else if (request.method === 'PUT' && SAVED_KEYS.includes(key)) {
    await writeSaved(directory, key, await readBody(request))
    response.statusCode = 204
  } else {
    response.statusCode = 404
  }
  response.end()
}

export function savedDataPlugin() {
  const middleware = (root) => {
    const directory = process.env.APARTMENT_PLANNER_DATA ?? path.join(root, 'saved-data')
    return (request, response) => {
      handle(directory, request, response).catch((error) => {
        console.error('Could not read or write saved data:', error)
        response.statusCode = 500
        response.end()
      })
    }
  }
  return {
    name: 'saved-data',
    configureServer(server) {
      server.middlewares.use(ADDRESS, middleware(server.config.root))
    },
    configurePreviewServer(server) {
      server.middlewares.use(ADDRESS, middleware(server.config.root))
    },
  }
}
