import { pb } from './src/index.ts'

const Role = {
  UNKNOWN: 0,
  ADMIN: 1,
  MEMBER: 2
} as const

const Address = pb.message({
  street: pb.string(1),
  city: pb.string(2),
  zip: pb.string(3).optional()
})

const User = pb.message({
  id: pb.uint64(1),
  name: pb.string(2),
  email: pb.string(3).optional(),
  age: pb.int32(4),
  role: pb.enum(5, Role),
  tags: pb.string(6).repeated(),
  scores: pb.double(7).repeated(), // packed by default
  address: pb.message(8, Address),
  pastAddresses: pb.message(9, Address).repeated(),
  attributes: pb.map(10, 'string', 'string'),
  contact: pb.oneof({
    phone: pb.string(11),
    telegramId: pb.int64(12)
  }),
  avatar: pb.bytes(13)
})

// Like z.infer: the decoded shape.
type User = pb.Infer<typeof User>

const bytes = User.encode({
  id: 42n,
  name: 'Ada',
  role: Role.ADMIN,
  tags: ['math', 'engines'],
  address: { street: "12 St James's Sq", city: 'London' },
  attributes: new Map([['lang', 'en']]),
  contact: { case: 'phone', value: '+44 20 0000 0000' }
})

const user: User = User.decode(bytes)
console.log(bytes.length, 'bytes')
console.log(user)

if (user.contact?.case === 'phone') console.log('phone:', user.contact.value) // narrowed to string

// Recursive messages: annotate the type and reference the schema lazily.
interface TreeNode {
  label: string
  children: TreeNode[]
}
const TreeNode: pb.MessageSchema<TreeNode> = pb.message({
  label: pb.string(1),
  children: pb.message(2, () => TreeNode).repeated()
})
console.log(TreeNode.decode(TreeNode.encode({ label: 'root', children: [{ label: 'leaf', children: [] }] })))

// Or compile explicitly, like fast-json-stringify:
const { encode, decode } = pb.compile(Address)
console.log(decode(encode({ street: 'x', city: 'y' })))

// Same schema, JSON on the wire. Values in and out are identical.
console.log(User.encodeJSON(user))
pb.configure({ format: 'json' }) // or: globalThis.__PB_FORMAT__ = 'json'
const jsonBytes = User.encode(user)
console.log(User.contentType, jsonBytes.length, 'bytes as JSON')
console.log(User.decode(jsonBytes).id === user.id) // decode auto-detects the format
