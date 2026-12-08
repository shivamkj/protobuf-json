// Low-level protobuf wire format: varints, zigzag, fixed-width, length-delimited.
// The generated encoders/decoders call these methods directly.

export class ProtoError extends Error {
  override name = 'ProtoError'
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { ignoreBOM: true })

export class Writer {
  buf: Uint8Array
  view: DataView
  pos = 0
  private lo = 0
  private hi = 0

  constructor(initialSize = 256) {
    this.buf = new Uint8Array(initialSize)
    this.view = new DataView(this.buf.buffer)
  }

  reset(): void {
    this.pos = 0
    // Don't keep a huge buffer around forever after one big message.
    if (this.buf.length > 1 << 20) {
      this.buf = new Uint8Array(256)
      this.view = new DataView(this.buf.buffer)
    }
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.pos)
  }

  ensure(n: number): void {
    const need = this.pos + n
    if (need <= this.buf.length) return
    let cap = this.buf.length * 2
    while (cap < need) cap *= 2
    const next = new Uint8Array(cap)
    next.set(this.buf.subarray(0, this.pos))
    this.buf = next
    this.view = new DataView(next.buffer)
  }

  // ---- varints ----

  uint32(v: number): void {
    this.ensure(5)
    const b = this.buf
    let p = this.pos
    v >>>= 0
    while (v > 127) {
      b[p++] = (v & 127) | 128
      v >>>= 7
    }
    b[p++] = v
    this.pos = p
  }

  int32(v: number): void {
    v |= 0
    // Negative int32 is sign-extended to 64 bits (10 bytes) per the spec.
    if (v >= 0) this.uint32(v)
    else this.varint64(v >>> 0, 0xffffffff)
  }

  sint32(v: number): void {
    v |= 0
    this.uint32((v << 1) ^ (v >> 31))
  }

  varint64(lo: number, hi: number): void {
    this.ensure(10)
    const b = this.buf
    let p = this.pos
    lo >>>= 0
    hi >>>= 0
    while (hi) {
      b[p++] = (lo & 127) | 128
      lo = ((lo >>> 7) | (hi << 25)) >>> 0
      hi >>>= 7
    }
    while (lo > 127) {
      b[p++] = (lo & 127) | 128
      lo >>>= 7
    }
    b[p++] = lo
    this.pos = p
  }

  private split(v: bigint | number): void {
    const u = BigInt.asUintN(64, typeof v === 'bigint' ? v : BigInt(v))
    this.lo = Number(u & 0xffffffffn)
    this.hi = Number(u >> 32n)
  }

  uint64(v: bigint | number): void {
    this.split(v)
    this.varint64(this.lo, this.hi)
  }

  int64(v: bigint | number): void {
    this.split(v) // asUintN gives two's complement for negatives
    this.varint64(this.lo, this.hi)
  }

  sint64(v: bigint | number): void {
    const x = BigInt.asIntN(64, typeof v === 'bigint' ? v : BigInt(v))
    this.split((x << 1n) ^ (x >> 63n))
    this.varint64(this.lo, this.hi)
  }

  bool(v: boolean): void {
    this.ensure(1)
    this.buf[this.pos++] = v ? 1 : 0
  }

  // ---- fixed width (little endian) ----

  fixed32(v: number): void {
    this.ensure(4)
    const b = this.buf
    const p = this.pos
    b[p] = v
    b[p + 1] = v >>> 8
    b[p + 2] = v >>> 16
    b[p + 3] = v >>> 24
    this.pos = p + 4
  }

  sfixed32(v: number): void {
    this.fixed32(v)
  }

  fixed64(v: bigint | number): void {
    this.split(v)
    const hi = this.hi
    this.fixed32(this.lo)
    this.fixed32(hi)
  }

  sfixed64(v: bigint | number): void {
    this.fixed64(v)
  }

  float(v: number): void {
    this.ensure(4)
    this.view.setFloat32(this.pos, v, true)
    this.pos += 4
  }

  double(v: number): void {
    this.ensure(8)
    this.view.setFloat64(this.pos, v, true)
    this.pos += 8
  }

  // ---- length-delimited ----

  /** Reserve one byte for a length prefix; returns its position. */
  fork(): number {
    this.ensure(1)
    return this.pos++
  }

  /** Write the length prefix reserved by fork(), shifting the body if it needs more than one byte. */
  ldelim(start: number): void {
    const len = this.pos - start - 1
    if (len < 128) {
      this.buf[start] = len
      return
    }
    const n = len < 1 << 14 ? 2 : len < 1 << 21 ? 3 : len < 1 << 28 ? 4 : 5
    this.ensure(n - 1)
    const b = this.buf
    b.copyWithin(start + n, start + 1, this.pos)
    this.pos += n - 1
    let p = start
    let v = len
    while (v > 127) {
      b[p++] = (v & 127) | 128
      v >>>= 7
    }
    b[p] = v
  }

  bytes(v: Uint8Array): void {
    const n = v.length
    this.uint32(n)
    this.ensure(n)
    this.buf.set(v, this.pos)
    this.pos += n
  }

  string(v: string): void {
    const n = v.length
    const start = this.fork()
    this.ensure(n * 3) // worst case UTF-8 size for n UTF-16 code units
    if (n < 64) {
      // Hand-rolled UTF-8 is faster than encodeInto for short strings.
      const b = this.buf
      let p = this.pos
      for (let i = 0; i < n; i++) {
        let c = v.charCodeAt(i)
        if (c < 0x80) {
          b[p++] = c
        } else if (c < 0x800) {
          b[p++] = 0xc0 | (c >> 6)
          b[p++] = 0x80 | (c & 63)
        } else if ((c & 0xfc00) === 0xd800 && i + 1 < n && (v.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
          c = 0x10000 + ((c & 0x3ff) << 10) + (v.charCodeAt(++i) & 0x3ff)
          b[p++] = 0xf0 | (c >> 18)
          b[p++] = 0x80 | ((c >> 12) & 63)
          b[p++] = 0x80 | ((c >> 6) & 63)
          b[p++] = 0x80 | (c & 63)
        } else {
          if ((c & 0xf800) === 0xd800) c = 0xfffd // lone surrogate, same as TextEncoder
          b[p++] = 0xe0 | (c >> 12)
          b[p++] = 0x80 | ((c >> 6) & 63)
          b[p++] = 0x80 | (c & 63)
        }
      }
      this.pos = p
    } else {
      this.pos += textEncoder.encodeInto(v, this.buf.subarray(this.pos)).written
    }
    this.ldelim(start)
  }
}

