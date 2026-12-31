// A jsonb label refuses U+0000 and unpaired surrogates (a paired one is a single code point to the
// `u` flag), and that one string takes the whole insert, every target's samples, down with it.
export function isStorable(text: string): boolean {
  return !/[\0\p{Cs}]/u.test(text);
}
