/**
 * @fileoverview Marked extensions for LaTeX math syntax.
 *
 * Recognises three forms (Pandoc / GitHub / VS Code / Jupyter / Obsidian):
 *   $x^2$              → inline math
 *   $$ ... $$          → display math (block when on its own line,
 *                        inline display when mid-paragraph)
 *   ```math ... ```    → fenced display math (handled in block.js, not here,
 *                        because marked's built-in code fencer captures it)
 *
 * Each tokenizer calls `latexToMathML()` and attaches `latex` + `mathml`
 * to the token. The per-token MathML is what rides through the content
 * pipeline into kit's HTML renderers at runtime.
 *
 * Pandoc disambiguation rules for `$...$`:
 *   1. Body does not begin or end with whitespace.
 *   2. Closing `$` is not immediately followed by a digit
 *      (so `It costs $5 and $10` stays prose).
 *   3. `\$` is a literal dollar sign — handled by marked's built-in
 *      escape tokenizer, which consumes `\$` before this extension runs.
 */

import { latexToMathML } from '../math/index.js'

// Block display: $$...$$ spanning one or more lines, terminated by a newline
// or end-of-input. Optionally followed by a `{#id ...attrs}` block on the
// closing line — that's the cross-reference label form, picked up by the
// xref-registry. marked's block lexer calls this against the remaining
// source starting at the current block boundary.
const BLOCK_DISPLAY = /^\$\$([\s\S]+?)\$\$(?:\s*\{([^}]+)\})?(?:\s*\n|\s*$)/

// Inline display: $$...$$ within a paragraph, no newlines in body.
const INLINE_DISPLAY = /^\$\$([^$\n]+?)\$\$/

// Inline math: $X$ with Pandoc disambiguation — no whitespace adjacent to
// delimiters, and the closing $ is not followed by a digit. Lookaheads/
// lookbehinds encode rules 1–2; backslash-escape handling (rule 3) is delegated
// to marked's built-in escape tokenizer. The body may wrap onto the next line,
// as it may in Pandoc: an inline token only ever sees one paragraph, and a formula
// in hard-wrapped prose used to print as its raw LaTeX, dollars and all.
const INLINE_MATH = /^\$(?!\s)([^$]+?)(?<!\s)\$(?!\d)/

export function createBlockMathExtension() {
  return {
    name: 'mathBlock',
    level: 'block',
    // No `start`. marked calls a block extension's `start` only to cut a paragraph short, at the index
    // it returns, and hands it the paragraph from its SECOND character. So a `0` cut after the first
    // one: `x#> label` read as "x" and a label, and an escaped `\#> label` as a backslash and a label.
    // ⛔ Until 2026-12-09 each of these blocks returned `0` where its pattern matched, on the belief
    // that it saw a block's own start. The tokenizer still runs where every block starts; as before,
    // none of these interrupts a paragraph at a later line.
    tokenizer(src) {
      if (!src.startsWith('$$')) return
      const m = BLOCK_DISPLAY.exec(src)
      if (!m) return
      const latex = m[1].trim()
      const attrString = m[2]
      const attrs = attrString ? parseAttributes(attrString) : null
      return {
        type: 'mathBlock',
        raw: m[0],
        latex,
        mathml: latexToMathML(latex, { display: true }),
        ...(attrs && Object.keys(attrs).length > 0 ? { attrs } : {}),
      }
    },
  }
}

// Minimal attribute parser for `{#id key=value .class}` blocks. A
// stripped-down mirror of parseAttributeString from attributes.js — kept
// inline here so the math extension stays free of cross-imports during
// SSR bundling. Recognized forms:
//   #id            -> attrs.id = 'id'
//   key=value      -> attrs.key = 'value' (quotes optional)
//   key:value      -> same; `:` is an accepted alias for `=`
//   key            -> attrs.key = true (boolean flag)
// Pairs separate on whitespace, a comma, or both. A leading dot is part of the
// NAME, not a CSS class: `{.featured}` is the boolean attribute '.featured'.
//
// MIRROR: the accepted syntax must match parseAttributeString in
// attributes.js — see the rationale in that file's header. A change to one
// without the other means `{a:1}` works on an image and silently does not on
// a display-math block. tests/attributes.test.js pins the two together.
export function parseAttributes(s) {
  const attrs = {}
  const re =
    /(?:#([\w-]+))|(?:((?:\.[\w-]+)+|[\w-]+)[=:]("[^"]*"|'[^']*'|[\w-]+))|(?:((?:\.[\w-]+)+|[\w-]+))(?=[\s,}]|$)/g
  let m
  while ((m = re.exec(s)) !== null) {
    if (m[1]) attrs.id = m[1]
    else if (m[2]) {
      const v = m[3]
      attrs[m[2]] =
        v.startsWith('"') || v.startsWith("'") ? v.slice(1, -1) : v
    } else if (m[4]) {
      attrs[m[4]] = true
    }
  }
  return attrs
}

export function createInlineDisplayMathExtension() {
  return {
    name: 'mathInlineDisplay',
    level: 'inline',
    start(src) {
      const idx = src.indexOf('$$')
      return idx < 0 ? undefined : idx
    },
    tokenizer(src) {
      const m = INLINE_DISPLAY.exec(src)
      if (!m) return
      const latex = m[1].trim()
      return {
        type: 'mathInlineDisplay',
        raw: m[0],
        latex,
        mathml: latexToMathML(latex, { display: true }),
      }
    },
  }
}

export function createInlineMathExtension() {
  return {
    name: 'mathInline',
    level: 'inline',
    start(src) {
      const idx = src.indexOf('$')
      return idx < 0 ? undefined : idx
    },
    tokenizer(src) {
      // Don't fire on `$$` — that belongs to the inline-display extension.
      if (src.startsWith('$$')) return
      const m = INLINE_MATH.exec(src)
      if (!m) return
      // Where the source wrapped is not part of the formula.
      const latex = m[1].replace(/\s*\n\s*/g, ' ')
      return {
        type: 'mathInline',
        raw: m[0],
        latex,
        mathml: latexToMathML(latex, { display: false }),
      }
    },
  }
}

/**
 * All math-related marked extensions, in registration order.
 * Order matters: block before inline; inline-display before inline `$`
 * so `$$x$$` mid-paragraph is recognised as display, not two failed
 * inline matches.
 */
export function getMathExtensions() {
  return [
    createBlockMathExtension(),
    createInlineDisplayMathExtension(),
    createInlineMathExtension(),
  ]
}
