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

const KNOW_VIDEO = new Map([[0x1b, 'avc'], [0x24, 'hevc']]);

function concatParts(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out
}

function u32be(v) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, false); return b }
function u64be(v) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), false); return b }
function u16be(v) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v & 0xffff, false); return b }
function i32be(v) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v | 0, false); return b }
function u8v(v) { return new Uint8Array([v & 0xff]) }

function box(type, ...parts) {
  const body = concatParts(parts);
  const head = new Uint8Array(8);
  head.set(u32be(body.length + 8), 0);
  head.set(new TextEncoder().encode(type), 4);
  return concatParts([head, body])
}
function fullBox(type, version, flags, ...parts) {
  const head = new Uint8Array(4);
  head[0] = version & 0xff;
  head[1] = (flags >> 16) & 0xff; head[2] = (flags >> 8) & 0xff; head[3] = flags & 0xff;
  return box(type, head, ...parts)
}

// ---------- bit reader（SPS 解析） ----------

function removeEmulationPrevention(nal) {
  const out = [];
  let zeros = 0;
  for (let i = 0; i < nal.length; i++) {
    if (zeros >= 2 && nal[i] === 3) { zeros = 0; continue }
    out.push(nal[i]);
    zeros = nal[i] === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(out)
}

class BitReader {
  constructor(bytes) { this.b = bytes; this.pos = 0; }
  u(n) {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = this.b[this.pos >> 3];
      if (byte === undefined) throw new Error('sps truncated')
      v = (v << 1) | ((byte >> (7 - (this.pos & 7))) & 1);
      this.pos++;
    }
    return v >>> 0
  }
  ue() {
    let zeros = 0;
    for (;;) {
      if (this.u(1)) break
      zeros++;
      if (zeros > 31) throw new Error('bad exp-golomb')
    }
    return zeros === 0 ? 0 : (1 << zeros) - 1 + this.u(zeros)
  }
  se() { const c = this.ue(); return (c % 2 === 0) ? -(c / 2) : (c + 1) / 2 }
}

function parseAvcSps(nal) {
  const r = new BitReader(removeEmulationPrevention(nal.slice(1)));
  const profile = r.u(8); r.u(8); const level = r.u(8); r.ue();
  // chroma_format_idc 等字段只在高档 profile（100/110/122/244/44/83/86/118/128/138/139/134）
  // 的 SPS 里才有；Baseline/Main 等没有这段，旧解析无条件读它会把后面字段全读错位
  //（320x180 Baseline 读出 16x16）。非高档按规范 chroma_format_idc=1（4:2:0）。
  let chroma = 1;
  let separateColourPlane = false;
  const highProfiles = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134]);
  if (highProfiles.has(profile)) {
    chroma = r.ue();
    if (chroma === 3) separateColourPlane = !!r.u(1);
    r.ue(); r.ue(); r.u(1);
    if (r.u(1)) {
      const count = chroma !== 3 ? 8 : 12;
      const sizes = [16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 64, 64];
      for (let i = 0; i < count; i++) {
        if (!r.u(1)) continue
        for (let j = 0; j < sizes[i]; j++) {
          if (r.u(1)) { r.se(); }
        }
      }
    }
  }
  r.ue();
  const pocType = r.ue();
  if (pocType === 0) r.ue();
  else if (pocType === 1) { r.u(1); r.se(); r.se(); const n = r.ue(); for (let i = 0; i < n; i++) r.ue(); }
  r.ue(); r.u(1);
  const widthMbs = r.ue() + 1;
  const heightMap = r.ue() + 1;
  const frameMbsOnly = r.u(1);
  if (!frameMbsOnly) r.u(1); // mb_adaptive_frame_field_flag
  r.u(1); // direct_8x8_inference_flag
  let cropLeft = 0; let cropRight = 0; let cropTop = 0; let cropBottom = 0;
  if (r.u(1)) { cropLeft = r.ue(); cropRight = r.ue(); cropTop = r.ue(); cropBottom = r.ue(); }
  // 裁剪单位（H.264 规范）：SubWidthC/SubHeightC 按 chroma_format_idc 取
  // 4:2:0=2,2、4:2:2=2,1、4:4:4/单色=1,1；cropUnitY 还要乘 (2-frame_mbs_only)。
  // 不处理裁剪：320x180（192 高的 map 单位裁掉 12）会被写成 320x192。
  const subW = chroma === 1 || chroma === 2 ? 2 : 1;
  const subH = chroma === 1 ? 2 : 1;
  const cropUnitX = chroma === 0 ? 1 : subW;
  const cropUnitY = (chroma === 0 || separateColourPlane ? 1 : subH) * (2 - frameMbsOnly);
  const width = widthMbs * 16 - (cropLeft + cropRight) * cropUnitX;
  const height = (2 - frameMbsOnly) * heightMap * 16 - (cropTop + cropBottom) * cropUnitY;
  return { profile, level, width, height }
}

function readHevcProfileTierLevel(r, maxSub) {
  const space = r.u(2); const tier = r.u(1); const profile = r.u(5);
  const compat = r.u(32);
  const constraintHi = r.u(16); const constraintMid = r.u(16); const constraintLo = r.u(16);
  const level = r.u(8);
  const subProfile = []; const subLevel = [];
  for (let i = 0; i < maxSub; i++) { subProfile.push(r.u(1)); subLevel.push(r.u(1)); }
  if (maxSub > 0) for (let i = maxSub; i < 8; i++) r.u(2);
  for (let i = 0; i < maxSub; i++) {
    if (subProfile[i]) { r.u(2); r.u(1); r.u(5); r.u(32); r.u(48); }
    if (subLevel[i]) r.u(8);
  }
  return { space, tier, profile, compat, constraintHi, constraintMid, constraintLo, level }
}

function parseHevcSps(nal) {
  const r = new BitReader(removeEmulationPrevention(nal.slice(2)));
  r.u(4);
  const maxSub = r.u(3); r.u(1);
  const ptl = readHevcProfileTierLevel(r, maxSub);
  r.ue();
  const chroma = r.ue();
  if (chroma === 3) r.u(1);
  const width = r.ue(); const height = r.ue();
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
  const { ptl } = parsed;
  const arrays = [];
  const addArray = (type, nal) => {
    if (!nal) return
    arrays.push(concatParts([u8v(0x80 | type), u16be(1), u16be(nal.length), nal]));
  };
  addArray(32, vpsNal); addArray(33, spsNal); addArray(34, ppsNal);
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
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(objectType, 5); put(sfIndex, 4);
  if (sfIndex === 15) put(sampleRate, 24);
  put(channels, 4);
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, i) => { if (bit) out[i >> 3] |= 1 << (7 - (i & 7)); });
  return out
}

const SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

// ---------- MP4 boxes ----------

function ftypBox() {
  return box('ftyp', new TextEncoder().encode('isom'), u32be(0x200), new TextEncoder().encode('isomiso6mp41dash'))
}

function videoSampleEntry(kind, parsed, codecConfig) {
  const name = new Uint8Array(32);
  const entry = concatParts([
    new Uint8Array(6), u16be(kind === 'avc' ? 1 : 1),
    new Uint8Array(16),
    u16be(parsed.width), u16be(parsed.height),
    u32be(0x00480000), u32be(0x00480000),
    u32be(0), u16be(1),
    name,
    u16be(0x18), new Uint8Array([0xff, 0xff]),
  ]);
  return box(kind === 'avc' ? 'avc1' : 'hvc1', entry, box(kind === 'avc' ? 'avcC' : 'hvcC', codecConfig))
}

// MPEG-4 描述符：tag + 变长长度（每字节高位为续接位，标准写成 0x80 0x80 0x80 len）+ payload。
// 长度必须按 payload 实际字节数算；旧写法 u8v(0x80, 0x80, 0x80, len) 因 u8v 只取第一个参数
// 把长度字节全丢了，解析器读到的长度和内容对不上（所有声道都受影响）。
function mp4Descriptor(tag, payload) {
  return concatParts([u8v(tag), u8v(0x80), u8v(0x80), u8v(0x80), u8v(payload.length), payload])
}

