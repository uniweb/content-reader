/**
 * Divider block extension — a thematic break carrying an attribute block.
 *
 * `divider` has a live `type` attribute (kit's renderer switches on `hr` vs
 * `dots`), but until now no markdown spelling could set it: `---`, `***` and
 * `___` all produce the same node, so a file author could not write a dots
 * divider at all. That is not an exotic gap — the visual editor's divider
 * DEFAULTS to dots, so it describes most editor-authored dividers, every one of
 * which degraded to a plain rule on the way through a file.
 *
 *     ---{type=dots}      → divider { type: "dots" }
 *     ***{type=dots}      → same; all three break spellings accept the block
 *     ---                 → untouched: marked's own `hr`, as before
 *
 * DELIBERATELY NOT overloading the existing spellings. Making `***` mean "dots"
 * would have cost no tokenizer at all — the raw token is right there — and it is
 * the wrong trade: CommonMark defines the three as identical, authors type them
 * interchangeably as a house style, and a document's rendering would start
 * depending on a choice writers reasonably consider free. A visible attribute is
 * the framework's existing way to say something extra (`## H {#id}`,
 * `![](x){role=icon}`), and it is the one that cannot surprise anyone.
 *
 * Strictly additive: the tokenizer matches ONLY when an attribute block follows,
 * so every existing divider keeps taking marked's path and no stored content
 * changes meaning.
 */

import { parseAttributeString as parseAttributes } from './attributes.js'

// A thematic break (3+ of -, * or _, optionally spaced) followed on the SAME
// line by an attribute block. Anchored at position 0 — this runs as a block
// tokenizer, so a mid-source match would split a paragraph.
const BREAK_WITH_ATTRS = /^ {0,3}((?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})\{([^}\n]*)\}[ \t]*(?:\n|$)/

export function createDividerExtension() {
  return {
    name: 'dividerBlock',
    level: 'block',
    // No `start`. marked calls a block extension's `start` only to cut a paragraph short, at the index
    // it returns, and hands it the paragraph from its SECOND character. So a `0` cut after the first
    // one: `x#> label` read as "x" and a label, and an escaped `\#> label` as a backslash and a label.
    // ⛔ Until 2026-12-09 each of these blocks returned `0` where its pattern matched, on the belief
    // that it saw a block's own start. The tokenizer still runs where every block starts; as before,
    // none of these interrupts a paragraph at a later line.
    tokenizer(src) {
      const m = BREAK_WITH_ATTRS.exec(src)
      if (!m) return // no attribute block → leave it to marked's `hr`
      const attrs = m[2] ? parseAttributes(m[2]) : null
      if (!attrs || Object.keys(attrs).length === 0) return // `---{}` is just a rule
      return {
        type: 'dividerBlock',
        raw: m[0],
        attrs
      }
    }
  }
}

export default createDividerExtension
