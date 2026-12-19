/**
 * TS → MP4 转封装（流式，输出 fMP4：ftyp + moov 初始化段 + 每分片 moof/mdat）。
 *
 * 为什么自己写：现行 mux.js 的 Transmuxer 不支持 HEVC（实测 4K-HEVC TS 只出
 * 音频、视频静默丢失），hls.js 的转封装器不对外导出。片源 TS 只有两种主流
 * 编码组合要支持：H.264/HEVC 视频（Annex B NAL → AVCC/HVCC 长度前缀）+
 * AAC（ADTS → 裸 AAC + AudioSpecificConfig）；其他编码在第一个分片就明确
 * 拒绝（抛错），由上层退回 .ts 原样存，不假装转成功。
 *
 * 接口与既有注入工厂一致：{ push(bytes) -> Uint8Array|null, flush() -> Uint8Array }
 * push 按 TS 分片喂入、返回该分片对应的 fMP4 字节（攒不满一个 AU 时返回 null）。
 */

const KNOW_VIDEO = new Map([[0x1b, 'avc'], [0x24, 'hevc']])

function concatParts(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let off = 0
  for (const p of parts) { out.set(p, off); off += p.length }
  return out
}

function u32be(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, false); return b }
function u64be(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), false); return b }
function u16be(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v & 0xffff, false); return b }
function i32be(v) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v | 0, false); return b }
function u8v(v) { return new Uint8Array([v & 0xff]) }

function box(type, ...parts) {
  const body = concatParts(parts)
  const head = new Uint8Array(8)
  head.set(u32be(body.length + 8), 0)
  head.set(new TextEncoder().encode(type), 4)
  return concatParts([head, body])
}
function fullBox(type, version, flags, ...parts) {
  const head = new Uint8Array(4)
  head[0] = version & 0xff
  head[1] = (flags >> 16) & 0xff; head[2] = (flags >> 8) & 0xff; head[3] = flags & 0xff
  return box(type, head, ...parts)
}

// ---------- bit reader（SPS 解析） ----------

function removeEmulationPrevention(nal) {
  const out = []
  let zeros = 0
  for (let i = 0; i < nal.length; i++) {
    if (zeros >= 2 && nal[i] === 3) { zeros = 0; continue }
    out.push(nal[i])
    zeros = nal[i] === 0 ? zeros + 1 : 0
  }
  return Uint8Array.from(out)
}

class BitReader {
  constructor(bytes) { this.b = bytes; this.pos = 0 }
  u(n) {
    let v = 0
    for (let i = 0; i < n; i++) {
      const byte = this.b[this.pos >> 3]
      if (byte === undefined) throw new Error('sps truncated')
      v = (v << 1) | ((byte >> (7 - (this.pos & 7))) & 1)
      this.pos++
    }
    return v >>> 0
  }
  ue() {
    let zeros = 0
    for (;;) {
      if (this.u(1)) break
      zeros++
      if (zeros > 31) throw new Error('bad exp-golomb')
    }
    return zeros === 0 ? 0 : (1 << zeros) - 1 + this.u(zeros)
  }
  se() { const c = this.ue(); return (c % 2 === 0) ? -(c / 2) : (c + 1) / 2 }
}