function audioSampleEntry({ sampleRate, channels, asc }) {
  const decSpecific = mp4Descriptor(0x05, asc);
  const decoderConfig = mp4Descriptor(0x04, concatParts([
    u8v(0x40), u8v(0x15),
    new Uint8Array([0, 0, 0]), u32be(0), u32be(0),
    decSpecific,
  ]));
  const slConfig = mp4Descriptor(0x06, u8v(0x02));
  const esdsInner = mp4Descriptor(0x03, concatParts([
    u16be(0), u8v(0x00),
    decoderConfig,
    slConfig,
  ]));
  const entry = concatParts([
    new Uint8Array(6), u16be(1),
    new Uint8Array(8),
    u16be(Math.max(1, channels || 2)), u16be(16), u16be(0), u16be(0),
    u32be(sampleRate << 16),
    fullBox('esds', 0, 0, esdsInner),
  ]);
  return box('mp4a', entry)
}

function initTrack({ trackId, kind, timescale, sampleEntry, width = 0, height = 0, isAudio }) {
  const mvhdTimescale = 90000;
  const tkhd = fullBox('tkhd', 0, 7,
    u32be(0), u32be(0), u32be(trackId), u32be(0), u32be(0),
    new Uint8Array(8),
    u16be(0), u16be(isAudio ? 0x0100 : 0), u16be(0), u16be(0),
    u32be(0x00010000), u32be(0), u32be(0),
    u32be(0), u32be(0x00010000), u32be(0),
    u32be(0), u32be(0), u32be(0x40000000),
    u32be(width << 16), u32be(height << 16),
  );
  const mdhd = fullBox('mdhd', 0, 0,
    u32be(0), u32be(0), u32be(timescale), u32be(0), u16be(0x55c4), u16be(0),
  );
  const hdlr = fullBox('hdlr', 0, 0,
    u32be(0), new TextEncoder().encode(isAudio ? 'soun' : 'vide'),
    new Uint8Array(12),
    new TextEncoder().encode(isAudio ? 'SoundHandler\0' : 'VideoHandler\0'),
  );
  const mediaHeader = isAudio
    ? fullBox('smhd', 0, 0, u16be(0), u16be(0))
    : fullBox('vmhd', 0, 1, u16be(0), u16be(0), u16be(0), u16be(0));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32be(1), fullBox('url ', 0, 1)));
  const stbl = box('stbl',
    fullBox('stsd', 0, 0, u32be(1), sampleEntry),
    fullBox('stts', 0, 0, u32be(0)),
    fullBox('stsc', 0, 0, u32be(0)),
    fullBox('stsz', 0, 0, u32be(0), u32be(0)),
    fullBox('stco', 0, 0, u32be(0)),
  );
  const minf = box('minf', mediaHeader, dinf, stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  return { tkhd, mdia, mvhdTimescale }
}

function buildInitSegment({ video, audio }) {
  const tracks = [];
  if (video) tracks.push({ id: 1, ...initTrack({ trackId: 1, timescale: 90000, sampleEntry: videoSampleEntry(video.kind, video.parsed, video.codecConfig), width: video.parsed.width, height: video.parsed.height, isAudio: false }) });
  if (audio) tracks.push({ id: video ? 2 : 1, ...initTrack({ trackId: video ? 2 : 1, timescale: audio.sampleRate, sampleEntry: audioSampleEntry(audio), isAudio: true }) });
  const mvhd = fullBox('mvhd', 0, 0,
    u32be(0), u32be(0), u32be(90000), u32be(0),
    u32be(0x00010000), u16be(0x0100), u16be(0),
    new Uint8Array(8),
    u32be(0x00010000), u32be(0), u32be(0),
    u32be(0), u32be(0x00010000), u32be(0),
    u32be(0), u32be(0), u32be(0x40000000),
    new Uint8Array(24), u32be(tracks.length + 1),
  );
  const trexOf = (id) => fullBox('trex', 0, 0, u32be(id), u32be(1), u32be(0), u32be(0), u32be(0));
  const mvex = box('mvex', fullBox('mehd', 0, 0, u32be(0)), ...tracks.map((t) => trexOf(t.id)));
  const moov = box('moov', mvhd, ...tracks.flatMap((t) => [box('trak', t.tkhd, t.mdia)]), mvex);
  return concatParts([ftypBox(), moov])
}

function buildFragment({ trackId, seq, baseDecodeTime, samples, withCto }) {
  // samples: [{dts, dur, data, cto, key}]
  let mdatSize = 8;
  for (const s of samples) mdatSize += s.data.length;
  const useLarge = mdatSize >= 0xffffffff;
  const trunSampleParts = [];
  for (const s of samples) {
    trunSampleParts.push(u32be(s.dur), u32be(s.data.length), u32be(s.key ? 0x02000000 : 0x01010000));
    if (withCto) trunSampleParts.push(i32be(s.cto));
  }
  const buildMoof = (dataOffset) => {
    const tfhd = fullBox('tfhd', 0, 0x020000, u32be(trackId));
    const tfdt = fullBox('tfdt', 1, 0, u64be(baseDecodeTime));
    const trunFlags = 0x000001 | 0x000100 | 0x000200 | 0x000400 | (withCto ? 0x000800 : 0);
    const trun = fullBox('trun', withCto ? 1 : 0, trunFlags,
      u32be(samples.length), i32be(dataOffset), ...trunSampleParts);
    const traf = box('traf', tfhd, tfdt, trun);
    const mfhd = fullBox('mfhd', 0, 0, u32be(seq));
    return box('moof', mfhd, traf)
  };
  let moof = buildMoof(0);
  const dataOffset = moof.length + (useLarge ? 16 : 8);
  moof = buildMoof(dataOffset);
  let mdatHead;
  if (useLarge) {
    mdatHead = concatParts([u32be(1), new TextEncoder().encode('mdat'), u64be(mdatSize)]);
  } else {
    mdatHead = concatParts([u32be(mdatSize), new TextEncoder().encode('mdat')]);
  }
  return concatParts([moof, mdatHead, ...samples.map((s) => s.data)])
}

// ---------- TS parsing ----------

function parsePtsBytes(b, off) {
  return (((b[off] >> 1) & 0x07) << 30) | (b[off + 1] << 22) | (((b[off + 2] >> 1) & 0x7f) << 15) | (b[off + 3] << 7) | ((b[off + 4] >> 1) & 0x7f)
}

function splitNals(payload) {
  const nals = [];
  let start = -1;
  const findFrom = (i) => {
    for (let j = i; j + 3 < payload.length; j++) {
      if (payload[j] === 0 && payload[j + 1] === 0 && payload[j + 2] === 1) return { at: j, len: 3 }
      if (payload[j] === 0 && payload[j + 1] === 0 && payload[j + 2] === 0 && payload[j + 3] === 1) return { at: j, len: 4 }
    }
    return null
  };
  let cur = findFrom(0);
  while (cur) {
    if (start >= 0) nals.push(payload.slice(start, cur.at));
    start = cur.at + cur.len;
    cur.len;
    cur = findFrom(start);
  }
  if (start >= 0) nals.push(payload.slice(start));
  return nals.filter((n) => n.length > 0)
}

function nalType(nal, kind) {
  if (!nal.length) return -1
  return kind === 'avc' ? (nal[0] & 0x1f) : ((nal[0] >> 1) & 0x3f)
}

// 由 PES 载荷切出 AU 样本（Annex B → 长度前缀），顺带回收 SPS/PPS/VPS。
function pesToSamples(payload, kind, state) {
  const nals = splitNals(payload);
  const samples = [];
  let current = null;
  const flushAu = () => { if (current && current.parts.length) samples.push(current); current = null; };
  for (const nal of nals) {
    const type = nalType(nal, kind);
    const isAud = kind === 'avc' ? type === 9 : type === 35;
    if (isAud) flushAu();
    if (kind === 'avc' && type === 7) state.sps = nal;
    else if (kind === 'avc' && type === 8) state.pps = nal;
    else if (kind === 'hevc' && type === 32) state.vps = nal;
    else if (kind === 'hevc' && type === 33) state.sps = nal;
    else if (kind === 'hevc' && type === 34) state.pps = nal;
    const isParam = (kind === 'avc' && (type === 7 || type === 8 || type === 9))
      || (kind === 'hevc' && (type === 32 || type === 33 || type === 34 || type === 35));
    if (isParam) continue
    if (!current) current = { parts: [], key: false };
    current.parts.push(concatParts([u32be(nal.length), nal]));
    const isKeyNal = kind === 'avc' ? type === 5 : (type >= 16 && type <= 21);
    if (isKeyNal) current.key = true;
  }
  flushAu();
  return samples.map((s) => ({ data: concatParts(s.parts), key: s.key }))
}

