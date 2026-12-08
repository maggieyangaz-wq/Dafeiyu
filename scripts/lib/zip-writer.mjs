// 极简 ZIP 写入器（无第三方依赖）：用于生成 Windows 更新包与测试用的伪造包。
// 只支持小于 4GB 的文件，足够安装包使用。
import { createWriteStream } from 'node:fs'
import { once } from 'node:events'
import { crc32, deflateRawSync } from 'node:zlib'

const dosTime = (date) => {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { time, day }
}

/**
 * @param {string} target 输出 ZIP 路径
 * @param {{ name: string, data: Buffer, store?: boolean }[]} files
 */
export const writeZip = async (target, files, date = new Date()) => {
  const out = createWriteStream(target)
  const { time, day } = dosTime(date)
  const central = []
  let offset = 0
  const write = async (buffer) => {
    if (!out.write(buffer)) {
      await once(out, 'drain')
    }
    offset += buffer.length
  }
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const crc = crc32(file.data) >>> 0
    const compressed = file.store ? file.data : deflateRawSync(file.data, { level: 9 })
    const method = file.store ? 0 : 8
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(0x0800, 6) // UTF-8 文件名
    header.writeUInt16LE(method, 8)
    header.writeUInt16LE(time, 10)
    header.writeUInt16LE(day, 12)
    header.writeUInt32LE(crc, 14)
    header.writeUInt32LE(compressed.length, 18)
    header.writeUInt32LE(file.data.length, 22)
    header.writeUInt16LE(name.length, 26)
    header.writeUInt16LE(0, 28)
    const localOffset = offset
    await write(header)
    await write(name)
    await write(compressed)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt16LE(method, 10)
    entry.writeUInt16LE(time, 12)
    entry.writeUInt16LE(day, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(compressed.length, 20)
    entry.writeUInt32LE(file.data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(localOffset, 42)
    central.push(Buffer.concat([entry, name]))
  }
  const centralStart = offset
  for (const entry of central) {
    await write(entry)
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(central.length, 8)
  end.writeUInt16LE(central.length, 10)
  end.writeUInt32LE(offset - centralStart, 12)
  end.writeUInt32LE(centralStart, 16)
  await write(end)
  out.end()
  await once(out, 'finish')
}
