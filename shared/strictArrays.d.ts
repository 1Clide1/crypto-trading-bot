/** Without this, everything in a list that `Array.isArray` finds has the type any. */
interface ArrayConstructor {
  isArray(value: unknown): value is unknown[]
}