function parseAdtsFrames(payload) {
  const frames = [];
  let off = 0;
  while (off + 7 <= payload.length) {
    if (payload[off] !== 0xff || (payload[off + 1] & 0xf0) !== 0xf0) break
    const protectionAbsent = payload[off + 1] & 1;
    const profile = (payload[off + 2] >> 6) & 3;
    const sfIndex = (payload[off + 2] >> 2) & 0xf;
    const channels = ((payload[off + 2] & 1) << 2) | ((payload[off + 3] >> 6) & 3);
    const frameLen = ((payload[off + 3] & 3) << 11) | (payload[off + 4] << 3) | ((payload[off + 5] >> 5) & 7);
    const headerLen = protectionAbsent ? 7 : 9;
    if (frameLen <= headerLen || off + frameLen > payload.length) break
    frames.push({ profile, sfIndex, channels, data: payload.slice(off + headerLen, off + frameLen) });
    off += frameLen;
  }
  return frames
}

class UnsupportedTsError extends Error {}

function createTsToMp4Transmuxer() {
  let leftover = new Uint8Array(0);
  let decided = false;
  let pmtPid = null;
  const streams = new Map(); // pid -> {type:'avc'|'hevc'|'aac', kind}
  let videoKind = null;
  let audioPid = null;
  const pesBuffers = new Map(); // pid -> {pts,dts,parts}
  const state = { sps: null, pps: null, vps: null };
  let parsedVideo = null;
  let audioParams = null;
  let initBytes = null;
  let base90 = null;
  let seq = 0;
  const pendingVideo = []; // {dts90, pts90, data, key}
  const pendingAudio = []; // {pts90, data}
  let firstVideoDts90 = null;
  let firstAudioPts90 = null;
  let unwrap = { raw: null, epoch: 0 };
  let lastVideoDuration = 3600;
  let failed = false;

  const unwrap90 = (raw) => {
    if (unwrap.raw !== null && raw < unwrap.raw - 0x80000000) unwrap.epoch += 0x200000000;
    unwrap.raw = raw;
    return unwrap.epoch + raw
  };

  const emitPes = (pid, buf) => {
    const stream = streams.get(pid);
    if (!stream || !buf.parts.length) return
    const payload = concatParts(buf.parts);
    if (stream.type === 'aac') {
      const frames = parseAdtsFrames(payload);
      frames.forEach((f, i) => {
        if (!audioParams) {
          const sampleRate = SAMPLE_RATES[f.sfIndex] || 44100;
          audioParams = {
            sampleRate: f.sfIndex === 15 ? sampleRate : sampleRate,
            sfIndex: f.sfIndex,
            channels: Math.max(1, f.channels),
            asc: audioSpecificConfig(f.profile + 1, f.sfIndex, sampleRate, Math.max(1, f.channels)),
          };
        }
        const pts90 = buf.pts + Math.round((i * 1024 * 90000) / audioParams.sampleRate);
        if (firstAudioPts90 === null) firstAudioPts90 = pts90;
        pendingAudio.push({ pts90, data: f.data });
      });
      return
    }
    const samples = pesToSamples(payload, stream.type, state);
    const kind = stream.type;
    if (kind === 'avc' && state.sps && state.pps && !parsedVideo) {
      try { parsedVideo = { kind, parsed: parseAvcSps(state.sps), codecConfig: buildAvcc(state.sps, state.pps, parseAvcSps(state.sps)) }; } catch {}
    }
    if (kind === 'hevc' && state.sps && state.pps && !parsedVideo) {
      try {
        const parsed = parseHevcSps(state.sps);
        parsedVideo = { kind, parsed, codecConfig: buildHvcc(state.vps, state.sps, state.pps, parsed) };
      } catch {}
    }
    let dts = buf.dts;
    samples.forEach((s, i) => {
      if (i > 0) dts += lastVideoDuration;
      const pts = i === 0 ? buf.pts : dts + (buf.pts - buf.dts);
      if (firstVideoDts90 === null) firstVideoDts90 = dts;
      pendingVideo.push({ dts90: dts, pts90: pts, data: s.data, key: s.key });
    });
  };

  const parseSection = (payload) => {
    const pointer = payload[0];
    const start = 1 + pointer;
    if (payload[start] !== 0x00) return // PAT
    const sectionLength = ((payload[start + 1] & 0x0f) << 8) | payload[start + 2];
    const end = Math.min(payload.length, start + 3 + sectionLength - 4);
    for (let i = start + 8; i + 4 <= end; i += 4) {
      const program = (payload[i] << 8) | payload[i + 1];
      const pid = ((payload[i + 2] & 0x1f) << 8) | payload[i + 3];
      if (program !== 0) pmtPid = pid;
    }
  };

  const parsePmt = (payload) => {
    const pointer = payload[0];
    const start = 1 + pointer;
    if (payload[start] !== 0x02) return
    const sectionLength = ((payload[start + 1] & 0x0f) << 8) | payload[start + 2];
    const end = Math.min(payload.length, start + 3 + sectionLength - 4);
    const programInfoLen = ((payload[start + 10] & 0x0f) << 8) | payload[start + 11];
    let i = start + 12 + programInfoLen;
    while (i + 5 <= end) {
      const streamType = payload[i];
      const pid = ((payload[i + 1] & 0x1f) << 8) | payload[i + 2];
      const esInfoLen = ((payload[i + 3] & 0x0f) << 8) | payload[i + 4];
      const videoKindForPid = KNOW_VIDEO.get(streamType);
      if (videoKindForPid) { streams.set(pid, { type: videoKindForPid }); videoKind = videoKindForPid; }
      else if (streamType === 0x0f) { streams.set(pid, { type: 'aac' }); audioPid = pid; }
      i += 5 + esInfoLen;
    }
  };

  const handlePesStart = (pid, payload) => {
    emitPes(pid, pesBuffers.get(pid) || { pts: 0, dts: 0, parts: [] });
    pesBuffers.delete(pid);
    if (!(payload[0] === 0 && payload[1] === 0 && payload[2] === 1)) return
    const headerDataLen = payload[8] || 0;
    const flags = payload[7] || 0;
    const ptsDtsFlag = (flags >> 6) & 3;
    let pts = 0; let dts = 0;
    if (ptsDtsFlag >= 1 && payload.length >= 14) pts = unwrap90(parsePtsBytes(payload, 9));
    if (ptsDtsFlag === 3 && payload.length >= 19) dts = unwrap90(parsePtsBytes(payload, 14));
    else dts = pts;
    const dataStart = 9 + headerDataLen;
    pesBuffers.set(pid, { pts, dts, parts: payload.length > dataStart ? [payload.slice(dataStart)] : [] });
  };

  const feedPackets = (bytes) => {
    const buf = leftover.length ? concatParts([leftover, bytes]) : bytes;
    const usable = buf.length - (buf.length % 188);
    leftover = buf.slice(usable);
    for (let off = 0; off < usable; off += 188) {
      const pkt = buf.subarray(off, off + 188);
      if (pkt[0] !== 0x47) throw new UnsupportedTsError('not a TS packet')
      const pusi = (pkt[1] >> 6) & 1;
      const pid = ((pkt[1] & 0x1f) << 8) | pkt[2];
      const afc = (pkt[3] >> 4) & 3;
      let start = 4;
      if (afc & 2) start += 1 + (pkt[4] || 0);
      if (!(afc & 1) || start >= 188) continue
      const payload = pkt.subarray(start);
      if (pid === 0) { if (pusi) parseSection(new Uint8Array(payload)); continue }
      if (pmtPid !== null && pid === pmtPid) { if (pusi) parsePmt(new Uint8Array(payload)); continue }
      if (!streams.has(pid)) continue
      if (pusi) handlePesStart(pid, new Uint8Array(payload));
      else {
        const cur = pesBuffers.get(pid);
        if (cur) cur.parts.push(new Uint8Array(payload));
      }
    }
  };

  const tryInit = () => {
    if (initBytes) return true
    const videoReady = !videoKind || parsedVideo;
    const audioReady = audioPid === null || !!audioParams;
    if (!videoReady || !audioReady) return false
    if (!parsedVideo && !audioParams) return false
    if (base90 === null) {
      const cands = [];
      if (firstVideoDts90 !== null) cands.push(firstVideoDts90);
      if (firstAudioPts90 !== null) cands.push(firstAudioPts90);
      if (!cands.length) return false
      base90 = Math.min(...cands);
    }
    initBytes = buildInitSegment({
      video: parsedVideo, audio: audioParams,
    });
    return true
  };

  const drainFragments = (force = false) => {
    const parts = [];
    if (initBytes && !drainFragments._initWritten) {
      parts.push(initBytes);
      drainFragments._initWritten = true;
    }
    if (pendingVideo.length) {
      const items = pendingVideo.splice(0, pendingVideo.length);
      const samples = items.map((s, i) => {
        const dts = Math.max(0, s.dts90 - base90);
        let dur;
        if (i + 1 < items.length) dur = Math.max(1, Math.max(0, items[i + 1].dts90 - base90) - dts);
        else dur = lastVideoDuration || 3600;
        return { dts, dur, data: s.data, cto: Math.max(0, s.pts90 - s.dts90), key: s.key }
      });
      if (items.length > 1) lastVideoDuration = samples[samples.length - 2].dur || lastVideoDuration;
      seq += 1;
      parts.push(buildFragment({ trackId: 1, seq, baseDecodeTime: samples[0].dts, samples, withCto: true }));
    }
    if (pendingAudio.length && audioParams) {
      const items = pendingAudio.splice(0, pendingAudio.length);
      const rate = audioParams.sampleRate;
      let prevTick = null;
      const samples = items.map((s, i) => {
        let tick = Math.round(Math.max(0, (s.pts90 - base90) * rate / 90000));
        if (prevTick !== null && tick <= prevTick) tick = prevTick + 1024;
        prevTick = tick;
        return { dts: tick, dur: 1024, data: s.data, cto: 0, key: true }
      });
      for (let i = 0; i + 1 < samples.length; i++) {
        const d = samples[i + 1].dts - samples[i].dts;
        if (d > 0) samples[i].dur = d;
      }
      seq += 1;
      parts.push(buildFragment({ trackId: parsedVideo ? 2 : 1, seq, baseDecodeTime: samples[0].dts, samples, withCto: false }));
    }
    return parts.length ? concatParts(parts) : null
  };

  return {
    push(bytes) {
      if (failed) throw new UnsupportedTsError('transmuxer failed')
      try {
        feedPackets(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      } catch (e) {
        if (!decided) { failed = true; throw e }
        failed = true;
        throw e
      }
      if (!decided) {
        // 第一个分片就定生死：没有 PAT/PMT 或编码不支持 → 抛给上层退 .ts。
        if (!streams.size) throw new UnsupportedTsError('no PAT/PMT in first TS segment')
        const hasSupported = [...streams.values()].some((s) => KNOW_VIDEO.has(s.type === 'avc' ? 0x1b : s.type === 'hevc' ? 0x24 : 0x0f));
        if (!hasSupported) throw new UnsupportedTsError('unsupported streams')
        decided = true;
      }
      tryInit();
      if (!initBytes) {
        const buffered = pendingVideo.reduce((n, s) => n + s.data.length, 0) + pendingAudio.reduce((n, s) => n + s.data.length, 0);
        if (buffered > 16 * 1024 * 1024) throw new Error('transmux params never arrived')
        return null
      }
      return drainFragments()
    },
    flush() {
      // 收尾：把跨分片的最后一个 PES 吐出来，再出最后一片 fragment。
      for (const [pid, buf] of [...pesBuffers]) { pesBuffers.delete(pid); emitPes(pid, buf); }
      if (!decided) throw new UnsupportedTsError('no TS decided')
      if (!initBytes) {
        tryInit();
        if (!initBytes) throw new Error('transmux init never built')
      }
      return drainFragments(true) || new Uint8Array(0)
    },
  }
}

function createTsToMp4TransmuxFactory() {
  return () => createTsToMp4Transmuxer()
}

/**
 * 播放页「下载本集」公共模块：播放页按钮与控制栏外放菜单共用。
 *
 * 分工：
 * - App 内（iOS iosPlayer 桥 / 安卓 WebView 注入标记）不走这里，按优先级交给原生；
 * - 普通浏览器里才真下载：浏览器直接拉 /api/play 返回的片源地址（MP4 直链、
 *   HLS 前端拉分片并转封成 MP4），视频流量不经任何服务器转发；片源不允许跨域时 MP4
 *   只备好直链等用户点（needsUserClick，绝不冒充下载完成），HLS 明确提示并换线路；
 *   AES-128 用 WebCrypto 解密、转封装失败退回 .ts；
 * - 取源只认 /api/play 解析出的真实地址，永不拿 video.currentSrc 的 blob: 地址。
 */


/** 下载选集面板只列真集数：上游目录尾巴上的「陪看」是节目附带项（可播但不是集数），
 *  出现在下载面板里会被误勾选下载，排除掉（播放页选集网格不动，那里能播）。 */
function isDownloadableEpisode(ep) {
  return String(ep?.label || '').trim() !== '陪看'
}

class EpisodeDownloadError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'EpisodeDownloadError';
    this.code = code;
  }
}

