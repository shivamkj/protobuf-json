import protobuf from 'protobufjs'
import { pb } from '../src/index.ts'

const root = protobuf.parse(`syntax = "proto3";
message Addr { string street = 1; string city = 2; }
message User { uint32 id = 1; string name = 2; string email = 3; int32 age = 4; repeated string tags = 5;
  repeated int32 scores = 6; Addr addr = 7; bool active = 8; double balance = 9; }`).root
const PUser = root.lookupType('User')

const Addr = pb.message({ street: pb.string(1), city: pb.string(2) })
const User = pb.message({
  id: pb.uint32(1),
  name: pb.string(2),
  email: pb.string(3),
  age: pb.int32(4),
  tags: pb.string(5).repeated(),
  scores: pb.int32(6).repeated(),
  addr: pb.message(7, Addr),
  active: pb.bool(8),
  balance: pb.double(9)
})

const v = {
  id: 123456,
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  age: 36,
  tags: ['math', 'poetry', 'engines'],
  scores: [1, 2, 3, 400, 50000, -7],
  addr: { street: "12 St James's Square", city: 'London' },
  active: true,
  balance: 1234.5
}
const pv = PUser.fromObject(v)
const bytes = User.encode(v)

function bench(name: string, fn: () => unknown, n = 1_000_000) {
  for (let i = 0; i < 100_000; i++) fn()
  const t = performance.now()
  for (let i = 0; i < n; i++) fn()
  const ms = performance.now() - t
  console.log(`${name.padEnd(28)} ${(((n / ms) * 1000) / 1e6).toFixed(2)}M ops/s`)
}
const json = JSON.stringify(v)
const te = new TextEncoder()
const td = new TextDecoder()
const jsonBytes = te.encode(json)

console.log(
  `size: proto=${bytes.length}B json=${jsonBytes.length}B (${((bytes.length / jsonBytes.length) * 100).toFixed(0)}%)`
)

bench('encode  protobuf-json', () => User.encode(v))
bench('encode  protobufjs', () => PUser.encode(pv).finish())
bench('encode  JSON (str)', () => JSON.stringify(v))
bench('encode  JSON (bytes)', () => te.encode(JSON.stringify(v)))
bench('encode  protobuf-json JSON', () => User.encodeJSON(v))
bench('decode  protobuf-json', () => User.decode(bytes))
bench('decode  protobufjs', () => PUser.decode(bytes))
bench('decode  JSON (str)', () => JSON.parse(json))
bench('decode  JSON (bytes)', () => JSON.parse(td.decode(jsonBytes)))
bench('decode  protobuf-json JSON', () => User.decodeJSON(json))
