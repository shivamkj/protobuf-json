# proto-schema

Declare protobuf messages in TypeScript, Zod-style, and get compiled encode/decode
functions (codegen like fast-json-stringify). No `.proto` files, no build step.

```ts
import { pb } from './src'

const User = pb.message({
  id: pb.uint64(1),
  name: pb.string(2),
  email: pb.string(3).optional(),
  tags: pb.string(4).repeated(),
  address: pb.message(5, Address),
  attrs: pb.map(6, 'string', 'int32'),
  contact: pb.oneof({ phone: pb.string(7), userId: pb.int64(8) })
})
type User = pb.Infer<typeof User>

const bytes = User.encode({ id: 1n, name: 'Ada' }) // Uint8Array
const user = User.decode(bytes) // User
const { encode, decode } = pb.compile(User) // explicit compile
```

## Type mapping

| proto                                                   | TypeScript                                  |
| ------------------------------------------------------- | ------------------------------------------- |
| double, float, int32, uint32, sint32, fixed32, sfixed32 | `number`                                    |
| int64, uint64, sint64, fixed64, sfixed64                | `bigint`                                    |
| bool / string / bytes                                   | `boolean` / `string` / `Uint8Array`         |
| enum (`pb.enum(n, MyEnum)`)                             | the enum's number values                    |
| message field                                           | `T \| undefined`                            |
| `.optional()`                                           | `T \| undefined` (proto3 explicit presence) |
| `.repeated()`                                           | `T[]` (numeric types packed by default)     |
| `pb.map(n, key, value)`                                 | `Map<K, V>`                                 |
| `pb.oneof({...})`                                       | `{ case: "name"; value: T } \| undefined`   |

Decoding fills in proto3 defaults (`0`, `""`, `[]`, ...). Encoding accepts any
subset of fields and skips default values, as proto3 does.

## Recursive messages

```ts
interface TreeNode {
  label: string
  children: TreeNode[]
}
const TreeNode: pb.MessageSchema<TreeNode> = pb.message({
  label: pb.string(1),
  children: pb.message(2, () => TreeNode).repeated()
})
```

## Notes

- Uses `new Function` for codegen, so it won't run where eval is blocked
  (Cloudflare Workers, strict CSP pages).
- Encoding trusts the TypeScript types; it doesn't validate values at runtime.
- proto2 features (required, defaults, extensions, groups) aren't supported; groups are skipped on decode.

`npm test` cross-checks wire compatibility against protobufjs in both directions.