function parseAvcSps(nal) {
  const r = new BitReader(removeEmulationPrevention(nal.slice(1)))
  const profile = r.u(8); r.u(8); const level = r.u(8); r.ue()
  // chroma_format_idc 等字段只在高档 profile（100/110/122/244/44/83/86/118/128/138/139/134）
  // 的 SPS 里才有；Baseline/Main 等没有这段，旧解析无条件读它会把后面字段全读错位
  //（320x180 Baseline 读出 16x16）。非高档按规范 chroma_format_idc=1（4:2:0）。
  let chroma = 1
  let separateColourPlane = false
  const highProfiles = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134])
  if (highProfiles.has(profile)) {
    chroma = r.ue()
    if (chroma === 3) separateColourPlane = !!r.u(1)
    r.ue(); r.ue(); r.u(1)
    if (r.u(1)) {
      const count = chroma !== 3 ? 8 : 12
      const sizes = [16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 64, 64]
      for (let i = 0; i < count; i++) {
        if (!r.u(1)) continue
        let next = 8
        for (let j = 0; j < sizes[i]; j++) {
          if (r.u(1)) { const delta = r.se(); next = (next + delta + 256) % 256 }
        }
      }
    }
  }
  r.ue()
  const pocType = r.ue()
  if (pocType === 0) r.ue()
  else if (pocType === 1) { r.u(1); r.se(); r.se(); const n = r.ue(); for (let i = 0; i < n; i++) r.ue() }
  r.ue(); r.u(1)
  const widthMbs = r.ue() + 1
  const heightMap = r.ue() + 1
  const frameMbsOnly = r.u(1)
  if (!frameMbsOnly) r.u(1) // mb_adaptive_frame_field_flag
  r.u(1) // direct_8x8_inference_flag
  let cropLeft = 0; let cropRight = 0; let cropTop = 0; let cropBottom = 0
  if (r.u(1)) { cropLeft = r.ue(); cropRight = r.ue(); cropTop = r.ue(); cropBottom = r.ue() }
  // 裁剪单位（H.264 规范）：SubWidthC/SubHeightC 按 chroma_format_idc 取
  // 4:2:0=2,2、4:2:2=2,1、4:4:4/单色=1,1；cropUnitY 还要乘 (2-frame_mbs_only)。
  // 不处理裁剪：320x180（192 高的 map 单位裁掉 12）会被写成 320x192。
  const subW = chroma === 1 || chroma === 2 ? 2 : 1
  const subH = chroma === 1 ? 2 : 1
  const cropUnitX = chroma === 0 ? 1 : subW
  const cropUnitY = (chroma === 0 || separateColourPlane ? 1 : subH) * (2 - frameMbsOnly)
  const width = widthMbs * 16 - (cropLeft + cropRight) * cropUnitX
  const height = (2 - frameMbsOnly) * heightMap * 16 - (cropTop + cropBottom) * cropUnitY
  return { profile, level, width, height }
}

function readHevcProfileTierLevel(r, maxSub) {
  const space = r.u(2); const tier = r.u(1); const profile = r.u(5)
  const compat = r.u(32)
  const constraintHi = r.u(16); const constraintMid = r.u(16); const constraintLo = r.u(16)
  const level = r.u(8)
  const subProfile = []; const subLevel = []
  for (let i = 0; i < maxSub; i++) { subProfile.push(r.u(1)); subLevel.push(r.u(1)) }
  if (maxSub > 0) for (let i = maxSub; i < 8; i++) r.u(2)
  for (let i = 0; i < maxSub; i++) {
    if (subProfile[i]) { r.u(2); r.u(1); r.u(5); r.u(32); r.u(48) }
    if (subLevel[i]) r.u(8)
  }
  return { space, tier, profile, compat, constraintHi, constraintMid, constraintLo, level }
}

function parseHevcSps(nal) {
  const r = new BitReader(removeEmulationPrevention(nal.slice(2)))
  r.u(4)
  const maxSub = r.u(3); r.u(1)
  const ptl = readHevcProfileTierLevel(r, maxSub)
  r.ue()
  const chroma = r.ue()
  if (chroma === 3) r.u(1)
  const width = r.ue(); const height = r.ue()
  return { ptl, maxSub, width, height, chroma: chroma === 0 ? 0 : chroma }
}

function buildAvcc(spsNal, ppsNal, parsed) {
  return concatParts([
    u8v(1), u8v(parsed.profile), u8v(0x00), u8v(parsed.level),
    u8v(0xff), u8v(0xe1),
    u16be(spsNal.length), spsNal,
    u8v(1), u16be(ppsNal.length), ppsNal,
  ])
}