function isBlobUrl(url) {
  return /^blob:/i.test(String(url || ''))
}

function isHlsUrl(url) {
  try {
    return /\.m3u8(?:[?#]|$)/i.test(new URL(String(url)).pathname) || /\.m3u8(?:[?#]|$)/i.test(String(url || ''))
  } catch {
    return /\.m3u8(?:[?#]|$)/i.test(String(url || ''))
  }
}

function isUsableMediaUrl(url) {
  const s = String(url || '');
  return /^https?:\/\//i.test(s) && !isBlobUrl(s)
}

/** App 环境识别：网页下载只在普通浏览器里生效。 */
function detectDownloadHost({ win = null, userAgent = '' } = {}) {
  const w = win || (typeof window !== 'undefined' ? window : null);
  if (w?.webkit?.messageHandlers?.iosPlayer) return 'ios-app'
  if (w?.__zhuijuAndroidHost === true) return 'android-app'
  if (w?.__zhuijuAndroidNativeActions && typeof w.__zhuijuAndroidNativeActions === 'object') return 'android-app'
  const ua = String(userAgent || (typeof navigator !== 'undefined' ? navigator.userAgent : '') || '');
  // 安卓 WebView 的 UA 带独立的 wv 标记；普通安卓 Chrome 没有这个标记，不能误判成 App。
  if (/Android/i.test(ua) && /(?:^|[;\s])wv(?:[;\s)]|$)/i.test(ua)) return 'android-app'
  return 'browser'
}

function sanitizeFileNamePart(value) {
  return String(value || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
}

function episodeDownloadName({ title = '', episodeLabel = '', episodeNumber = null, ext = '.mp4' } = {}) {
  const safeTitle = sanitizeFileNamePart(title) || '影视';
  const label = episodeLabel
    ? sanitizeFileNamePart(episodeLabel)
    : episodeNumber != null && Number(episodeNumber) > 0
      ? `第${Number(episodeNumber)}集`
      : '';
  const cleanExt = /^\.[a-z0-9]+$/i.test(ext) ? ext.toLowerCase() : '.mp4';
  return `阿噗影视_${safeTitle}${label ? `_${label}` : ''}${cleanExt}`
}

const attr = (line, key) => {
  const m = new RegExp(`${key}=("[^"]*"|[^,\\s]+)`).exec(line);
  if (!m) return ''
  return m[1].startsWith('"') ? m[1].slice(1, -1) : m[1]
};

const resolveUrl = (ref, base) => {
  try {
    return new URL(ref, base).href
  } catch {
    return String(ref || '')
  }
};

function parseHlsPlaylist(text, baseUrl = '') {
  const lines = String(text || '').split(/\r?\n/);
  const variants = [];
  const segments = [];
  let key = null;
  let unsupported = '';
  let sequence = 0;
  let pendingVariant = null;
  let pendingDuration = 0;
  let pendingByteRange = null;
  const lastRangeEndByUrl = new Map();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const bandwidth = Number(attr(line, 'BANDWIDTH')) || 0;
      const res = /RESOLUTION=(\d+)x(\d+)/.exec(line);
      pendingVariant = {
        bandwidth,
        width: res ? Number(res[1]) : 0,
        height: res ? Number(res[2]) : 0,
        url: '',
      };
      continue
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      const method = (attr(line, 'METHOD') || '').toUpperCase();
      if (method === 'NONE') key = null;
      else if (method === 'AES-128') {
        const ivRaw = attr(line, 'IV');
        key = {
          method,
          uri: resolveUrl(attr(line, 'URI'), baseUrl),
          ivHex: ivRaw ? ivRaw.replace(/^0x/i, '') : '',
        };
      } else if (method) {
        unsupported = method;
      }
      continue
    }
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      sequence = Number(line.split(':')[1]) || 0;
      continue
    }
    if (line.startsWith('#EXTINF:')) {
      pendingDuration = Number(line.slice(8).split(',')[0]) || 0;
      continue
    }
    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const body = line.slice(line.indexOf(':') + 1);
      const [lenRaw, offRaw] = body.split('@');
      pendingByteRange = { length: Number(lenRaw) || 0, offset: offRaw == null ? null : Number(offRaw) || 0 };
      continue
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      // fMP4 初始化段：必须先于它后面的分片写盘，缺了它文件播不了。
      const uri = attr(line, 'URI');
      const rangeRaw = attr(line, 'BYTERANGE');
      let byteRange = null;
      if (rangeRaw) {
        const [lenRaw, offRaw] = rangeRaw.split('@');
        byteRange = { length: Number(lenRaw) || 0, offset: offRaw == null ? null : Number(offRaw) || 0 };
      }
      if (uri) {
        // 初始化段不占媒体序号：sequence 记 null 且不递增，否则后面分片的
        // AES 隐式 IV（=媒体序号）整体错位一格，解出来的全是乱码还报成功。
        const initSegment = { url: resolveUrl(uri, baseUrl), duration: 0, key, sequence: null, isInit: true };
        if (byteRange) initSegment.byteRange = byteRange;
        segments.push(initSegment);
      }
      continue
    }
    if (line.startsWith('#')) continue
    const url = resolveUrl(line, baseUrl);
    if (pendingVariant) {
      pendingVariant.url = url;
      variants.push(pendingVariant);
      pendingVariant = null;
    } else {
      const segment = { url, duration: pendingDuration, key, sequence: sequence++ };
      if (pendingByteRange) {
        const offset = pendingByteRange.offset ?? (lastRangeEndByUrl.get(url) || 0);
        segment.byteRange = { offset, length: pendingByteRange.length };
        lastRangeEndByUrl.set(url, offset + pendingByteRange.length);
        pendingByteRange = null;
      }
      segments.push(segment);
      pendingDuration = 0;
    }
  }
  if (variants.length) return { type: 'master', variants, segments: [], unsupported, hasMap: false }
  return { type: 'media', variants: [], segments, unsupported, hasMap: segments.some((s) => s.isInit) }
}

