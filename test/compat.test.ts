// Cross-checks wire compatibility with protobufjs in both directions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import protobuf from 'protobufjs'
import { pb, ProtoError } from '../src/index.ts'

const proto = protobuf.parse(`
syntax = "proto3";
enum Color { RED = 0; GREEN = 1; BLUE = 2; }
message Inner { string s = 1; sint64 z = 2; }
message All {
  double d = 1; float f = 2; int32 i32 = 3; uint32 u32 = 4; sint32 s32 = 5;
  fixed32 fx32 = 6; sfixed32 sfx32 = 7; int64 i64 = 8; uint64 u64 = 9; sint64 s64 = 10;
  fixed64 fx64 = 11; sfixed64 sfx64 = 12; bool b = 13; string str = 14; bytes by = 15;
  optional int32 opt = 16;
  repeated int32 ri32 = 17; repeated sint64 rs64 = 18; repeated string rstr = 19;
  repeated double rd = 20 [packed = false];
  Inner inner = 21; repeated Inner inners = 22;
  map<string, int32> m1 = 23; map<int64, Inner> m2 = 24;
  oneof pick { string ps = 25; Inner pm = 26; }
  int32 big_no = 536870911;
  Color c = 27; repeated Color rc = 28;
}`).root
const PAll = proto.lookupType('All')

const Color = { RED: 0, GREEN: 1, BLUE: 2 } as const
const Inner = pb.message({ s: pb.string(1), z: pb.sint64(2) })
const All = pb.message({
  d: pb.double(1),
  f: pb.float(2),
  i32: pb.int32(3),
  u32: pb.uint32(4),
  s32: pb.sint32(5),
  fx32: pb.fixed32(6),
  sfx32: pb.sfixed32(7),
  i64: pb.int64(8),
  u64: pb.uint64(9),
  s64: pb.sint64(10),
  fx64: pb.fixed64(11),
  sfx64: pb.sfixed64(12),
  b: pb.bool(13),
  str: pb.string(14),
  by: pb.bytes(15),
  opt: pb.int32(16).optional(),
  ri32: pb.int32(17).repeated(),
  rs64: pb.sint64(18).repeated(),
  rstr: pb.string(19).repeated(),
  rd: pb.double(20).repeated({ packed: false }),
  inner: pb.message(21, Inner),
  inners: pb.message(22, Inner).repeated(),
  m1: pb.map(23, 'string', 'int32'),
  m2: pb.map(24, 'int64', Inner),
  pick: pb.oneof({ ps: pb.string(25), pm: pb.message(26, Inner) }),
  bigNo: pb.int32(536870911),
  c: pb.enum(27, Color),
  rc: pb.enum(28, Color).repeated()
})
type All = pb.Infer<typeof All>

// --- random value generators ---
const rnd = (n: number) => Math.floor(Math.random() * n)
const pick = <T>(xs: T[]) => xs[rnd(xs.length)]
const i32 = () => pick([0, 1, -1, 127, 128, 2147483647, -2147483648, rnd(2 ** 31) - 2 ** 30])
const u32 = () => pick([0, 1, 127, 128, 16383, 16384, 4294967295, rnd(2 ** 32)])
const r64 = () => BigInt(rnd(2 ** 31)) * BigInt(rnd(2 ** 31)) * (Math.random() < 0.5 ? -1n : 1n)
const i64 = () => pick([0n, 1n, -1n, 2n ** 63n - 1n, -(2n ** 63n), r64()])
const u64 = () => pick([0n, 1n, 2n ** 64n - 1n, 2n ** 32n, BigInt.asUintN(64, r64())])
const str = () =>
  pick(['', 'a', 'héllo', '日本語', 'emoji 😀👍', 'x'.repeat(200), 'é'.repeat(100), '\ud800 lone', '\uFEFFbom'])
const f32 = (x: number) => Math.fround(x)
const inner = () => ({ s: str(), z: i64() })