function buildHvcc(vpsNal, spsNal, ppsNal, parsed) {
  const { ptl } = parsed
  const arrays = []
  const addArray = (type, nal) => {
    if (!nal) return
    arrays.push(concatParts([u8v(0x80 | type), u16be(1), u16be(nal.length), nal]))
  }
  addArray(32, vpsNal); addArray(33, spsNal); addArray(34, ppsNal)
  return concatParts([
    u8v(1),
    u8v((ptl.space << 6) | (ptl.tier << 5) | ptl.profile),
    u32be(ptl.compat),
    u16be(ptl.constraintHi), u16be(ptl.constraintMid), u16be(ptl.constraintLo),
    u8v(ptl.level),
    u16be(0xf000),
    u8v(0xfc), u8v(0xfc | Math.min(7, parsed.chroma || 0)), u8v(0xf8), u8v(0xf8),
    u16be(0),
    u8v(((Math.min(7, parsed.maxSub) & 0x7) << 3) | 0x04 | 3),
    u8v(arrays.length),
    ...arrays,
  ])
}

function audioSpecificConfig(objectType, sfIndex, sampleRate, channels) {
  const bits = []
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1) }
  put(objectType, 5); put(sfIndex, 4)
  if (sfIndex === 15) put(sampleRate, 24)
  put(channels, 4)
  const out = new Uint8Array(Math.ceil(bits.length / 8))
  bits.forEach((bit, i) => { if (bit) out[i >> 3] |= 1 << (7 - (i & 7)) })
  return out
}

const SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]

// ---------- MP4 boxes ----------

function ftypBox() {
  return box('ftyp', new TextEncoder().encode('isom'), u32be(0x200), new TextEncoder().encode('isomiso6mp41dash'))
}

function videoSampleEntry(kind, parsed, codecConfig) {
  const name = new Uint8Array(32)
  const entry = concatParts([
    new Uint8Array(6), u16be(kind === 'avc' ? 1 : 1),
    new Uint8Array(16),
    u16be(parsed.width), u16be(parsed.height),
    u32be(0x00480000), u32be(0x00480000),
    u32be(0), u16be(1),
    name,
    u16be(0x18), new Uint8Array([0xff, 0xff]),
  ])
  return box(kind === 'avc' ? 'avc1' : 'hvc1', entry, box(kind === 'avc' ? 'avcC' : 'hvcC', codecConfig))
}

// MPEG-4 描述符：tag + 变长长度（每字节高位为续接位，标准写成 0x80 0x80 0x80 len）+ payload。
// 长度必须按 payload 实际字节数算；旧写法 u8v(0x80, 0x80, 0x80, len) 因 u8v 只取第一个参数
// 把长度字节全丢了，解析器读到的长度和内容对不上（所有声道都受影响）。
function mp4Descriptor(tag, payload) {
  return concatParts([u8v(tag), u8v(0x80), u8v(0x80), u8v(0x80), u8v(payload.length), payload])
}

function audioSampleEntry({ sampleRate, channels, asc }) {
  const decSpecific = mp4Descriptor(0x05, asc)
  const decoderConfig = mp4Descriptor(0x04, concatParts([
    u8v(0x40), u8v(0x15),
    new Uint8Array([0, 0, 0]), u32be(0), u32be(0),
    decSpecific,
  ]))
  const slConfig = mp4Descriptor(0x06, u8v(0x02))
  const esdsInner = mp4Descriptor(0x03, concatParts([
    u16be(0), u8v(0x00),
    decoderConfig,
    slConfig,
  ]))
  const entry = concatParts([
    new Uint8Array(6), u16be(1),
    new Uint8Array(8),
    u16be(Math.max(1, channels || 2)), u16be(16), u16be(0), u16be(0),
    u32be(sampleRate << 16),
    fullBox('esds', 0, 0, esdsInner),
  ])
  return box('mp4a', entry)
}

function trackTimingBoxes(trackId, timescale) {
  return [
    fullBox('mfhd', 0, 0, u32be(0)), // seq num placeholder replaced per fragment via clone below
  ]
}