function pickHighestVariant(variants = []) {
  if (!variants.length) return null
  return [...variants].sort((a, b) =>
    (b.bandwidth || 0) - (a.bandwidth || 0)
    || (b.height || 0) - (a.height || 0)
    || (b.width || 0) - (a.width || 0),
  )[0]
}

function hexToBytes(hex) {
  const clean = String(hex || '').replace(/^0x/i, '');
  return Uint8Array.from(clean.match(/../g) || [], (h) => parseInt(h, 16))
}

async function decryptAes128Segment(data, keyBytes, ivHexOrSequence) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
  let iv;
  if (typeof ivHexOrSequence === 'number') {
    iv = new Uint8Array(16);
    new DataView(iv.buffer).setUint32(12, ivHexOrSequence >>> 0, false);
  } else {
    iv = hexToBytes(ivHexOrSequence);
    if (iv.length === 0) iv = new Uint8Array(16);
    if (iv.length < 16) {
      const padded = new Uint8Array(16);
      padded.set(iv, 16 - iv.length);
      iv = padded;
    }
  }
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, data);
  return new Uint8Array(plain)
}

/** 跨域/直连拉不到片源时的统一错误：浏览器 fetch 以 TypeError 拒绝，
 *  上层据此提示换线路或用 App 下载（downloadEpisode 会自动试下一条线路）。 */
const DIRECT_DOWNLOAD_UNSUPPORTED_MESSAGE = '这条线路不支持网页下载，请换线路或用 App 下载';

function directDownloadUnsupportedError(cause) {
  const error = new EpisodeDownloadError(DIRECT_DOWNLOAD_UNSUPPORTED_MESSAGE, 'direct-download-unsupported');
  if (cause) error.cause = cause;
  return error
}

async function readStreamToSink(response, sink, onChunk, signal) {
  const total = Number(response.headers?.get('content-length')) || 0;
  let received = 0;
  const write = async (chunk) => {
    if (signal?.aborted) throw new EpisodeDownloadError('已取消下载', 'aborted')
    await sink.write(chunk);
    received += chunk.length;
    onChunk?.(received, total);
  };
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break
      if (value?.length) await write(value);
    }
  } else {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.length) await write(buf);
  }
  return { received, total }
}

function defaultSinkFactory() {
  return async (fileName, mime) => createBrowserSink(fileName, mime)
}

function createBlobSink(mime = 'video/mp4') {
  const chunks = [];
  return {
    chunks,
    async write(chunk) { chunks.push(chunk); },
    async finish() { return new Blob(chunks, { type: mime }) },
    async abort() { chunks.length = 0; },
  }
}

/** 失败/取消时释放写入器：实现 abort() 的 sink 必须被调用，否则目录句柄会留写锁、下次重试同名文件失败。 */
async function abortSink(sink) {
  try { await sink?.abort?.(); } catch {}
}

async function createBrowserSink(fileName, mime) {
  // Chrome/Edge 桌面：File System Access 边下边写，不进内存。
  // 保存选择器必须在用户手势（点击「开始下载」）当下调用——批量面板在点击时
  // 已先选好目录走 createDirectorySinkFactory，这里是单集直调的兜底入口：
  // 有 FS API 就必须拿到句柄，拿不到明确失败。绝不再静默落到流式兜底：
  // 2026-12-16 Chrome 实测 SW 流式路把两个文件都中断成 0 字节、页面还报完成。
  if (typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function') {
    let handle;
    try {
      handle = await window.showSaveFilePicker({ suggestedName: fileName });
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      throw new EpisodeDownloadError('拿不到保存位置的写入权限（浏览器要求在点击下载的当下授权），这集本次没有下载，请重新点下载重试。', 'save-picker-failed')
    }
    const writable = await handle.createWritable();
    return {
      _handle: handle,
      async write(c) { await writable.write(c); },
      async finish() { await writable.close(); return handle },
      async abort() { try { await writable.abort(); } catch {} },
    }
  }
  // 无 File System Access 的浏览器（Firefox/Safari）：整集进内存走 Blob 下载。
  // 这条路在下载完成（finish 触发浏览器保存动作）前不算成功，上层以写入字节为准。
  const blob = createBlobSink(mime);
  return {
    _blobSink: blob,
    async write(c) { await blob.write(c); },
    async abort() { await blob.abort(); },
    async finish() {
      const b = await blob.finish();
      if (typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(b);
        a.download = fileName;
        document.body?.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      }
      return b
    },
  }
}
async function loadTransmuxFactory() {
  // 默认内置 TS→MP4 转封装（H.264/HEVC + AAC，输出 fMP4）；编码不支持时
  // 它在第一片就抛错、上层退回 .ts 原样存。注入工厂优先（测试/未来替换）。
  return createTsToMp4TransmuxFactory()
}

