// Cross-checks wire compatibility with protobufjs in both directions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import protobuf from 'protobufjs'
import { pb, ProtoError } from '../src/index.ts'

const proto = protobuf.parse(`
syntax = "proto3";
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
}`).root
const PAll = proto.lookupType('All')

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
  bigNo: pb.int32(536870911)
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
    bigNo: i32()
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
    bigNo: o.bigNo ?? 0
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