function initTrack({ trackId, kind, timescale, sampleEntry, width = 0, height = 0, isAudio }) {
  const mvhdTimescale = 90000
  const tkhd = fullBox('tkhd', 0, 7,
    u32be(0), u32be(0), u32be(trackId), u32be(0), u32be(0),
    new Uint8Array(8),
    u16be(0), u16be(isAudio ? 0x0100 : 0), u16be(0), u16be(0),
    u32be(0x00010000), u32be(0), u32be(0),
    u32be(0), u32be(0x00010000), u32be(0),
    u32be(0), u32be(0), u32be(0x40000000),
    u32be(width << 16), u32be(height << 16),
  )
  const mdhd = fullBox('mdhd', 0, 0,
    u32be(0), u32be(0), u32be(timescale), u32be(0), u16be(0x55c4), u16be(0),
  )
  const hdlr = fullBox('hdlr', 0, 0,
    u32be(0), new TextEncoder().encode(isAudio ? 'soun' : 'vide'),
    new Uint8Array(12),
    new TextEncoder().encode(isAudio ? 'SoundHandler\0' : 'VideoHandler\0'),
  )
  const mediaHeader = isAudio
    ? fullBox('smhd', 0, 0, u16be(0), u16be(0))
    : fullBox('vmhd', 0, 1, u16be(0), u16be(0), u16be(0), u16be(0))
  const dinf = box('dinf', fullBox('dref', 0, 0, u32be(1), fullBox('url ', 0, 1)))
  const stbl = box('stbl',
    fullBox('stsd', 0, 0, u32be(1), sampleEntry),
    fullBox('stts', 0, 0, u32be(0)),
    fullBox('stsc', 0, 0, u32be(0)),
    fullBox('stsz', 0, 0, u32be(0), u32be(0)),
    fullBox('stco', 0, 0, u32be(0)),
  )
  const minf = box('minf', mediaHeader, dinf, stbl)
  const mdia = box('mdia', mdhd, hdlr, minf)
  return { tkhd, mdia, mvhdTimescale }
}

function buildInitSegment({ video, audio }) {
  const tracks = []
  if (video) tracks.push({ id: 1, ...initTrack({ trackId: 1, timescale: 90000, sampleEntry: videoSampleEntry(video.kind, video.parsed, video.codecConfig), width: video.parsed.width, height: video.parsed.height, isAudio: false }) })
  if (audio) tracks.push({ id: video ? 2 : 1, ...initTrack({ trackId: video ? 2 : 1, timescale: audio.sampleRate, sampleEntry: audioSampleEntry(audio), isAudio: true }) })
  const mvhd = fullBox('mvhd', 0, 0,
    u32be(0), u32be(0), u32be(90000), u32be(0),
    u32be(0x00010000), u16be(0x0100), u16be(0),
    new Uint8Array(8),
    u32be(0x00010000), u32be(0), u32be(0),
    u32be(0), u32be(0x00010000), u32be(0),
    u32be(0), u32be(0), u32be(0x40000000),
    new Uint8Array(24), u32be(tracks.length + 1),
  )
  const trexOf = (id) => fullBox('trex', 0, 0, u32be(id), u32be(1), u32be(0), u32be(0), u32be(0))
  const mvex = box('mvex', fullBox('mehd', 0, 0, u32be(0)), ...tracks.map((t) => trexOf(t.id)))
  const moov = box('moov', mvhd, ...tracks.flatMap((t) => [box('trak', t.tkhd, t.mdia)]), mvex)
  return concatParts([ftypBox(), moov])
}