// 过期重解析并发闸：全页共享、最多 2 个解析在飞。单个下载内多分片同时过期只发一次解析请求，
// 避免「每片直接 reResolve」把解析打成几十并发、把 kanju-api 顶到 1102。
let sharedResolveLimiter = null;
function getSharedResolveLimiter() {
  if (!sharedResolveLimiter) sharedResolveLimiter = createSegmentLimiter(2);
  return sharedResolveLimiter
}
function createGatedReResolve(opts) {
  if (!opts?.reResolve) return null
  const limiter = opts.resolveLimiter || getSharedResolveLimiter();
  let inflight = null;
  return () => {
    if (!inflight) {
      inflight = limiter.run(() => opts.reResolve()).catch(() => null).finally(() => { inflight = null; });
    }
    return inflight
  }
}

async function fetchBytes(url, { fetchFn, signal, headers = null, expectedRange = null }) {
  // 只直连片源地址：不再尝试任何服务器转发（下载流量不经中转）。
  try {
    const res = await fetchFn(url, headers ? { signal, headers } : { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (expectedRange) {
      // BYTERANGE 必须拿到 206 + 精确Content-Range + 精确长度；
      // 上游忽略 Range 回 200 整文件时直接判失败，不能把整文件拼进分片流。
      const { offset, length } = expectedRange;
      if (res.status !== 206) throw new Error(`Range 被忽略（HTTP ${res.status}），期望字节 ${offset}-${offset + length - 1}`)
      const cr = /bytes\s+(\d+)-(\d+)\//i.exec(res.headers?.get?.('content-range') || res.headers?.get?.('Content-Range') || '');
      if (cr && (Number(cr[1]) !== offset || Number(cr[2]) !== offset + length - 1)) {
        throw new Error(`Content-Range 不符：${cr[0]}，期望 bytes ${offset}-${offset + length - 1}`)
      }
      if (bytes.length !== length) throw new Error(`BYTERANGE 长度不符：拿到 ${bytes.length} 字节，期望 ${length}`)
    }
    return bytes
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) throw error
    // 浏览器跨域被拒时 fetch 以 TypeError 拒绝且没有状态码——归一成明确提示，上层换线路。
    if (error?.name === 'TypeError') throw directDownloadUnsupportedError(error)
    throw error
  }
}

async function downloadFromSource(source, opts) {
  const {
    title, episodeLabel, episodeNumber, fetchFn, onProgress, signal,
    sinkFactory, transmuxFactory, concurrency = 5,
  } = opts;
  const url = String(source?.url || '');
  if (!isUsableMediaUrl(url)) {
    throw new EpisodeDownloadError('还没拿到这一集的真实地址，先播放这一集再试。', 'no-source')
  }
  let sourceUrl = url;
  const gatedReResolve = createGatedReResolve(opts);
  const hls = source.kind === 'hls' || isHlsUrl(url);

  if (!hls) {
    const fileName = episodeDownloadName({ title, episodeLabel, episodeNumber, ext: extOf(url, '.mp4') });
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      let failed = null;
      let sink = null;
      try {
        sink = await sinkFactory(fileName, 'video/mp4');
        let res;
        try {
          res = await fetchFn(sourceUrl, { signal });
        } catch (error) {
          if (error?.name === 'AbortError' || signal?.aborted) throw new EpisodeDownloadError('已取消下载', 'aborted')
          if (error?.name === 'TypeError') {
            // 片源不允许跨域：先释放已建的写入器。备好直链等用户自己点（异步自动点击会被拦、
            // 跨域 download 未必遵循），返回 needsUserClick 让上层渲染可点的直链入口——
            // 这不是下载完成，队列不得置 done/100%，播放页不得标「已下过」。
            // 注入的 nativeDownload 只是上层呈现入口的旧钩子，其执行不代表下载成功。
            await abortSink(sink);
            sink = null;
            if (opts.nativeDownload) await opts.nativeDownload(sourceUrl, fileName);
            return { fileName, size: 0, format: 'file', nativeDownload: true, needsUserClick: true, completed: false, directUrl: sourceUrl, url: sourceUrl, sourceLabel: source.label || '' }
          }
          throw error
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const declared = Number(res.headers?.get('content-length')) || 0;
        if (declared > 500_000_000 && typeof opts.confirmLargeDownload === 'function') {
          const ok = await opts.confirmLargeDownload(declared);
          if (!ok) throw new EpisodeDownloadError('已取消下载', 'aborted')
        }
        const { received } = await readStreamToSink(res, sink, (n, total) => {
          onProgress?.({ received: n, total, percent: total > 0 ? Math.min(100, Math.round((n / total) * 100)) : 0 });
        }, signal);
        if (received === 0) throw new EpisodeDownloadError('下载写入 0 字节，这集没有真正存下来，请重试。', 'empty-write')
        await sink.finish();
        return { fileName, size: received, format: 'file', sourceLabel: source.label || '' }
      } catch (error) {
        await abortSink(sink);
        sink = null;
        if (error?.name === 'AbortError' || error?.code === 'aborted' || signal?.aborted) throw new EpisodeDownloadError('已取消下载', 'aborted')
        failed = error;
      }
      lastError = failed;
      // 直链过期（401/403/410）：重新解析同一线路拿新地址再试一次（走并发闸）。
      if (attempt === 0 && gatedReResolve && /HTTP (401|403|410)\b/.test(String(failed?.message || ''))) {
        const fresh = await gatedReResolve().catch(() => null);
        if (fresh?.url) { sourceUrl = fresh.url; continue }
      }
      break
    }
    throw lastError || new Error('下载失败')
  }

  // ---- HLS ----
  const fetchText = async (targetUrl) => new TextDecoder().decode(await fetchBytes(targetUrl, { fetchFn, signal }));
  const fetchMediaPlaylist = async (fromUrl) => {
    let pUrl = fromUrl;
    let p = parseHlsPlaylist(await fetchText(pUrl), pUrl);
    if (p.type === 'master') {
      const variant = pickHighestVariant(p.variants);
      if (!variant) throw new EpisodeDownloadError('这条线路没有可下载的清晰度', 'no-variant')
      pUrl = variant.url;
      p = parseHlsPlaylist(await fetchText(pUrl), pUrl);
    }
    return p
  };
  let parsed = await fetchMediaPlaylist(sourceUrl);
  if (parsed.unsupported) {
    throw new EpisodeDownloadError(`这条线路加密（${parsed.unsupported}），换一条`, 'unsupported-encryption')
  }
  if (!parsed.segments.length) throw new EpisodeDownloadError('这条线路没有分片可下', 'no-segments')

  const hasFmp4 = !!parsed.hasMap;
  const muxFactory = hasFmp4 ? null : (Object.prototype.hasOwnProperty.call(opts, 'transmuxFactory') ? transmuxFactory : (await loadTransmuxFactory()));
  let muxer = null;
  let format = hasFmp4 ? 'mp4' : 'ts';
  const openSink = async (fmt) => {
    format = fmt;
    const name = episodeDownloadName({ title, episodeLabel, episodeNumber, ext: fmt === 'mp4' ? '.mp4' : '.ts' });
    return { sink: await sinkFactory(name, fmt === 'mp4' ? 'video/mp4' : 'video/mp2t'), fileName: name }
  };
  // 先不建最终 sink：等第一片试转封装，成了走 MP4、败了走 TS，文件名一次定死。
  let opened = null;
  let received = 0;
  const writeSegment = async (bytes) => {
    let out = bytes;
    if (muxFactory && !opened) {
      try {
        muxer = muxFactory();
        const converted = muxer.push(bytes);
        if (converted) { out = converted; opened = await openSink('mp4'); }
        else opened = await openSink('mp4');
      } catch {
        muxer = null;
        opened = await openSink('ts');
        out = bytes;
      }
    } else if (muxFactory && muxer && format === 'mp4') {
      try {
        out = muxer.push(bytes);
      } catch {
        // 已经在写 MP4 途中转封装失败：继续把原始 TS 片写进同一文件会坏文件，
        // 明确报错而不是悄悄存一个播不了的混合文件。
        throw new EpisodeDownloadError('转封装失败，这集没能完整下载', 'transmux-failed')
      }
    }
    if (!opened) opened = await openSink(format);
    if (out?.length) {
      await opened.sink.write(out);
      received += out.length;
    }
  };

  const keyCache = new Map();
  const segmentLimiter = opts.segmentLimiter || null;
  const loadSegmentOnce = async (segment) => {
    const headers = segment.byteRange
      ? { Range: `bytes=${segment.byteRange.offset}-${segment.byteRange.offset + segment.byteRange.length - 1}` }
      : null;
    const doFetch = () => fetchBytes(segment.url, { fetchFn, signal, headers, expectedRange: segment.byteRange || null });
    let bytes = segmentLimiter ? await segmentLimiter.run(doFetch) : await doFetch();
    if (segment.key?.method === 'AES-128') {
      if (!keyCache.has(segment.key.uri)) {
        keyCache.set(segment.key.uri, await fetchBytes(segment.key.uri, { fetchFn, signal }));
      }
      const iv = segment.key.ivHex ? segment.key.ivHex : segment.sequence;
      bytes = await decryptAes128Segment(bytes, keyCache.get(segment.key.uri), iv);
    }
    return bytes
  };
  const loadSegment = async (segment, index) => {
    try {
      return await loadSegmentOnce(segment)
    } catch (error) {
      // 分片链接过期：重新解析同一线路（走全页并发闸 + 本集内去重），换新播放列表里同一序号分片的地址续下。
      if (!gatedReResolve || !/HTTP (401|403|410)\b/.test(String(error?.message || '')) || signal?.aborted) throw error
      const fresh = await gatedReResolve().catch(() => null);
      if (!fresh?.url) throw error
      const reparsed = await fetchMediaPlaylist(fresh.url).catch(() => null);
      const replacement = reparsed?.segments?.[index];
      if (!replacement) throw error
      segment.url = replacement.url;
      if (replacement.key) segment.key = replacement.key;
      if (replacement.byteRange) segment.byteRange = replacement.byteRange;
      keyCache.clear();
      return loadSegmentOnce(segment)
    }
  };

  const segments = parsed.segments;
  const lanes = Math.max(1, Math.min(6, concurrency || 5));
  let doneCount = 0;
  try {
    // 按批次并发拉取、批内按分片顺序写盘：并发提速但文件不乱序。
    for (let start = 0; start < segments.length; start += lanes) {
      if (signal?.aborted) throw new EpisodeDownloadError('已取消下载', 'aborted')
      const batch = segments.slice(start, start + lanes);
      const buffers = await Promise.all(batch.map((segment, i) => loadSegment(segment, start + i)));
      for (const bytes of buffers) {
        await writeSegment(bytes);
        doneCount++;
        onProgress?.({ received, total: 0, percent: Math.round((doneCount / segments.length) * 100), segmentsDone: doneCount, segmentsTotal: segments.length });
      }
    }
    if (muxer && format === 'mp4') {
      const tail = muxer.flush?.();
      if (tail?.length && opened) await opened.sink.write(tail);
    }
    if (!opened) opened = await openSink(format);
    if (received === 0) throw new EpisodeDownloadError('下载写入 0 字节，这集没有真正存下来，请重试。', 'empty-write')
    await opened.sink.finish();
  } catch (error) {
    // 失败/取消必须释放已创建的写入器，不能把半成品句柄留给同名重试。
    await abortSink(opened?.sink);
    opened = null;
    throw error
  }
  return { fileName: opened.fileName, size: received, format, sourceLabel: source.label || '' }
}

function extOf(url, fallback) {
  const m = /\.(mp4|m4v|mov|mkv|webm)(?:[?#]|$)/i.exec(String(url || ''));
  return m ? `.${m[1].toLowerCase()}` : fallback
}

/**
 * 下载当前这一集；线路下不了（加密等）时按 nextSource 顺序试同集其他线路。
 * App 环境直接返回 delegated，绝不调用 fetch/sink——原生桥由调用方先行处理。
 */
async function downloadEpisode(source, options = {}) {
  const host = options.host || detectDownloadHost({ win: options.win || null, userAgent: options.userAgent || '' });
  if (host === 'ios-app') return { delegated: 'ios-app' }
  if (host === 'android-app') return { delegated: 'android-app' }

  const fetchFn = options.fetchFn || ((...args) => fetch(...args));
  const sinkFactory = options.sinkFactory || defaultSinkFactory();
  // 全页统一解析闸：初次解析（队列）、过期重解析、换线解析共用同一把闸（最多 2 个在飞），
  // 不再各用各的计数——三路叠加峰值曾经到 3，把 kanju-api 顶到 1102 的风险还在。
  // 调用方没传 resolveLimiter 时落到模块级共享闸，队列默认也用这把，天然同一把。
  const resolveLimiter = options.resolveLimiter || getSharedResolveLimiter();
  const baseOpts = { ...options, fetchFn, sinkFactory, resolveLimiter };
  const tried = new Set();
  let current = source;
  const attempts = [];
  for (;;) {
    const label = current?.label || '';
    if (label) tried.add(label);
    try {
      const result = await downloadFromSource(current, baseOpts);
      return { ...result, attempts }
    } catch (error) {
      attempts.push({ label, code: error?.code || '', message: error?.message || String(error) });
      if (error?.code === 'aborted' || options.signal?.aborted) throw error
      const next = options.nextSource ? await resolveLimiter.run(() => options.nextSource(new Set(tried))).catch(() => null) : null;
      if (!next?.url || tried.has(next.label || '')) {
        if (error?.code === 'unsupported-encryption') {
          const err = new EpisodeDownloadError('这条线路加密，换一条', 'unsupported-encryption');
          // 挂上最后试过的线路：上层队列在失败时据此把任务标成实际用过的线，而不是旧线。
          err.sourceLabel = label;
          err.attempts = attempts;
          throw err
        }
        if (error && typeof error === 'object') { error.sourceLabel = label; error.attempts = attempts; }
        throw error
      }
      options.onStatus?.(error?.code === 'unsupported-encryption'
        ? `这条线路加密，换一条：${next.label || '其他线路'}`
        : error?.code === 'direct-download-unsupported'
          ? `这条线路不支持网页下载，请换线路或用 App 下载（正在试：${next.label || '其他线路'}）`
          : `正在换线路：${next.label || '其他线路'}`);
      // 自动换线后实际线路已变：立刻通知上层同步任务的 lineLabel（下载中列表显示新线），
      // 不能只靠结束时 sourceLabel 补——第二条线下载中/失败时列表还标着旧线（审核复核项）。
      if (next.label) options.onSourceLabel?.(next.label);
      current = next;
    }
  }
}

/** 全页面共享分片并发闸：所有任务加起来同时在拉的分片不超过上限（默认 8）。 */
function createSegmentLimiter(max = 8) {
  let active = 0;
  const waiters = [];
  const acquire = async () => {
    while (active >= max) await new Promise((resolve) => waiters.push(resolve));
    active++;
  };
  const release = () => {
    active--;
    const next = waiters.shift();
    if (next) next();
  };
  return {
    max,
    get active() { return active },
    acquire,
    release,
    async run(fn) {
      await acquire();
      try { return await fn() } finally { release(); }
    },
  }
}

/** 批量目录写盘：用户选一次文件夹，每集在该目录里建文件，不逐集弹保存框。 */
function createDirectorySinkFactory(dirHandle) {
  return async (fileName) => {
    const handle = await dirHandle.getFileHandle(fileName, { create: true });
    const writable = await handle.createWritable();
    return {
      async write(chunk) { await writable.write(chunk); },
      async finish() { await writable.close(); },
      async abort() { try { await writable.abort(); } catch {} },
    }
  }
}

async function pickDownloadDirectory(win = typeof window !== 'undefined' ? window : null) {
  if (!win || typeof win.showDirectoryPicker !== 'function') return null
  return win.showDirectoryPicker({ mode: 'readwrite' })
}

/**
 * 批量下载队列：同时跑上限集（设置 2 或 3、默认 3），完成自动补位；
 * 每集在轮到它开始时才 resolveSource 拿地址，解析并发最多 2 个；
 * 同集不重复排队（已下/在下/排队中都去重），单集可取消/重试，全部可取消。
 */
class EpisodeDownloadQueue {
  constructor({ concurrency = 3, downloadOne, resolveSource = null, onChange = null, resolveConcurrency = 2, resolveLimiter = null } = {}) {
    this.concurrency = Math.max(1, Math.min(3, Number(concurrency) || 3));
    this.downloadOne = downloadOne;
    this.resolveSource = resolveSource;
    this.onChange = onChange;
    this.resolveConcurrency = Math.max(1, Number(resolveConcurrency) || 2);
    // 与 downloadEpisode 的重解析/换线共用同一把解析闸：默认落到模块级共享闸（≤2 在飞），
    // 自定义上限或外部传入时用传入的闸，并经 downloadOne 参数传给每集下载继续共用。
    this.resolveLimiter = resolveLimiter || (this.resolveConcurrency === 2 ? getSharedResolveLimiter() : createSegmentLimiter(this.resolveConcurrency));
    this.tasks = new Map();
    this.running = 0;
    this.seq = 0;
    this.idleWaiters = [];
    this.resolveActive = 0;
    this.resolveWaiters = [];
  }

  setConcurrency(n) {
    this.concurrency = Math.max(1, Math.min(3, Number(n) || 3));
    this.pump();
  }

  snapshot() {
    return [...this.tasks.values()]
  }

  get busy() {
    return this.snapshot().some((t) => t.status === 'queued' || t.status === 'running')
  }

  whenIdle() {
    if (!this.busy) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  enqueue(items) {
    const added = [];
    for (const item of items) {
      const existing = this.tasks.get(item.key);
      if (existing && ['queued', 'running', 'done'].includes(existing.status)) continue
      if (existing && existing.status === 'failed') continue
      const task = {
        ...item,
        id: `dl-${++this.seq}-${item.key}`,
        status: 'queued',
        percent: 0,
        received: 0,
        total: 0,
        speedBps: 0,
        error: '',
        lineLabel: item.lineLabel || '',
        nativeUrl: '',
        directUrl: '',
        fileName: '',
        result: null,
        controller: null,
      };
      this.tasks.set(item.key, task);
      added.push(task);
    }
    if (added.length) this.emit();
    this.pump();
    return added
  }

  cancel(id) {
    const task = this.snapshot().find((t) => t.id === id);
    if (!task) return
    if (task.status === 'queued') {
      task.status = 'cancelled';
      this.emit();
      this.checkIdle();
    } else if (task.status === 'running') {
      task.controller?.abort();
    }
  }

  retry(id) {
    const task = this.snapshot().find((t) => t.id === id);
    if (!task || !['failed', 'cancelled', 'handed-off'].includes(task.status)) return
    task.status = 'queued';
    task.percent = 0;
    task.error = '';
    task.nativeUrl = '';
    task.directUrl = '';
    task.result = null;
    this.emit();
    this.pump();
  }

  cancelAll() {
    for (const task of this.snapshot()) {
      if (task.status === 'queued') task.status = 'cancelled';
      else if (task.status === 'running') task.controller?.abort();
    }
    this.emit();
    this.checkIdle();
  }

  emit() {
    try { this.onChange?.(this.snapshot()); } catch {}
  }

  checkIdle() {
    if (this.busy) return
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  // 保留给外部按名调用：与初次解析共用同一把闸的 acquire/release，不再另起一套计数。
  async acquireResolve() {
    await this.resolveLimiter.acquire();
  }

  releaseResolve() {
    this.resolveLimiter.release();
  }

  pump() {
    while (this.running < this.concurrency) {
      const task = this.snapshot().find((t) => t.status === 'queued');
      if (!task) {
        this.checkIdle();
        return
      }
      this.start(task);
    }
  }

  start(task) {
    this.running++;
    task.status = 'running';
    const controller = new AbortController();
    task.controller = controller;
    this.emit();
    let lastReceived = 0;
    let lastAt = Date.now()
    ;(async () => {
      try {
        let source = null;
        if (this.resolveSource) {
          source = await this.resolveLimiter.run(() => this.resolveSource(task));
          // 实际用的线路立刻记到任务上：下载中/失败/交接直链的列表行都要显示是哪条线下的
          //（非当前集会按默认规则换线，不能只靠完成时的 sourceLabel 补）。
          if (source?.label) { task.lineLabel = source.label; this.emit(); }
        }
        if (controller.signal.aborted) throw new EpisodeDownloadError('已取消下载', 'aborted')
        const result = await this.downloadOne(task, {
          signal: controller.signal,
          source,
          resolveLimiter: this.resolveLimiter,
          // 自动换线时 downloadEpisode 回调这里：立刻把任务标成新线路并刷新列表，
          // 下载中和最终失败行都显示实际在用的那条，不停在初次解析的旧线上。
          onSourceLabel: (label) => {
            if (!label) return
            task.lineLabel = label;
            this.emit();
          },
          onProgress: (p = {}) => {
            const now = Date.now();
            const received = Number(p.received) || 0;
            const dt = (now - lastAt) / 1000;
            if (dt > 0.1 && received > lastReceived) {
              const inst = (received - lastReceived) / dt;
              task.speedBps = task.speedBps ? task.speedBps * 0.6 + inst * 0.4 : inst;
              lastReceived = received;
              lastAt = now;
            }
            if (p.percent != null) task.percent = p.percent;
            if (p.received != null) task.received = p.received;
            if (p.total) task.total = p.total;
            this.emit();
          },
        });
        if (result?.needsUserClick || result?.nativeDownload) {
          // 只备好了直链、用户还没点：落 handed-off，绝不置 done/100%（实际写入 0 字节）。
          // 该状态不进去重名单，同一集可再排队/重试（enqueue 覆盖、retry 拉起）。
          task.status = 'handed-off';
          task.percent = 0;
          task.result = result || null;
          task.nativeUrl = result.directUrl || result.url || '';
          task.directUrl = task.nativeUrl;
          task.fileName = result.fileName || '';
          if (result?.sourceLabel) task.lineLabel = result.sourceLabel;
          else if (source?.label) task.lineLabel = source.label;
        } else if (result && result.size === 0) {
          // 以文件真正写完为准：写了 0 字节就不能报完成（2026-12-16 实测教训）。
          task.status = 'failed';
          task.error = '下载写入 0 字节，这集没有真正存下来，请重试。';
          task.result = result || null;
          if (result?.sourceLabel) task.lineLabel = result.sourceLabel;
          else if (source?.label) task.lineLabel = source.label;
        } else {
          task.status = 'done';
          task.percent = 100;
          task.result = result || null;
          task.fileName = result?.fileName || task.fileName || '';
          if (result?.sourceLabel) task.lineLabel = result.sourceLabel;
          else if (source?.label) task.lineLabel = source.label;
        }
      } catch (error) {
        // downloadEpisode 换线后失败时会在 error.sourceLabel 上带最后试过的线路，据此同步任务行。
        if (error?.sourceLabel) task.lineLabel = error.sourceLabel;
        if (error?.code === 'aborted' || error?.name === 'AbortError' || controller.signal.aborted) {
          task.status = 'cancelled';
        } else {
          task.status = 'failed';
          task.error = error?.message || String(error);
        }
      } finally {
        this.running--;
        task.controller = null;
        this.emit();
        this.pump();
        this.checkIdle();
      }
    })();
  }
}

export { EpisodeDownloadQueue as E, createSegmentLimiter as a, detectDownloadHost as b, createDirectorySinkFactory as c, downloadEpisode as d, episodeDownloadName as e, isDownloadableEpisode as f, isUsableMediaUrl as i, pickDownloadDirectory as p };
