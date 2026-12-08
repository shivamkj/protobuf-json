// Compile-time checks only (run with tsc).
import { pb } from '.'

const M = pb.message({
  n: pb.int32(1),
  s: pb.string(2).optional(),
  big: pb.int64(3),
  o: pb.oneof({ a: pb.string(4), b: pb.bool(5) })
})

type M = pb.Infer<typeof M>
const m: M = M.decode(new Uint8Array())
const n: number = m.n
const s: string | undefined = m.s
const big: bigint = m.big
if (m.o?.case === 'b') {
  const b: boolean = m.o.value
  void b
}

M.encode({}) // every field may be omitted on encode
// @ts-expect-error wrong type
M.encode({ n: '1' })
// @ts-expect-error int64 is bigint
M.encode({ big: 1 })
// @ts-expect-error unknown oneof case
M.encode({ o: { case: 'c', value: 1 } })
// @ts-expect-error value doesn't match case
M.encode({ o: { case: 'a', value: true } })
// @ts-expect-error optional() can't be used inside oneof
pb.oneof({ x: pb.int32(9).optional() })

void n
void s
void big