function buildFragment({ trackId, seq, baseDecodeTime, samples, withCto }) {
  // samples: [{dts, dur, data, cto, key}]
  let mdatSize = 8
  for (const s of samples) mdatSize += s.data.length
  const useLarge = mdatSize >= 0xffffffff
  const trunSampleParts = []
  for (const s of samples) {
    trunSampleParts.push(u32be(s.dur), u32be(s.data.length), u32be(s.key ? 0x02000000 : 0x01010000))
    if (withCto) trunSampleParts.push(i32be(s.cto))
  }
  const buildMoof = (dataOffset) => {
    const tfhd = fullBox('tfhd', 0, 0x020000, u32be(trackId))
    const tfdt = fullBox('tfdt', 1, 0, u64be(baseDecodeTime))
    const trunFlags = 0x000001 | 0x000100 | 0x000200 | 0x000400 | (withCto ? 0x000800 : 0)
    const trun = fullBox('trun', withCto ? 1 : 0, trunFlags,
      u32be(samples.length), i32be(dataOffset), ...trunSampleParts)
    const traf = box('traf', tfhd, tfdt, trun)
    const mfhd = fullBox('mfhd', 0, 0, u32be(seq))
    return box('moof', mfhd, traf)
  }
  let moof = buildMoof(0)
  const dataOffset = moof.length + (useLarge ? 16 : 8)
  moof = buildMoof(dataOffset)
  let mdatHead
  if (useLarge) {
    mdatHead = concatParts([u32be(1), new TextEncoder().encode('mdat'), u64be(mdatSize)])
  } else {
    mdatHead = concatParts([u32be(mdatSize), new TextEncoder().encode('mdat')])
  }
  return concatParts([moof, mdatHead, ...samples.map((s) => s.data)])
}

// ---------- TS parsing ----------

function parsePtsBytes(b, off) {
  return (((b[off] >> 1) & 0x07) << 30) | (b[off + 1] << 22) | (((b[off + 2] >> 1) & 0x7f) << 15) | (b[off + 3] << 7) | ((b[off + 4] >> 1) & 0x7f)
}

function splitNals(payload) {
  const nals = []
  let start = -1
  let startLen = 0
  const findFrom = (i) => {
    for (let j = i; j + 3 < payload.length; j++) {
      if (payload[j] === 0 && payload[j + 1] === 0 && payload[j + 2] === 1) return { at: j, len: 3 }
      if (payload[j] === 0 && payload[j + 1] === 0 && payload[j + 2] === 0 && payload[j + 3] === 1) return { at: j, len: 4 }
    }
    return null
  }
  let cur = findFrom(0)
  while (cur) {
    if (start >= 0) nals.push(payload.slice(start, cur.at))
    start = cur.at + cur.len
    startLen = cur.len
    cur = findFrom(start)
  }
  if (start >= 0) nals.push(payload.slice(start))
  void startLen
  return nals.filter((n) => n.length > 0)
}

function nalType(nal, kind) {
  if (!nal.length) return -1
  return kind === 'avc' ? (nal[0] & 0x1f) : ((nal[0] >> 1) & 0x3f)
}

// 由 PES 载荷切出 AU 样本（Annex B → 长度前缀），顺带回收 SPS/PPS/VPS。
function pesToSamples(payload, kind, state) {
  const nals = splitNals(payload)
  const samples = []
  let current = null
  const flushAu = () => { if (current && current.parts.length) samples.push(current); current = null }
  for (const nal of nals) {
    const type = nalType(nal, kind)
    const isAud = kind === 'avc' ? type === 9 : type === 35
    if (isAud) flushAu()
    if (kind === 'avc' && type === 7) state.sps = nal
    else if (kind === 'avc' && type === 8) state.pps = nal
    else if (kind === 'hevc' && type === 32) state.vps = nal
    else if (kind === 'hevc' && type === 33) state.sps = nal
    else if (kind === 'hevc' && type === 34) state.pps = nal
    const isParam = (kind === 'avc' && (type === 7 || type === 8 || type === 9))
      || (kind === 'hevc' && (type === 32 || type === 33 || type === 34 || type === 35))
    if (isParam) continue
    if (!current) current = { parts: [], key: false }
    current.parts.push(concatParts([u32be(nal.length), nal]))
    const isKeyNal = kind === 'avc' ? type === 5 : (type >= 16 && type <= 21)
    if (isKeyNal) current.key = true
  }
  flushAu()
  return samples.map((s) => ({ data: concatParts(s.parts), key: s.key }))
}