function randomAll(): All {
  return {
    d: pick([0, 1.5, -1e300, NaN, Infinity, Math.random()]),
    f: f32(pick([0, 1.5, -3.25, Math.random()])),
    i32: i32(),
    u32: u32(),
    s32: i32(),
    fx32: u32(),
    sfx32: i32(),
    i64: i64(),
    u64: u64(),
    s64: i64(),
    fx64: u64(),
    sfx64: i64(),
    b: Math.random() < 0.5,
    str: str(),
    by: new Uint8Array(Array.from({ length: rnd(300) }, () => rnd(256))),
    opt: pick([undefined, 0, 5, -5]),
    ri32: Array.from({ length: rnd(50) }, i32),
    rs64: Array.from({ length: rnd(10) }, i64),
    rstr: Array.from({ length: rnd(5) }, str),
    rd: Array.from({ length: rnd(5) }, Math.random),
    inner: Math.random() < 0.5 ? undefined : inner(),
    inners: Array.from({ length: rnd(4) }, inner),
    m1: new Map(Array.from({ length: rnd(4) }, () => [str(), i32()] as [string, number])),
    m2: new Map(Array.from({ length: rnd(3) }, () => [i64(), inner()] as [bigint, { s: string; z: bigint }])),
    pick: pick<All['pick']>([undefined, { case: 'ps', value: str() }, { case: 'pm', value: inner() }]),
    bigNo: i32(),
    c: pick([0, 1, 2] as const),
    rc: Array.from({ length: rnd(4) }, () => pick([0, 1, 2] as const))
  }
}

// Normalize protobufjs toObject output into our shape for comparison.
function fromPbjs(o: any): All {
  const big = (v: any) => BigInt(v ?? 0)
  const inn = (x: any) => ({ s: x.s ?? '', z: big(x.z) })
  return {
    d: o.d ?? 0,
    f: o.f ?? 0,
    i32: o.i32 ?? 0,
    u32: o.u32 ?? 0,
    s32: o.s32 ?? 0,
    fx32: o.fx32 ?? 0,
    sfx32: o.sfx32 ?? 0,
    i64: big(o.i64),
    u64: big(o.u64),
    s64: big(o.s64),
    fx64: big(o.fx64),
    sfx64: big(o.sfx64),
    b: o.b ?? false,
    str: o.str ?? '',
    by: new Uint8Array(o.by ?? []),
    opt: o.opt ?? undefined,
    ri32: o.ri32 ?? [],
    rs64: (o.rs64 ?? []).map(big),
    rstr: o.rstr ?? [],
    rd: o.rd ?? [],
    inner: o.inner ? inn(o.inner) : undefined,
    inners: (o.inners ?? []).map(inn),
    m1: new Map(Object.entries(o.m1 ?? {})),
    m2: new Map(Object.entries(o.m2 ?? {}).map(([k, v]) => [BigInt(k), inn(v)])),
    pick: o.ps !== undefined ? { case: 'ps', value: o.ps } : o.pm ? { case: 'pm', value: inn(o.pm) } : undefined,
    bigNo: o.bigNo ?? 0,
    c: o.c ?? 0,
    rc: o.rc ?? []
  }
}

function toPbjs(v: All): any {
  const s = (x: bigint) => x.toString()
  const inn = (x: { s: string; z: bigint }) => ({ s: x.s, z: s(x.z) })
  return {
    ...v,
    i64: s(v.i64),
    u64: s(v.u64),
    s64: s(v.s64),
    fx64: s(v.fx64),
    sfx64: s(v.sfx64),
    rs64: v.rs64.map(s),
    inner: v.inner && inn(v.inner),
    inners: v.inners.map(inn),
    m1: Object.fromEntries(v.m1),
    m2: Object.fromEntries([...v.m2].map(([k, x]) => [s(k), inn(x)])),
    pick: undefined,
    ps: v.pick?.case === 'ps' ? v.pick.value : undefined,
    pm: v.pick?.case === 'pm' ? inn(v.pick.value) : undefined
  }
}