export class Reader {
  readonly buf: Uint8Array
  readonly len: number
  pos = 0
  private lo = 0
  private hi = 0
  private _view: DataView | undefined

  constructor(buf: Uint8Array) {
    // Normalize subclasses (e.g. Node's Buffer) so bytes fields decode to plain Uint8Array.
    if (buf.constructor !== Uint8Array) buf = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    this.buf = buf
    this.len = buf.length
  }

  private get view(): DataView {
    return (this._view ??= new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength))
  }

  // ---- varints ----

  uint32(): number {
    const b = this.buf
    let p = this.pos
    let c = b[p++]
    let v = c & 127
    if (c & 128) {
      c = b[p++]
      v |= (c & 127) << 7
      if (c & 128) {
        c = b[p++]
        v |= (c & 127) << 14
        if (c & 128) {
          c = b[p++]
          v |= (c & 127) << 21
          if (c & 128) {
            c = b[p++]
            v |= (c & 15) << 28
            if (c & 128) {
              // Up to 5 more bytes (sign-extended negative int32); discard them.
              let i = 0
              while (b[p++] & 128) {
                if (++i === 5) throw new ProtoError('varint is too long')
              }
            }
          }
        }
      }
    }
    this.pos = p
    return v >>> 0
  }

  int32(): number {
    return this.uint32() | 0
  }

  sint32(): number {
    const v = this.uint32()
    return (v >>> 1) ^ -(v & 1)
  }

  private varint64(): void {
    const b = this.buf
    let p = this.pos
    let lo = 0
    let c: number
    for (let s = 0; s < 28; s += 7) {
      c = b[p++]
      lo |= (c & 127) << s
      if (!(c & 128)) {
        this.pos = p
        this.lo = lo >>> 0
        this.hi = 0
        return
      }
    }
    c = b[p++]
    lo |= (c & 15) << 28
    let hi = (c & 127) >> 4
    if (!(c & 128)) {
      this.pos = p
      this.lo = lo >>> 0
      this.hi = hi >>> 0
      return
    }
    for (let s = 3; s < 32; s += 7) {
      c = b[p++]
      hi |= (c & 127) << s
      if (!(c & 128)) {
        this.pos = p
        this.lo = lo >>> 0
        this.hi = hi >>> 0
        return
      }
    }
    throw new ProtoError('varint is too long')
  }

  uint64(): bigint {
    this.varint64()
    return this.hi === 0 ? BigInt(this.lo) : (BigInt(this.hi) << 32n) | BigInt(this.lo)
  }

  int64(): bigint {
    this.varint64()
    if (this.hi === 0) return BigInt(this.lo)
    return BigInt.asIntN(64, (BigInt(this.hi) << 32n) | BigInt(this.lo))
  }

  sint64(): bigint {
    const u = this.uint64()
    return (u >> 1n) ^ -(u & 1n)
  }

  bool(): boolean {
    return this.uint32() !== 0
  }

  // ---- fixed width ----

  fixed32(): number {
    const b = this.buf
    const p = this.pos
    this.pos = p + 4
    return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0
  }

  sfixed32(): number {
    return this.fixed32() | 0
  }

  fixed64(): bigint {
    const lo = this.fixed32()
    const hi = this.fixed32()
    return (BigInt(hi) << 32n) | BigInt(lo)
  }

  sfixed64(): bigint {
    return BigInt.asIntN(64, this.fixed64())
  }

  float(): number {
    const v = this.view.getFloat32(this.pos, true)
    this.pos += 4
    return v
  }

  double(): number {
    const v = this.view.getFloat64(this.pos, true)
    this.pos += 8
    return v
  }

  // ---- length-delimited ----

  /** Read a length prefix and return the absolute end position of the field. */
  end(): number {
    const e = this.uint32() + this.pos
    if (e > this.len) throw new ProtoError('length-delimited field runs past end of buffer')
    return e
  }

  bytes(): Uint8Array {
    const e = this.end()
    const out = this.buf.slice(this.pos, e)
    this.pos = e
    return out
  }

  string(): string {
    const e = this.end()
    const b = this.buf
    const p = this.pos
    this.pos = e
    if (e - p < 24) {
      // Short ASCII fast path; fall back to TextDecoder on any non-ASCII byte.
      let s = ''
      for (let i = p; i < e; i++) {
        const c = b[i]
        if (c > 127) return textDecoder.decode(b.subarray(p, e))
        s += String.fromCharCode(c)
      }
      return s
    }
    return textDecoder.decode(b.subarray(p, e))
  }

  skip(wireType: number): void {
    switch (wireType) {
      case 0:
        while (this.buf[this.pos++] & 128) {}
        break
      case 1:
        this.pos += 8
        break
      case 2:
        this.pos = this.end()
        break
      case 3: // deprecated groups: skip until the matching end-group tag
        for (;;) {
          if (this.pos >= this.len) throw new ProtoError('unterminated group')
          const t = this.uint32()
          if ((t & 7) === 4) break
          this.skip(t & 7)
        }
        break
      case 5:
        this.pos += 4
        break
      default:
        throw new ProtoError(`invalid wire type ${wireType} at offset ${this.pos}`)
    }
  }
}
