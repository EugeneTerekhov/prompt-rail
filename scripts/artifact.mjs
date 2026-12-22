// Packs the Psychoscript plugin folder (`plugin.toml`, entry and library
// modules, locales and metadata) into a ZIP archive in `artifacts/` and writes
// a SHA-256 checksum next to it.
//
// The archive is deterministic: entries are sorted by name and use a fixed
// 1980-01-01 timestamp, so the same sources and Node version produce the same
// bytes and the checksum only changes when the plugin's files change.

import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { crc32, deflateRawSync } from "node:zlib"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const relative = (file) => path.relative(root, file).split(path.sep).join("/")

function fail(message) {
  console.error(`artifact: ${message}`)
  process.exit(1)
}

async function exists(file) {
  try {
    await stat(path.join(root, file))
    return true
  } catch {
    return false
  }
}

/** Lists files under `dir`, relative to the repository root, in sorted order. */
async function listFiles(dir, filter) {
  const out = []
  const full = path.join(root, dir)
  const entries = await readdir(full, { withFileTypes: true })
  for (const entry of entries) {
    const rel = `${dir}/${entry.name}`
    if (entry.isDirectory()) out.push(...(await listFiles(rel, filter)))
    else if (entry.isFile() && filter(rel)) out.push(rel)
  }
  return out
}

const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"))

for (const required of ["plugin.toml", "init.js"]) {
  if (!(await exists(required))) fail(`${required} is missing`)
}

const folder = pkg.name.startsWith("@") ? pkg.name.slice(1).replace("/", "-") : pkg.name
const manifest = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  private: true,
  exports: { "./gui-experimental": "./plugin.toml" },
  files: pkg.files,
  repository: pkg.repository,
}

const sources = [
  ...(await listFiles("lib", (file) => file.endsWith(".js"))),
  ...(await listFiles("locales", (file) => file.endsWith(".json"))),
]

const entries = [
  {
    name: `${folder}/package.json`,
    data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
  },
  {
    name: `${folder}/plugin.toml`,
    data: await readFile(path.join(root, "plugin.toml")),
  },
  {
    name: `${folder}/init.js`,
    data: await readFile(path.join(root, "init.js")),
  },
]

for (const file of sources) {
  entries.push({ name: `${folder}/${relative(path.join(root, file))}`, data: await readFile(path.join(root, file)) })
}

if (await exists("README.md")) {
  entries.push({ name: `${folder}/README.md`, data: await readFile(path.join(root, "README.md")) })
}

if (await exists("LICENSE")) {
  entries.push({ name: `${folder}/LICENSE`, data: await readFile(path.join(root, "LICENSE")) })
}

entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

// A minimal ZIP writer: stored as a directory tree of deflated files with no
// extra fields, which every extractor (Explorer, Finder, unzip) understands.
const DOS_TIME = 0
const DOS_DATE = 0x0021 // 1980-01-01

function zip(files) {
  const local = []
  const central = []
  let offset = 0

  for (const entry of files) {
    const name = Buffer.from(entry.name, "utf8")
    const data = entry.data
    const compressed = deflateRawSync(data, { level: 9 })
    const checksum = crc32(data)

    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4) // version needed
    header.writeUInt16LE(0x0800, 6) // UTF-8 names
    header.writeUInt16LE(8, 8) // deflate
    header.writeUInt16LE(DOS_TIME, 10)
    header.writeUInt16LE(DOS_DATE, 12)
    header.writeUInt32LE(checksum, 14)
    header.writeUInt32LE(compressed.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(name.length, 26)
    header.writeUInt16LE(0, 28)

    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE((3 << 8) | 20, 4) // made by Unix, spec 2.0
    record.writeUInt16LE(20, 6)
    record.writeUInt16LE(0x0800, 8)
    record.writeUInt16LE(8, 10)
    record.writeUInt16LE(DOS_TIME, 12)
    record.writeUInt16LE(DOS_DATE, 14)
    record.writeUInt32LE(checksum, 16)
    record.writeUInt32LE(compressed.length, 20)
    record.writeUInt32LE(data.length, 24)
    record.writeUInt16LE(name.length, 28)
    record.writeUInt16LE(0, 30) // extra length
    record.writeUInt16LE(0, 32) // comment length
    record.writeUInt16LE(0, 34) // disk
    record.writeUInt16LE(0, 36) // internal attributes
    record.writeUInt32LE((0o100644 << 16) >>> 0, 38) // external attributes: regular file
    record.writeUInt32LE(offset, 42)

    local.push(header, name, compressed)
    central.push(record, name)
    offset += header.length + name.length + compressed.length
  }

  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...local, directory, end])
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} kB`
}

const outDir = path.join(root, "artifacts")
const archive = path.join(outDir, `${pkg.name.replace(/^@[^/]+\//, "")}-${pkg.version}.zip`)

await mkdir(outDir, { recursive: true })

const bytes = zip(entries)
const checksum = createHash("sha256").update(bytes).digest("hex")

await writeFile(archive, bytes)
await writeFile(`${archive}.sha256`, `${checksum}  ${path.basename(archive)}\n`)

console.log(`artifact: ${pkg.name} ${pkg.version}`)
console.log(`  ${relative(archive)} (${formatSize(bytes.length)})`)
for (const entry of entries) console.log(`  + ${entry.name}`)
console.log(`  sha256 ${checksum}`)