function parseAdtsFrames(payload) {
  const frames = []
  let off = 0
  while (off + 7 <= payload.length) {
    if (payload[off] !== 0xff || (payload[off + 1] & 0xf0) !== 0xf0) break
    const protectionAbsent = payload[off + 1] & 1
    const profile = (payload[off + 2] >> 6) & 3
    const sfIndex = (payload[off + 2] >> 2) & 0xf
    const channels = ((payload[off + 2] & 1) << 2) | ((payload[off + 3] >> 6) & 3)
    const frameLen = ((payload[off + 3] & 3) << 11) | (payload[off + 4] << 3) | ((payload[off + 5] >> 5) & 7)
    const headerLen = protectionAbsent ? 7 : 9
    if (frameLen <= headerLen || off + frameLen > payload.length) break
    frames.push({ profile, sfIndex, channels, data: payload.slice(off + headerLen, off + frameLen) })
    off += frameLen
  }
  return frames
}

export class UnsupportedTsError extends Error {}

export function createTsToMp4Transmuxer() {
  let leftover = new Uint8Array(0)
  let decided = false
  let pmtPid = null
  const streams = new Map() // pid -> {type:'avc'|'hevc'|'aac', kind}
  let videoKind = null
  let audioPid = null
  const pesBuffers = new Map() // pid -> {pts,dts,parts}
  const state = { sps: null, pps: null, vps: null }
  let parsedVideo = null
  let audioParams = null
  let initBytes = null
  let base90 = null
  let seq = 0
  const pendingVideo = [] // {dts90, pts90, data, key}
  const pendingAudio = [] // {pts90, data}
  let firstVideoDts90 = null
  let firstAudioPts90 = null
  let unwrap = { raw: null, epoch: 0 }
  let lastVideoDuration = 3600
  let prevVideoDts = null
  let failed = false

  const unwrap90 = (raw) => {
    if (unwrap.raw !== null && raw < unwrap.raw - 0x80000000) unwrap.epoch += 0x200000000
    unwrap.raw = raw
    return unwrap.epoch + raw
  }

  const emitPes = (pid, buf) => {
    const stream = streams.get(pid)
    if (!stream || !buf.parts.length) return
    const payload = concatParts(buf.parts)
    if (stream.type === 'aac') {
      const frames = parseAdtsFrames(payload)
      frames.forEach((f, i) => {
        if (!audioParams) {
          const sampleRate = SAMPLE_RATES[f.sfIndex] || 44100
          audioParams = {
            sampleRate: f.sfIndex === 15 ? sampleRate : sampleRate,
            sfIndex: f.sfIndex,
            channels: Math.max(1, f.channels),
            asc: audioSpecificConfig(f.profile + 1, f.sfIndex, sampleRate, Math.max(1, f.channels)),
          }
        }
        const pts90 = buf.pts + Math.round((i * 1024 * 90000) / audioParams.sampleRate)
        if (firstAudioPts90 === null) firstAudioPts90 = pts90
        pendingAudio.push({ pts90, data: f.data })
      })
      return
    }
    const samples = pesToSamples(payload, stream.type, state)
    const kind = stream.type
    if (kind === 'avc' && state.sps && state.pps && !parsedVideo) {
      try { parsedVideo = { kind, parsed: parseAvcSps(state.sps), codecConfig: buildAvcc(state.sps, state.pps, parseAvcSps(state.sps)) } } catch {}
    }
    if (kind === 'hevc' && state.sps && state.pps && !parsedVideo) {
      try {
        const parsed = parseHevcSps(state.sps)
        parsedVideo = { kind, parsed, codecConfig: buildHvcc(state.vps, state.sps, state.pps, parsed) }
      } catch {}
    }
    let dts = buf.dts
    samples.forEach((s, i) => {
      if (i > 0) dts += lastVideoDuration
      const pts = i === 0 ? buf.pts : dts + (buf.pts - buf.dts)
      if (firstVideoDts90 === null) firstVideoDts90 = dts
      pendingVideo.push({ dts90: dts, pts90: pts, data: s.data, key: s.key })
    })
  }

  const parseSection = (payload) => {
    const pointer = payload[0]
    const start = 1 + pointer
    if (payload[start] !== 0x00) return // PAT
    const sectionLength = ((payload[start + 1] & 0x0f) << 8) | payload[start + 2]
    const end = Math.min(payload.length, start + 3 + sectionLength - 4)
    for (let i = start + 8; i + 4 <= end; i += 4) {
      const program = (payload[i] << 8) | payload[i + 1]
      const pid = ((payload[i + 2] & 0x1f) << 8) | payload[i + 3]
      if (program !== 0) pmtPid = pid
    }
  }

  const parsePmt = (payload) => {
    const pointer = payload[0]
    const start = 1 + pointer
    if (payload[start] !== 0x02) return
    const sectionLength = ((payload[start + 1] & 0x0f) << 8) | payload[start + 2]
    const end = Math.min(payload.length, start + 3 + sectionLength - 4)
    const programInfoLen = ((payload[start + 10] & 0x0f) << 8) | payload[start + 11]
    let i = start + 12 + programInfoLen
    while (i + 5 <= end) {
      const streamType = payload[i]
      const pid = ((payload[i + 1] & 0x1f) << 8) | payload[i + 2]
      const esInfoLen = ((payload[i + 3] & 0x0f) << 8) | payload[i + 4]
      const videoKindForPid = KNOW_VIDEO.get(streamType)
      if (videoKindForPid) { streams.set(pid, { type: videoKindForPid }); videoKind = videoKindForPid }
      else if (streamType === 0x0f) { streams.set(pid, { type: 'aac' }); audioPid = pid }
      i += 5 + esInfoLen
    }
  }

  const handlePesStart = (pid, payload) => {
    emitPes(pid, pesBuffers.get(pid) || { pts: 0, dts: 0, parts: [] })
    pesBuffers.delete(pid)
    if (!(payload[0] === 0 && payload[1] === 0 && payload[2] === 1)) return
    const headerDataLen = payload[8] || 0
    const flags = payload[7] || 0
    const ptsDtsFlag = (flags >> 6) & 3
    let pts = 0; let dts = 0
    if (ptsDtsFlag >= 1 && payload.length >= 14) pts = unwrap90(parsePtsBytes(payload, 9))
    if (ptsDtsFlag === 3 && payload.length >= 19) dts = unwrap90(parsePtsBytes(payload, 14))
    else dts = pts
    const dataStart = 9 + headerDataLen
    pesBuffers.set(pid, { pts, dts, parts: payload.length > dataStart ? [payload.slice(dataStart)] : [] })
  }

  const feedPackets = (bytes) => {
    const buf = leftover.length ? concatParts([leftover, bytes]) : bytes
    const usable = buf.length - (buf.length % 188)
    leftover = buf.slice(usable)
    for (let off = 0; off < usable; off += 188) {
      const pkt = buf.subarray(off, off + 188)
      if (pkt[0] !== 0x47) throw new UnsupportedTsError('not a TS packet')
      const pusi = (pkt[1] >> 6) & 1
      const pid = ((pkt[1] & 0x1f) << 8) | pkt[2]
      const afc = (pkt[3] >> 4) & 3
      let start = 4
      if (afc & 2) start += 1 + (pkt[4] || 0)
      if (!(afc & 1) || start >= 188) continue
      const payload = pkt.subarray(start)
      if (pid === 0) { if (pusi) parseSection(new Uint8Array(payload)); continue }
      if (pmtPid !== null && pid === pmtPid) { if (pusi) parsePmt(new Uint8Array(payload)); continue }
      if (!streams.has(pid)) continue
      if (pusi) handlePesStart(pid, new Uint8Array(payload))
      else {
        const cur = pesBuffers.get(pid)
        if (cur) cur.parts.push(new Uint8Array(payload))
      }
    }
  }

  const tryInit = () => {
    if (initBytes) return true
    const videoReady = !videoKind || parsedVideo
    const audioReady = audioPid === null || !!audioParams
    if (!videoReady || !audioReady) return false
    if (!parsedVideo && !audioParams) return false
    if (base90 === null) {
      const cands = []
      if (firstVideoDts90 !== null) cands.push(firstVideoDts90)
      if (firstAudioPts90 !== null) cands.push(firstAudioPts90)
      if (!cands.length) return false
      base90 = Math.min(...cands)
    }
    initBytes = buildInitSegment({
      video: parsedVideo, audio: audioParams,
    })
    return true
  }

  const drainFragments = (force = false) => {
    const parts = []
    if (initBytes && !drainFragments._initWritten) {
      parts.push(initBytes)
      drainFragments._initWritten = true
    }
    if (pendingVideo.length) {
      const items = pendingVideo.splice(0, pendingVideo.length)
      const samples = items.map((s, i) => {
        const dts = Math.max(0, s.dts90 - base90)
        let dur
        if (i + 1 < items.length) dur = Math.max(1, Math.max(0, items[i + 1].dts90 - base90) - dts)
        else dur = lastVideoDuration || 3600
        return { dts, dur, data: s.data, cto: Math.max(0, s.pts90 - s.dts90), key: s.key }
      })
      if (items.length > 1) lastVideoDuration = samples[samples.length - 2].dur || lastVideoDuration
      seq += 1
      parts.push(buildFragment({ trackId: 1, seq, baseDecodeTime: samples[0].dts, samples, withCto: true }))
    }
    if (pendingAudio.length && audioParams) {
      const items = pendingAudio.splice(0, pendingAudio.length)
      const rate = audioParams.sampleRate
      let prevTick = null
      const samples = items.map((s, i) => {
        let tick = Math.round(Math.max(0, (s.pts90 - base90) * rate / 90000))
        if (prevTick !== null && tick <= prevTick) tick = prevTick + 1024
        prevTick = tick
        return { dts: tick, dur: 1024, data: s.data, cto: 0, key: true }
      })
      for (let i = 0; i + 1 < samples.length; i++) {
        const d = samples[i + 1].dts - samples[i].dts
        if (d > 0) samples[i].dur = d
      }
      seq += 1
      parts.push(buildFragment({ trackId: parsedVideo ? 2 : 1, seq, baseDecodeTime: samples[0].dts, samples, withCto: false }))
    }
    void force
    return parts.length ? concatParts(parts) : null
  }

  return {
    push(bytes) {
      if (failed) throw new UnsupportedTsError('transmuxer failed')
      try {
        feedPackets(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
      } catch (e) {
        if (!decided) { failed = true; throw e }
        failed = true
        throw e
      }
      if (!decided) {
        // 第一个分片就定生死：没有 PAT/PMT 或编码不支持 → 抛给上层退 .ts。
        if (!streams.size) throw new UnsupportedTsError('no PAT/PMT in first TS segment')
        const hasSupported = [...streams.values()].some((s) => KNOW_VIDEO.has(s.type === 'avc' ? 0x1b : s.type === 'hevc' ? 0x24 : 0x0f))
        if (!hasSupported) throw new UnsupportedTsError('unsupported streams')
        decided = true
      }
      tryInit()
      if (!initBytes) {
        const buffered = pendingVideo.reduce((n, s) => n + s.data.length, 0) + pendingAudio.reduce((n, s) => n + s.data.length, 0)
        if (buffered > 16 * 1024 * 1024) throw new Error('transmux params never arrived')
        return null
      }
      return drainFragments()
    },
    flush() {
      // 收尾：把跨分片的最后一个 PES 吐出来，再出最后一片 fragment。
      for (const [pid, buf] of [...pesBuffers]) { pesBuffers.delete(pid); emitPes(pid, buf) }
      if (!decided) throw new UnsupportedTsError('no TS decided')
      if (!initBytes) {
        tryInit()
        if (!initBytes) throw new Error('transmux init never built')
      }
      return drainFragments(true) || new Uint8Array(0)
    },
  }
}

export function createTsToMp4TransmuxFactory() {
  return () => createTsToMp4Transmuxer()
}