const opts = { longs: String, bytes: Array, defaults: false, oneofs: false }
// TextEncoder turns lone surrogates into U+FFFD, so compare against that.
const wellFormed = (s: string) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(new TextEncoder().encode(s))
function expected(v: All): All {
  const inn = (x: any) => x && { ...x, s: wellFormed(x.s) }
  return {
    ...v,
    str: wellFormed(v.str),
    rstr: v.rstr.map(wellFormed),
    inner: inn(v.inner),
    inners: v.inners.map(inn),
    m1: new Map([...v.m1].map(([k, x]) => [wellFormed(k), x])),
    m2: new Map([...v.m2].map(([k, x]) => [k, inn(x)])),
    pick:
      v.pick &&
      (v.pick.case === 'ps'
        ? { case: 'ps', value: wellFormed(v.pick.value) }
        : { case: 'pm', value: inn(v.pick.value) })
  }
}

test('ours -> protobufjs and roundtrip', () => {
  for (let n = 0; n < 2000; n++) {
    const v = randomAll()
    const bytes = All.encode(v)
    assert.deepStrictEqual(All.decode(bytes), expected(v))
    assert.deepStrictEqual(fromPbjs(PAll.toObject(PAll.decode(bytes), opts)), expected(v))
  }
})

test('protobufjs -> ours', () => {
  for (let n = 0; n < 2000; n++) {
    const v = randomAll()
    // protobufjs writes lone surrogates as invalid UTF-8; skip those samples.
    if (JSON.stringify(toPbjs(v)).includes('\\ud800')) continue
    const bytes = PAll.encode(PAll.fromObject(toPbjs(v))).finish()
    assert.deepStrictEqual(All.decode(bytes), expected(v))
  }
})

test('unknown fields are skipped', () => {
  const Small = pb.message({ str: pb.string(14) })
  const bytes = All.encode({ ...randomAll(), str: 'kept' })
  assert.deepStrictEqual(Small.decode(bytes), { str: 'kept' })
})

test('truncated input throws instead of returning garbage', () => {
  const bytes = All.encode({ str: 'hello world', inner: { s: 'abc', z: 5n }, ri32: [1, 2, 3] })
  // Cutting exactly between fields is valid protobuf, so skip those offsets.
  const fieldBoundaries = new Set([
    All.encode({ str: 'hello world' }).length,
    All.encode({ str: 'hello world', ri32: [1, 2, 3] }).length
  ])
  for (let cut = 1; cut < bytes.length; cut++) {
    if (fieldBoundaries.has(cut)) continue
    assert.throws(
      () => All.decode(bytes.subarray(0, cut)),
      (e: unknown) => e instanceof ProtoError || e instanceof RangeError
    )
  }
})

test('large nested messages (multi-byte length prefixes)', () => {
  const v = {
    str: 'x'.repeat(100_000),
    inners: Array.from({ length: 1000 }, (_, i) => ({ s: 'y'.repeat(i), z: BigInt(i) }))
  }
  const out = All.decode(All.encode(v))
  assert.equal(out.str.length, 100_000)
  assert.equal(out.inners[999].s.length, 999)
  assert.deepStrictEqual(fromPbjs(PAll.toObject(PAll.decode(All.encode(v)), opts)).inners, out.inners)
})

test('invalid schemas are rejected at definition time', () => {
  assert.throws(() => pb.message({ a: pb.int32(1), b: pb.string(1) }), /used by both/)
  assert.throws(() => pb.int32(0), RangeError)
  assert.throws(() => pb.int32(19000), RangeError)
})

// --- JSON format ---

const jsonOpts = { longs: String, enums: String, bytes: String, json: true, defaults: false, oneofs: false }
const hasLoneSurrogate = (v: All) => JSON.stringify(toPbjs(v)).includes('\\ud800')

