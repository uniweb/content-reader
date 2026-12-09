/**
 * @fileoverview Marked extensions for enhanced markdown syntax
 *
 * Adds support for curly brace attributes on images and links:
 * - ![alt](src){attrs}
 * - [text](href){attrs}
 */

import { parseAttributeString } from './attributes.js'
import { getMathExtensions } from './math.js'
import { createDividerExtension } from './divider.js'
import { createPretitleExtension } from './pretitle.js'

/**
 * Regex patterns for matching markdown elements with optional attributes
 */
// A link/image destination: ordinary characters, OR one balanced `(…)` group.
//
// The naive `[^)"'\s]+` stops at the FIRST `)`, which silently truncates every
// URL containing parentheses — `…/wiki/Turing_(machine)` became
// `…/wiki/Turing_(machine`. CommonMark allows balanced parens in a destination,
// and it is a common real shape (Wikipedia disambiguators above all). Worse, the
// early stop also swallowed a trailing attribute block: `[x](/a_(b)){#id}`
// dropped `{#id}` entirely, because the regex had already committed to ending at
// the inner `)`.
//
// ONE nesting level — a regex cannot match arbitrary balanced nesting. Deeper
// nesting (`a_(b_(c))`) does not fail: this pattern simply does not match, so the
// token falls through to marked's own link tokenizer, which is full CommonMark
// and gets the href right. The cost of that fallback is that marked knows nothing
// about our `{attrs}` syntax, so **the attribute block is silently dropped** —
// measured, not assumed. One level covers the real shapes (Wikipedia
// disambiguators); the deeper case degrades to correct-href/no-attrs rather than
// to a truncation.
//
// The other spelling CommonMark gives a destination is `<…>`: anything but a line break or an
// unescaped `<` or `>`, so an address holding a space, a quote or an unbalanced parenthesis can be
// written. `destinationOf` takes the brackets off and reads its backslash escapes. ⛔ Until
// 2026-12-09 the pattern knew only the bare form: a bracketed address fell through to marked, which
// read it right but left its attribute block in the text as words, and one with no space in it
// matched as bare, brackets and all. One gap remains: a backslash escape in a bare destination
// (`\(` stays `\(`), which content-writer never writes.
const DESTINATION = String.raw`<(?:[^<>\n\\]|\\.)*>|(?!<)(?:[^()"'\s]|\([^()\s]*\))+`

