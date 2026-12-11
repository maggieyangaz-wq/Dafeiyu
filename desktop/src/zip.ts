import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join, normalize, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'

type ZipFile = yauzl.ZipFile
type Entry = yauzl.Entry

export const openZip = (path: string) =>
  new Promise<ZipFile>((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (error, zip) => {
      if (error || !zip) {
        reject(error ?? new Error('cannot open zip'))
      } else {
        resolve(zip)
      }
    })
  })

export const listEntries = (zip: ZipFile) =>
  new Promise<Entry[]>((resolve, reject) => {
    const entries: Entry[] = []
    zip.on('entry', (entry: Entry) => {
      entries.push(entry)
      zip.readEntry()
    })
    zip.once('end', () => resolve(entries))
    zip.once('error', reject)
    zip.readEntry()
  })

const openStream = (zip: ZipFile, entry: Entry) =>
  new Promise<NodeJS.ReadableStream>((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        reject(error ?? new Error('cannot read entry'))
      } else {
        resolve(stream)
      }
    })
  })

export const readEntryBytes = async (zip: ZipFile, entry: Entry, limit = 1024 * 1024) => {
  const stream = await openStream(zip, entry)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    size += (chunk as Buffer).length
    if (size > limit) {
      throw new Error('entry too large')
    }
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

export const readEntryText = async (zip: ZipFile, entry: Entry, limit = 1024 * 1024) =>
  (await readEntryBytes(zip, entry, limit)).toString('utf8')

export const hashEntry = async (zip: ZipFile, entry: Entry) => {
  const hash = createHash('sha256')
  for await (const chunk of await openStream(zip, entry)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

export const extractEntry = async (zip: ZipFile, entry: Entry, target: string) => {
  await mkdir(dirname(target), { recursive: true })
  await pipeline(await openStream(zip, entry), createWriteStream(target))
}

/** 解压整个 ZIP；stripRoot 去掉统一的顶层目录（Node.js 官方压缩包） */
export const extractAll = async (
  path: string,
  target: string,
  stripRoot: boolean,
  onProgress?: (done: number, total: number) => void
) => {
  const zip = await openZip(path)
  try {
    const entries = await listEntries(zip)
    let done = 0
    for (const entry of entries) {
      let name = entry.fileName.replace(/\\/g, '/')
      if (stripRoot) {
        name = name.split('/').slice(1).join('/')
      }
      done++
      if (!name || name.endsWith('/')) {
        continue
      }
      const destination = normalize(join(target, name))
      if (!destination.startsWith(normalize(target) + sep)) {
        throw new Error(`unsafe zip entry ${entry.fileName}`)
      }
      await extractEntry(zip, entry, destination)
      if (done % 200 === 0) {
        onProgress?.(done, entries.length)
      }
    }
    onProgress?.(entries.length, entries.length)
  } finally {
    zip.close()
  }
}