test('JSON: ours == protobufjs toJSON output', () => {
  for (let n = 0; n < 2000; n++) {
    const v = randomAll()
    const theirs = PAll.toObject(PAll.decode(All.encodeBinary(v)), jsonOpts)
    assert.deepStrictEqual(JSON.parse(All.encodeJSON(expected(v))), JSON.parse(JSON.stringify(theirs)))
  }
})

test('JSON: protobufjs -> ours', () => {
  for (let n = 0; n < 2000; n++) {
    const v = randomAll()
    const json = JSON.stringify(PAll.toObject(PAll.decode(All.encodeBinary(v)), jsonOpts))
    assert.deepStrictEqual(All.decodeJSON(json), expected(v))
  }
})

test('JSON: ours -> protobufjs fromObject', () => {
  for (let n = 0; n < 2000; n++) {
    const v = randomAll()
    if (hasLoneSurrogate(v)) continue
    const bytes = PAll.encode(PAll.fromObject(JSON.parse(All.encodeJSON(v)))).finish()
    assert.deepStrictEqual(All.decodeBinary(bytes), expected(v))
  }
})

test('JSON: roundtrip keeps every value', () => {
  for (let n = 0; n < 2000; n++) {
    const v = randomAll()
    assert.deepStrictEqual(All.decodeJSON(All.encodeJSON(v)), v)
  }
})

test('JSON: defaults are omitted, enums use names', () => {
  assert.equal(All.encodeJSON({}), '{}')
  assert.equal(All.encodeJSON({ i32: 0, str: '', by: new Uint8Array(), ri32: [], m1: new Map() }), '{}')
  assert.equal(All.encodeJSON({ opt: 0, c: Color.BLUE }), '{"opt":0,"c":"BLUE"}')
  assert.equal(All.encodeJSON({ c: 7 as any }), '{"c":7}') // unknown enum value stays numeric
  assert.equal(All.encodeJSON({ pick: { case: 'ps', value: '' } }), '{"ps":""}')
  assert.equal(
    All.encodeJSON({ i64: -5n, d: NaN, by: new Uint8Array([251, 255]) }),
    '{"d":"NaN","i64":"-5","by":"+/8="}'
  )
})

test('JSON: accepts the lenient inputs the spec allows', () => {
  const out = All.decodeJSON({
    i32: '-12',
    u32: 1e3,
    i64: 42,
    u64: '18446744073709551615',
    d: '1.5',
    f: 'Infinity',
    by: '-_8', // URL-safe alphabet, no padding
    c: 2,
    rc: ['GREEN', 0],
    str: null, // null means default
    inner: null,
    m2: { '-1': {} },
    unknownField: { ignored: true }
  })
  assert.equal(out.i32, -12)
  assert.equal(out.u32, 1000)
  assert.equal(out.i64, 42n)
  assert.equal(out.u64, 2n ** 64n - 1n)
  assert.equal(out.d, 1.5)
  assert.equal(out.f, Infinity)
  assert.deepStrictEqual(out.by, new Uint8Array([251, 255]))
  assert.equal(out.c, 2)
  assert.deepStrictEqual(out.rc, [1, 0])
  assert.equal(out.str, '')
  assert.equal(out.inner, undefined)
  assert.deepStrictEqual(out.m2, new Map([[-1n, { s: '', z: 0n }]]))
})

test('JSON: invalid input throws ProtoError', () => {
  const bad: unknown[] = [
    '{',
    '[]',
    'null',
    { i32: 1.5 },
    { i32: 2 ** 31 },
    { u32: -1 },
    { i64: '1.5' },
    { u64: '-1' },
    { i64: '9223372036854775808' },
    { f: 1e300 },
    { b: 'true' },
    { str: 5 },
    { by: 'not base64!' },
    { c: 'PURPLE' },
    { ri32: 5 },
    { m1: [] },
    { inner: 'x' },
    { ps: 'a', pm: {} }
  ]
  for (const input of bad) {
    assert.throws(() => All.decodeJSON(input as any), ProtoError, JSON.stringify(input))
  }
})