/** A destination as written, read: a bracketed one without its brackets and its escapes. */
function destinationOf(written) {
  if (!written.startsWith('<')) return written
  return written.slice(1, -1).replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

// A title, as CommonMark spells one: in double quotes, in single quotes or in parentheses. It holds
// the other quotes as they are, and its own where a backslash escapes them (`titleOf` reads it), so
// `"The observatory's clock"` is a title. The pattern was `["']([^"']*)["']`, which refused a title
// holding either quote: the image or link then failed the pattern, and marked's own tokenizer, which
// knows no `{…}`, left its attribute block in the text as words — `![a](x.svg "Plate 1, the
// observatory's clock"){author="…"}` lost its credit and was no longer a picture of its own.
// Captures three groups, one per spelling, of which one is set.
const TITLE = String.raw`"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|\(((?:[^()\\]|\\.)*)\)`

/**
 * A title's text from the pattern's three groups: a backslash before an ASCII punctuation character
 * escapes it, as in CommonMark, and is dropped; any other backslash is text.
 */
function titleOf(double, single, parenthesized) {
  const title = double ?? single ?? parenthesized
  return title ? title.replace(/\\([!-/:-@[-`{-~])/g, '$1') : null
}

const PATTERNS = {
  // Image: ![alt](src "title"){attrs}
  // Captures: alt, src, the title (three groups, TITLE), attrs (optional)
  image: new RegExp(String.raw`^!\[([^\]]*)\]\((${DESTINATION})(?:\s+(?:${TITLE}))?\)(?:\{([^}]*)\})?`),

  // Link: [text](href "title"){attrs}
  // Captures: text, href, the title (three groups, TITLE), attrs (optional)
  // The text may hold an escaped character and a bracketed pair, a span's among them,
  // `[[Apply]{accent}](/apply){target=_blank}`, as content-writer writes a link around one. ⛔ Until
  // 2026-12-09 it held only `[`, never a pair or an escaped `]`, so such a link fell through to
  // marked, which leaves the link's `{…}` in the text as words.
  link: new RegExp(
    String.raw`^\[((?:\\.|[^\[\]\\]|\[(?:\\.|[^\[\]\\])*\](?:\{[^}]*\})?)+)\]\((${DESTINATION})(?:\s+(?:${TITLE}))?\)(?:\{([^}]*)\})?`,
  ),

  // Span (bracketed span): [text]{attrs}
  // Pandoc-style bracketed spans - text with attributes but no href
  // Captures: text, attrs
  // The text holds no bracket, so `[[2]{sup}](url)` is a link whose text holds a span — the link
  // reads first, then its text — rather than a span `[2` and the rest as text (2026-11-17).
  span: /^\[([^\[\]]+)\]\{([^}]+)\}/,

  // Cite shorthand: [@key]{attrs} or [@a;@b]{attrs}, attrs optional.
  // Captures: keys (the @key list, semicolon-separated), attrs (optional).
  // Sugar for [keys](@Cite){attrs} — inline-textual inset, defaults
  // component to Cite. Bare keys must match [\w-] (no spaces, no
  // formatting); anything richer falls through to the span / link
  // tokenizers.
  cite: /^\[((?:@[\w-]+)(?:\s*;\s*@[\w-]+)*)\](?:\{([^}]*)\})?/,

  // Ref shorthand: [#id]{attrs} or [#a;#b]{attrs}, attrs optional.
  // Captures: ids (the #id list, semicolon-separated), attrs (optional).
  // Sugar for [ids](@Ref){attrs} — inline-textual inset that resolves
  // the id against the framework's per-document xref-registry. Authors
  // declare labels via {#id} on a block element (heading, image,
  // math_display, table) and reference them with this shorthand.
  ref: /^\[((?:#[\w-]+)(?:\s*;\s*#[\w-]+)*)\](?:\{([^}]*)\})?/,
}

/**
 * Create a marked extension for images with attribute support
 *
 * @returns {Object} Marked tokenizer extension
 */
export function createImageExtension() {
  return {
    name: 'image',
    level: 'inline',
    start(src) {
      return src.indexOf('![')
    },
    tokenizer(src) {
      const match = PATTERNS.image.exec(src)
      if (!match) return

      const [raw, alt, href, double, single, parenthesized, attrString] = match

      // Parse attributes from curly braces
      const attrs = attrString ? parseAttributeString(attrString) : {}

      return {
        type: 'image',
        raw,
        text: alt || '',
        href: destinationOf(href),
        title: titleOf(double, single, parenthesized),
        attrs, // Extended: parsed attributes
      }
    },
  }
}

/**
 * Create a marked extension for links with attribute support
 *
 * @returns {Object} Marked tokenizer extension
 */
export function createLinkExtension() {
  return {
    name: 'link',
    level: 'inline',
    start(src) {
      // Don't match images (starting with !)
      const idx = src.indexOf('[')
      if (idx > 0 && src[idx - 1] === '!') {
        // Find next [ that's not part of an image
        const nextIdx = src.indexOf('[', idx + 1)
        return nextIdx >= 0 ? nextIdx : -1
      }
      return idx
    },
    tokenizer(src) {
      // Don't match if this is an image
      if (src.startsWith('![')) return

      const match = PATTERNS.link.exec(src)
      if (!match) return

      const [raw, text, href, double, single, parenthesized, attrString] = match

      // Parse attributes from curly braces
      const attrs = attrString ? parseAttributeString(attrString) : {}

      return {
        type: 'link',
        raw,
        text,
        href: destinationOf(href),
        title: titleOf(double, single, parenthesized),
        attrs, // Extended: parsed attributes
        // Tokenize the label. A link label is inline content, not a string —
        // `[*Sense*](/x)` has to come out italic-and-linked, per CommonMark.
        // This was hardcoded to [], so a label's own markup survived only as
        // literal asterisks. `childTokens` below already declared the intent.
        tokens: this.lexer.inlineTokens(text),
      }
    },
    childTokens: ['tokens'],
  }
}

/**
 * Create a marked extension for bracketed spans (Pandoc-style)
 *
 * Syntax: [text]{.class #id key=value}
 *
 * Used for inline text with semantic attributes like:
 * - [highlighted text]{.highlight}
 * - [muted note]{.muted}
 * - [important]{.callout}
 *
 * @returns {Object} Marked tokenizer extension
 */
export function createSpanExtension() {
  return {
    name: 'span',
    level: 'inline',
    start(src) {
      // Find [ but we need to check it's not a link or image
      const idx = src.indexOf('[')
      return idx
    },
    tokenizer(src) {
      // Don't match images or links
      if (src.startsWith('![')) return

      // Cede to the cite and ref tokenizers for `[@<key>](...)` and
      // `[#<id>](...)` shapes — those are citation / cross-reference
      // forms, not generic spans. Marked treats the tokenizers as
      // equally eligible at offset 0, so the span tokenizer has to opt
      // out explicitly.
      if (PATTERNS.cite.test(src) || PATTERNS.ref.test(src)) return

      // Check if this is a link [text](url) - if so, skip
      // We need to match span ONLY if there's no () after ]
      const match = PATTERNS.span.exec(src)
      if (!match) return

      // Make sure this isn't actually a link (check there's no ( after ])
      const bracketEnd = src.indexOf(']')
      if (bracketEnd > 0 && src[bracketEnd + 1] === '(') return

      const [raw, text, attrString] = match

      // Parse attributes from curly braces
      const attrs = parseAttributeString(attrString)

      return {
        type: 'span',
        raw,
        text,
        attrs,
        // The formatting inside the bracket — `[**bold** words]{accent}` — read as any text is.
        // ⛔ Until 2026-11-17 this was an empty list, so the asterisks showed as written.
        tokens: this.lexer.inlineTokens(text),
      }
    },
    childTokens: ['tokens'],
  }
}

/**
 * Create a marked extension for the cite shorthand `[@key]` / `[@key]{attrs}`
 * / `[@a;@b]{attrs}`.
 *
 * Sugar for an inline `inset_ref` with `component: 'Cite'` and
 * `embedKind: 'text'`. The keys ride on the inset_ref's `key` attr —
 * semicolon-separated when multi-cite. Locator / label / suppress-author
 * land in the curly-brace attrs and pass through unchanged.
 *
 * Registered BEFORE the span extension so a bare `[@key]{...}` doesn't
 * get tokenized as a generic span. The pattern is strict (`^@<word>`
 * inside the brackets) so regular spans like `[some text]{.note}` still
 * fall through to the span tokenizer.
 *
 * @returns {Object} Marked tokenizer extension
 */
export function createCiteExtension() {
  return {
    name: 'cite',
    level: 'inline',
    start(src) {
      // Match positions of `[@` — the cite shorthand always starts with
      // an open-bracket immediately followed by `@`.
      return src.indexOf('[@')
    },
    tokenizer(src) {
      // Don't match images or links.
      if (src.startsWith('![')) return
      const match = PATTERNS.cite.exec(src)
      if (!match) return
      // Same guard the span tokenizer uses: if there's a `(` immediately
      // after `]`, this is a link, not a cite.
      const bracketEnd = src.indexOf(']')
      if (bracketEnd > 0 && src[bracketEnd + 1] === '(') return
      const [raw, keys, attrString] = match
      const attrs = attrString ? parseAttributeString(attrString) : {}
      return {
        type: 'cite',
        raw,
        text: keys.replace(/\s+/g, ''),
        attrs,
      }
    },
  }
}

/**
 * Create a marked extension for the cross-reference shorthand `[#id]` /
 * `[#id]{attrs}` / `[#a;#b]{attrs}`.
 *
 * Counterpart of the cite extension. The `#` sigil signals
 * "look up in the framework's xref-registry", parallel to `@` for
 * "look up in the foundation's bibliography." Compiles to an inline
 * inset_ref with `component: 'Ref'`, the framework's built-in
 * cross-reference renderer.
 *
 * Registered AFTER the cite extension and BEFORE the span extension —
 * the span tokenizer cedes to both cite- and ref-shaped patterns
 * explicitly so they win at the same start position.
 *
 * @returns {Object} Marked tokenizer extension
 */
export function createRefExtension() {
  return {
    name: 'ref',
    level: 'inline',
    start(src) {
      // Match positions of `[#` — the ref shorthand always starts with
      // an open-bracket immediately followed by `#`.
      return src.indexOf('[#')
    },
    tokenizer(src) {
      if (src.startsWith('![')) return
      const match = PATTERNS.ref.exec(src)
      if (!match) return
      // Same guard the span tokenizer uses: if there's a `(` immediately
      // after `]`, this is a link, not a ref.
      const bracketEnd = src.indexOf(']')
      if (bracketEnd > 0 && src[bracketEnd + 1] === '(') return
      const [raw, ids, attrString] = match
      const attrs = attrString ? parseAttributeString(attrString) : {}
      return {
        type: 'ref',
        raw,
        text: ids.replace(/\s+/g, ''),
        attrs,
      }
    },
  }
}

/**
 * Get all custom marked extensions
 *
 * @returns {Object} Marked extensions configuration
 */
export function getMarkedExtensions() {
  return {
    tokenizer: {
      // `[^b]: Word.` and `[^c]: https://example.com` are valid CommonMark link
      // reference definitions, so marked took them out of the document and turned
      // each `[^b]` into a link to "Word.". A label starting with `^` is how
      // markdown writes a footnote, and the file keeps a footnote as the text it is
      // (`[^a]: Two words.`, which no definition can be, always was). Returning
      // nothing means "not a definition"; `false` would mean "ask marked's own".
      def(src) {
        if (/^ {0,3}\[\^/.test(src)) return undefined
        return false
      },
    },
    extensions: [
      createImageExtension(),
      createLinkExtension(),
      // Cite + Ref must run before span — `[@key]{k=v}` and `[#id]{k=v}`
      // are span-shaped patterns that we want to interpret as their
      // dedicated forms, not as generic spans.
      createCiteExtension(),
      createRefExtension(),
      createSpanExtension(),
      createDividerExtension(),
      createPretitleExtension(),
      ...getMathExtensions(),
    ],
  }
}

export default getMarkedExtensions
