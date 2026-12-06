/**
 * Joining parts so that two different lists cannot make the same bytes.
 *
 * Concatenation is not injective. `"ab" + "c"` and `"a" + "bc"` are the same
 * string, so a signature over joined fields is a signature over an ambiguity
 * — and where the fields identify *what* is being signed, two different
 * things can share one signature and either can be presented as the other.
 *
 * Writing each part's length in front removes the ambiguity, because the
 * reader of the bytes could unambiguously take them apart again. Nothing
 * does; being able to is what makes the encoding safe.
 *
 * Lengths are in bytes rather than characters. A string's `length` counts
 * UTF-16 units, so "é" and a character outside the basic plane would be
 * measured wrongly, and a measurement that disagrees with what is hashed is
 * not a measurement.
 */
export function unambiguous(parts: readonly string[]): string {
  return parts.map((part) => `${String(Buffer.byteLength(part, "utf8"))}:${part}`).join("")
}