test('JSON: field names on Object.prototype are not read from the prototype', () => {
  const M = pb.message({ toString: pb.string(1), constructor: pb.int32(2) })
  assert.equal(M.encodeJSON({} as any), '{}')
  assert.equal(M.encodeBinary({} as any).length, 0)
  assert.deepStrictEqual(M.decodeJSON('{}'), { toString: '', constructor: 0 })
})

test('JSON: oneof case names must not collide with field names', () => {
  assert.throws(() => pb.message({ a: pb.string(1), o: pb.oneof({ a: pb.int32(2) }) }), /JSON name "a"/)
})

test('base64 fallback matches Buffer', async () => {
  const { base64Encode, base64Decode } = await import('../src/json.ts')
  for (let len = 0; len < 40; len++) {
    const b = new Uint8Array(Array.from({ length: len }, () => rnd(256)))
    const std = Buffer.from(b).toString('base64')
    assert.equal(base64Encode(b), std)
    assert.deepStrictEqual(base64Decode(std), b)
    assert.deepStrictEqual(base64Decode(Buffer.from(b).toString('base64url')), b)
  }
  assert.equal(base64Decode('a'), undefined)
  assert.equal(base64Decode('ab$='), undefined)
})

// --- format switching ---

test('format: global flag, configure, per-schema and per-call overrides', () => {
  const v = { str: 'hi', i64: 3n }
  const isJSON = (b: Uint8Array) => b[0] === 0x7b
  try {
    assert.equal(All.format, 'binary')
    assert.equal(All.contentType, 'application/x-protobuf')
    assert.ok(!isJSON(All.encode(v)))

    globalThis.__PB_FORMAT__ = 'json'
    assert.equal(All.contentType, 'application/json')
    assert.equal(new TextDecoder().decode(All.encode(v)), '{"i64":"3","str":"hi"}')
    assert.ok(!isJSON(All.encode(v, { format: 'binary' })))

    pb.configure({ format: 'binary' })
    assert.equal(globalThis.__PB_FORMAT__, 'binary')
    assert.ok(!isJSON(All.encode(v)))
    assert.ok(isJSON(All.encode(v, { format: 'json' })))

    const JsonInner = pb.message({ s: pb.string(1) }, { format: 'json' })
    assert.equal(JsonInner.contentType, 'application/json')
    assert.ok(isJSON(JsonInner.encode({ s: 'x' })))

    assert.throws(() => pb.configure({ format: 'xml' as any }), TypeError)
    assert.throws(() => pb.message({}, { format: 'xml' as any }), TypeError)
  } finally {
    pb.configure({ format: undefined })
  }
  assert.equal(pb.defaultFormat(), 'binary')
})

test('format: decode auto-detects regardless of the flag', () => {
  for (let n = 0; n < 500; n++) {
    const v = randomAll()
    const bin = All.encode(v, { format: 'binary' })
    const json = All.encode(v, { format: 'json' })
    assert.deepStrictEqual(All.decode(bin), expected(v))
    assert.deepStrictEqual(All.decode(json), v)
    assert.deepStrictEqual(All.decode(json.slice().buffer), v) // ArrayBuffer
    assert.deepStrictEqual(All.decode(All.encodeJSON(v)), v) // string
  }
  assert.throws(() => All.decode(new Uint8Array([0x7b, 0xff])), ProtoError)
})

test('JSON: "__proto__" map key is plain data', () => {
  const v = { m1: new Map([['__proto__', 7]]) }
  const json = All.encodeJSON(v)
  assert.equal(json, '{"m1":{"__proto__":7}}')
  assert.deepStrictEqual(All.decodeJSON(json).m1, v.m1)
})
