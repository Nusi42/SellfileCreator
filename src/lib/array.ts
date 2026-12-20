/**
 * arraysEqual
 *
 * THE element-wise array equality: same length and strict equality at every index, so
 * order matters. Intended for primitive value arrays (ids, stat variants, tags); callers
 * that need a custom element comparison or order-insensitive matching write their own.
 */
export function arraysEqual<T>(left: readonly T[], right: readonly T[]): boolean {
  // A shared reference is trivially equal and skips the walk.
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/**
 * optionalArraysEqual
 *
 * `arraysEqual` for optional arrays where ABSENT is its own state: two absent arrays are
 * equal, an absent array never equals a present one (not even an empty one). Callers that
 * treat absent as empty pass `?? []` to `arraysEqual` instead.
 */
export function optionalArraysEqual<T>(
  left: readonly T[] | undefined,
  right: readonly T[] | undefined,
): boolean {
  // Both absent: same state. Exactly one absent: different states.
  if (!left || !right) return left === right
  return arraysEqual(left, right)
}
