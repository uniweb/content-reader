/**
 * @fileoverview Parse block-level markdown elements
 */

import { marked } from "marked";
import yaml from "js-yaml";
import { parseInlineTokens } from "./inline.js";
import { parseList } from "./lists.js";
import { parseTable, readCaptionLine } from "./tables.js";
import { latexToMathML } from "../math/index.js";
import { parseAttributeString, readAttributeString } from "./attributes.js";
import { isLineBreakTag } from "./text.js";
import { warn } from "./warnings.js";

/**
 * The YAML types a tagged data block is read with: js-yaml's default schema minus its
 * IMPLICIT timestamp type, so an unquoted `2025-06-01` (or `2025-06-01T10:20:30Z`) is
 * the text the author wrote — the value a quoted one has — rather than a `Date`, whose
 * only JSON form is a timestamp nobody wrote. Numbers, booleans, null and `<<` merge
 * keys resolve as before; an explicit `!!timestamp` yields its text too.
 *
 * The same set the site build reads its YAML files with, defined here rather than
 * imported, since this package depends on no build tooling.
 */
const DATA_BLOCK_YAML = {
    schema: yaml.CORE_SCHEMA.extend({
        implicit: [yaml.types.merge],
        explicit: [
            new yaml.Type("tag:yaml.org,2002:timestamp", {
                kind: "scalar",
                resolve: (data) => yaml.types.timestamp.resolve(data),
                construct: (data) => data,
            }),
            yaml.types.binary,
            yaml.types.omap,
            yaml.types.pairs,
            yaml.types.set,
        ],
    }),
};

/**
 * Split a container fence's info string into its component and params.
 *
 * `@Alert{type=warning}` → `{ component: "Alert", type: "warning" }`
 * `@Details`            → `{ component: "Details" }`
 *
 * Returns null when the info string is not a well-formed component token, so
 * an odd fence falls through to an ordinary code block rather than becoming a
 * container with a nonsense name.
 *
 * @param {string} info - The fence info string, starting with `@`
 * @returns {Object|null}
 */
function parseContainerInfo(info) {
    const match = /^@([A-Za-z][\w-]*)\s*(?:\{([^}]*)\})?\s*$/.exec(info);
    if (!match) return null;

    const [, component, attrString] = match;
    return { component, ...parseAttributeString(attrString || "") };
}

/**
 * Strip a trailing `{#id ...attrs}` block from a heading's inline
 * children. Marked's built-in heading tokenizer doesn't parse attribute
 * blocks, so we post-process the parsed inline content: if the last
 * text node ends with `{...}`, peel it off, parse the attrs, and
 * return them alongside the cleaned content.
 */
function extractTrailingHeadingAttrs(content) {
  if (!Array.isArray(content) || content.length === 0) return { content, attrs: {} };
  const last = content[content.length - 1];
  if (last?.type !== "text" || typeof last.text !== "string") return { content, attrs: {} };
  // The only documented trailing-attribute form on a heading is the
  // cross-reference label `{#id}` (see content-reader/README.md
  // "Cross-reference Shorthand — [#id]" and the table that lists
  // `## Method {#id}` -> kind: 'section'). The .class and key=value
  // forms are syntactically valid in Pandoc but are not part of
  // Press/Uniweb's heading surface — no markdown in this monorepo
  // uses them, no downstream consumer reads them, and accepting them
  // here would only re-create the trailing-Loom-expression bug class
  // that motivated the original tightening.
  //
  // Match strictly: `# Heading {#identifier}` with optional whitespace
  // around the id. Anything else inside the braces (including `#id
  // .class`) leaves the heading text untouched.
  const m = /^([\s\S]*?)\s*\{\s*#([a-zA-Z_][\w-]*)\s*\}\s*$/.exec(last.text);
  if (!m) return { content, attrs: {} };
  const cleaned = m[1].replace(/\s+$/, "");
  const attrs = { id: m[2] };
  // Replace the last text node with the cleaned variant; drop entirely
  // if cleaning left it empty.
  const next = content.slice(0, -1);
  if (cleaned.length > 0) next.push({ ...last, text: cleaned });
  return { content: next, attrs };
}

/**
 * GitHub's five alert kinds. A CLOSED set with a published definition, which is
 * what makes reading them here a convention rather than a concept registry —
 * nothing else in the framework learns these names, and an unrecognized marker
 * stays an ordinary blockquote rather than becoming a concept block with a
 * junk tag.
 */
const ALERT_KINDS = new Set([
    "NOTE",
    "TIP",
    "IMPORTANT",
    "WARNING",
    "CAUTION",
]);

/**
 * Read a `[!KIND]` marker off the front of a parsed blockquote body.
 *
 * The marker owns its whole line, so it is the first paragraph's first text
 * node — and that paragraph is dropped when the marker is all it held, which
 * is the normal shape. A marker with trailing text on the same line keeps the
 * remainder as prose rather than discarding it.
 *
 * @param {Array} content - the blockquote's parsed block content
 * @returns {{ tag: string, content: Array }|null} null when this is an
 *   ordinary blockquote, which includes an unknown marker
 */
function readAlertMarker(content) {
    const [first, ...rest] = content || [];
    if (first?.type !== "paragraph") return null;

    const [lead, ...inline] = first.content || [];
    if (lead?.type !== "text" || typeof lead.text !== "string") return null;

    const match = /^\[!([A-Za-z]+)\]\s*/.exec(lead.text);
    if (!match || !ALERT_KINDS.has(match[1].toUpperCase())) return null;

    const remainder = lead.text.slice(match[0].length);
    const head = remainder
        ? [{ ...lead, text: remainder }, ...inline]
        : inline;

    return {
        tag: match[1].toLowerCase(),
        content: head.length ? [{ ...first, content: head }, ...rest] : rest,
    };
}

/**
 * A fence's info string: its first word, and what follows it.
 *
 * The first word is the language, with a tag after a colon (```yaml:nav). It
 * ends at a space or at a `{`, so ```js{4} names `js`. A first word holding
 * `=` before any colon is no language: it is the first of what follows, on a
 * block that has none (``` title="Output"); after a colon it is the tag's, as
 * it always was. What follows is read only for a code block to show
 * (`readCodeMeta`), never for a container, data or maths. ⛔ Until 2026-12-06 the whole info string was the language, split
 * on its colons: ```js title="src/app.js" was a language no grammar has, drawn
 * as plain text, and ```js title="Step 1: setup" a block tagged ` setup"`, read
 * as data and drawn as nothing.
 *
 * @param {string} info - Code block info string
 * @returns {{ language: string|null, tag: string|null, rest: string }}
 */
function processCodeInfo(info) {
    if (!info) return { language: null, tag: null, rest: "" };

    const trimmed = info.trim();
    const [, word, rest] = /^([^\s{]*)([\s\S]*)$/.exec(trimmed);
    const equals = word.indexOf("=");
    if (equals !== -1 && !word.slice(0, equals).includes(":")) {
        return { language: null, tag: null, rest: trimmed };
    }
    const parts = word.split(":");
    return {
        language: parts[0] || null,
        tag: parts[1] || null,
        rest: rest.trim(),
    };
}

/** Lines counted from 1: single lines and ranges, `2,4-6`. */
const LINE_RANGES = /^\s*\d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*\s*$/;

/** What a code block to show reads after its language — each a string, kept as written. */
const CODE_ATTRIBUTES = ["title", "filename", "highlight"];

/**
 * One piece of what follows a fence's language: a `{…}` group, a `name=value`
 * pair (the value in double or single quotes, braces, or bare), a quoted string,
 * or a bare word. Quotes are honoured inside a group, so a `}` in a quoted title
 * does not end it.
 */
const META_PIECE =
    /\{((?:"[^"]*"|'[^']*'|[^}"'])*)\}|([A-Za-z_][\w-]*)=(?:"([^"]*)"|'([^']*)'|\{([^}]*)\}|(\S+))|"[^"]*"|'[^']*'|\S+/g;

/**
 * What a code block to show reads after its language: a title, a file's name,
 * and the lines to highlight, each a `name="value"` pair. That is how they are
 * written (content-writer), and the spellings other tools write read the same:
 *
 *     ```js title="src/app.js" highlight="2,4-6"
 *     ```js title="src/app.js" {2,4-6}       Docusaurus, Starlight, rehype-pretty-code
 *     ```js{2}                               VitePress
 *     ```js {title="src/app.js"}             an attribute block, as a picture takes
 *
 * A `{…}` holding only line numbers and ranges is the lines to highlight, kept
 * without its spaces (`{1, 4-6}` is `1,4-6`). Anything else — another tool's
 * `showLineNumbers`, `live` or `ins={3}` — is left out and named, so the block
 * keeps its language and is drawn as code. The first of each attribute counts;
 * two `highlight`s are both kept.
 *
 * ⛔ Nothing is read from the code itself. A `// highlight-next-line` comment
 * (Docusaurus) is code: a block keeps its text as written, and a page showing
 * that comment shows it.
 *
 * @param {string} rest - The info string after its first word
 * @param {string} fence - The fence's opening line, to name in a note
 * @returns {Object} The attributes read; none when nothing is
 */
function readCodeMeta(rest, fence) {
    const attrs = {};
    const leftOut = [];
    const take = (name, value) => {
        const text = String(value ?? "").trim();
        if (name === "highlight") {
            if (!LINE_RANGES.test(text)) return leftOut.push(`${name}=${value}`);
            const lines = text.replace(/\s+/g, "");
            attrs.highlight = attrs.highlight ? `${attrs.highlight},${lines}` : lines;
        } else if (!text) {
            leftOut.push(`${name}=""`);
        } else if (attrs[name] === undefined) {
            attrs[name] = text;
        } else {
            leftOut.push(`${name}=${value}`);
        }
    };

    for (const piece of rest.matchAll(META_PIECE)) {
        const [whole, group, name, double, single, braced, bare] = piece;
        if (group !== undefined) {
            if (LINE_RANGES.test(group)) {
                take("highlight", group);
                continue;
            }
            const { attrs: read, unread } = readAttributeString(group);
            for (const [key, value] of Object.entries(read)) {
                if (CODE_ATTRIBUTES.includes(key) && typeof value === "string") take(key, value);
                else leftOut.push(value === true ? key : key === "id" ? `#${value}` : `${key}=${value}`);
            }
            leftOut.push(...unread);
        } else if (name !== undefined && CODE_ATTRIBUTES.includes(name)) {
            take(name, double ?? single ?? braced ?? bare);
        } else {
            leftOut.push(whole);
        }
    }

    if (leftOut.length) {
        const words = leftOut.map((word) => `\`${word}\``).join(", ");
        warn(
            `${words} ${leftOut.length > 1 ? "are" : "is"} left out of ${fence}: a code block reads a title, a filename and the lines to highlight`,
        );
    }
    return attrs;
}

/**
 * Clean code block text
 * @param {string} text - Raw code block text
 * @returns {string} Cleaned text
 */
function cleanCodeText(text) {
    // For a fence read as something other than code to show — a container's
    // markdown, a data block, maths. Its common indentation (what every
    // non-blank line starts with) comes off, then the block is trimmed.
    // ⛔ Until 2026-10-19 the FIRST line's indentation was taken as the common
    // one: a block whose first line was indented more than the rest lost it
    // from the lines that had it and kept the others, inverting their indents.
    // A code block to display does not come through here (`token.text`, below).
    const lines = text.split("\n");
    let common = null;
    for (const line of lines) {
        if (!line.trim()) continue;
        const indent = line.match(/^[ \t]*/)[0];
        if (common === null) {
            common = indent;
        } else {
            let i = 0;
            while (i < common.length && i < indent.length && common[i] === indent[i]) i++;
            common = common.slice(0, i);
        }
        if (!common) break;
    }
    const prefix = common || "";
    return lines
        .map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : line))
        .join("\n")
        .trim();
}

/**
 * Parse code block content based on language
 * Only parses tagged blocks with json/yaml language
 * @param {string} text - Raw code block text
 * @param {string} language - Code block language
 * @returns {*} Parsed data or null if not parseable
 */
function parseCodeBlockData(text, language) {
    if (!text) return null;

    const lang = (language || "").toLowerCase();

    if (lang === "json") {
        try {
            return JSON.parse(text);
        } catch {
            return null;
        }
    }

    if (lang === "yaml" || lang === "yml") {
        try {
            return yaml.load(text, DATA_BLOCK_YAML);
        } catch {
            return null;
        }
    }

    return null;
}

/**
 * Parse a paragraph's content by tokenizing with marked
 * @param {Object} token - Marked token for paragraph
 * @param {Object} schema - ProseMirror schema
 * @returns {Array} Array of ProseMirror inline nodes
 */
function parseParagraph(token, schema) {
    // Use the pre-parsed tokens instead of re-lexing
    return parseInlineTokens(token.tokens, schema);
}

/**
 * Parse block level content
 * @param {Object} token - Marked token for block content
 * @param {Object} schema - ProseMirror schema
 * @returns {Object|null} ProseMirror block node or null if empty
 */
/**
 * Parse a list of tokens into a content array.
 *
 * parseBlock answers null for a token with no node of its own — the `space`
 * marked emits for a blank line inside a blockquote, most often — and flatMap
 * keeps a null return as a null element. Every caller therefore has to remember
 * to drop them, and a null left in a content array reaches every downstream
 * reader: the first one to touch node.attrs throws.
 *
 * Two callers existed and one remembered. So the walk lives here instead, and
 * the next container node type — a callout, a figure — gets the guarantee
 * without having to know about it. The document's top level walks here too, so
 * a table's caption line is read wherever a table is.
 *
 * @param {Array} tokens - marked tokens
 * @param {Object} schema - ProseMirror schema
 * @returns {Array} Content nodes, with nothing empty in it
 */
function parseBlocks(tokens, schema) {
    const list = tokens || [];
    const out = [];
    for (let i = 0; i < list.length; i++) {
        const token = list[i];
        if (token.type === "table") {
            // A table takes the caption line that follows it, Pandoc's
            // `: Caption {placement=wide #tbl-id}` (tables.js) — read here
            // because it is the NEXT token, which parseBlock never sees.
            const table = parseTable(token, schema);
            let next = i + 1;
            while (list[next]?.type === "space") next++;
            const attrs = readCaptionLine(list[next], schema);
            if (attrs) {
                if (Object.keys(attrs).length > 0) table.attrs = attrs;
                i = next;
            }
            out.push(table);
            continue;
        }
        const node = parseBlock(token, schema);
        if (node === null || node === undefined) continue;
        if (Array.isArray(node)) out.push(...node);
        else out.push(node);
    }
    return out;
}

function parseBlock(token, schema) {
    // console.log("BLOCK TOKEN: ", token);
    if (token.type === "html") {
        const raw = String(token.raw ?? token.text ?? "").trim();
        // A comment is the author's note to themselves, and a <br> on a line of
        // its own breaks nothing between blocks.
        if (!raw || raw.startsWith("<!--") || isLineBreakTag(raw)) return null;
        // HTML is not content: a block of it stays the text it is and shows as
        // written. ⛔ Until 2026-10-14 it was dropped without a word — the
        // author's text vanished from the page.
        warn(`HTML is not content, so this block shows as written: \`${raw.split("\n")[0]}\``);
        return { type: "paragraph", content: [{ type: "text", text: raw }] };
    }

    if (token.type === "paragraph") {
        const content = parseParagraph(token, schema);

        if (!content.length) {
            return null;
        }

        // Detect "block-eligible" elements that may be hoisted to the
        // document root rather than ride inside the paragraph:
        //   - non-icon images (figures)
        //   - inset_ref nodes with embedKind: 'visual' (the `!` form)
        // Inline-textual inset_refs (embedKind: 'text', the `[text](@C)`
        // / `[@key]{k=v}` forms) NEVER hoist — they're meant to render
        // as words in prose.
        const isBlockEligible = (el) =>
            (el.type === "image" && el.attrs?.role !== "icon") ||
            (el.type === "inset_ref" && el.attrs?.embedKind !== "text");

        // Visual insets surrounded by other inline content (mid-prose
        // badges, quotes, etc.) should stay inline. Only hoist visual
        // insets when they appear in a paragraph that contains nothing
        // else — that's the standalone `![alt](@Component){k=v}` line
        // that authors mean to place as a block.
        //
        // Icons (`![](lu-foo)`) are inline-natural — they sit happily
        // inside prose. They don't disqualify hoisting of a block-eligible
        // sibling: a paragraph of `![](lu-foo)\n![alt](url)` should hoist
        // the image to block level while leaving the icon in the
        // remaining paragraph remnant. Without this allowance the icon
        // would block hoisting and the figure would stay inline, inside the
        // paragraph. ⛔ Until 2026-10-17 this also said the semantic parser
        // does not reach into `paragraph.children` for `body.images[]`. It
        // does (`processInlineElements`), for every role: an image inside a
        // paragraph is read like one at the top level.
        const isInlineFriendly = (el) =>
            (el.type === "image" && el.attrs?.role === "icon") ||
            (el.type === "text" && (!el.text || /^\s*$/.test(el.text)));
        const onlyBlockEligible = content.every(
            (el) => isBlockEligible(el) || isInlineFriendly(el)
        );
        const blockEligibleCount = content.filter(isBlockEligible).length;
        const hoist = onlyBlockEligible && blockEligibleCount > 0;

        // extract images to the root level (when hoisting applies)
        const result = [];
        let currentParagraph = null;

        content.forEach((element) => {
            if (hoist && isBlockEligible(element)) {
                // Close the running paragraph (if any), then push the
                // hoisted element directly to the document root.
                if (currentParagraph) {
                    result.push({
                        type: "paragraph",
                        content: currentParagraph,
                    });
                    currentParagraph = null;
                }
                result.push(element);
            } else {
                if (!currentParagraph) {
                    currentParagraph = [];
                }
                currentParagraph.push(element);
            }
        });

        // If there's an open paragraph after the last element, push it to the result
        if (currentParagraph) {
            result.push({ type: "paragraph", content: currentParagraph });
        }

        return result;

        // return {
        //     type: "paragraph",
        //     content,
        // };
    }

    if (token.type === "heading") {
        const headingContent = parseParagraph(token, schema);
        // Pull a trailing `{#id ...}` attribute block off the heading's
        // text — marked's built-in heading tokenizer treats it as part
        // of the heading content. The {#id} is the cross-reference
        // label, surfaced as `attrs.id`; other attrs (class, kind, …)
        // ride alongside.
        const { content: cleaned, attrs: trailingAttrs } = extractTrailingHeadingAttrs(headingContent);
        return {
            type: "heading",
            attrs: {
                level: token.depth,
                id: trailingAttrs.id || null,
            },
            content: cleaned,
        };
    }

    // A `#>` label line — a heading carrying role "pretitle". The hash count
    // rides in `level` only for byte-faithful round-trips; it has no meaning.
    if (token.type === "pretitleBlock") {
        const headingContent = parseParagraph(token, schema);
        const { content: cleaned, attrs: trailingAttrs } = extractTrailingHeadingAttrs(headingContent);
        return {
            type: "heading",
            attrs: {
                level: token.level,
                id: trailingAttrs.id || null,
                role: "pretitle",
            },
            content: cleaned,
        };
    }

    if (token.type === "blockquote") {
        const content = parseBlocks(token.tokens, schema);

        // A GitHub alert is a CONCEPT BLOCK in a second spelling:
        //
        //     > [!WARNING]
        //     > Back up your database first.
        //
        // Same node as ```md:warning — same tag, same derived items, same
        // round trip. Authors arrive already knowing this syntax, and
        // supporting it costs one branch rather than a second mechanism.
        //
        // `syntax` records which spelling was written so the serializer can
        // write it back. Without it an author's `> [!WARNING]` returns as a
        // fence on the next editor sync — the same defect `dataBlock.language`
        // was added to fix, where a ```yaml block silently became ```json.
        const alert = readAlertMarker(content);
        if (alert) {
            return {
                type: "concept_block",
                attrs: { tag: alert.tag, syntax: "gfm" },
                content: alert.content,
            };
        }

        return { type: "blockquote", content };
    }

    if (token.type === "hr") {
        return {
            type: "divider",
        };
    }

    // Same node, but authored with an attribute block (`---{type=dots}`). The
    // attrs ride on top of the defaults rather than replacing them, so a spelling
    // that sets only `type` still carries the legacy pair the schema declares.
    if (token.type === "dividerBlock") {
        return {
            type: "divider",
            attrs: { ...(token.attrs || {}) },
        };
    }

    // Custom math block token from the block-level marked extension
    // ($$...$$ on its own line, optionally followed by {#id …attrs}).
    if (token.type === "mathBlock") {
        const attrs = {
            latex: token.latex || "",
            mathml: token.mathml || "",
        };
        if (token.attrs?.id) attrs.id = token.attrs.id;
        return {
            type: "math_display",
            attrs,
        };
    }

    if (token.type === "code") {
        const { language, tag, rest } = processCodeInfo(token.lang);
        const fence = `\`\`\`${token.lang || ""}`;
        // Only a code block to show reads what follows its language; on data,
        // maths or a concept block it is named and left out.
        const nothingAfter = () => {
            if (rest) warn(`\`${rest}\` is left out of ${fence}: only a code block to show reads what follows its language`);
        };
        const rawText = cleanCodeText(token.text);
        // A code block to show keeps its code as written: marked has already
        // taken the fence's own indentation (and an indented block's four
        // spaces) off every line, so nothing more comes off. ⛔ Until 2026-10-19
        // it was `cleanCodeText`'s too, so code whose first line was indented
        // lost that indentation, and a pull wrote the author's file back changed.
        // ⚠️ Except a tab at a line's start: marked turns each into four spaces
        // before it reads anything (measured, marked 11), so a Makefile's tabs
        // arrive as spaces, and nothing here can see that they were tabs.
        const codeText = token.text;

        // A fence whose info string names a component is a CONTAINER, not code:
        //
        //     ```@Alert{type=warning}
        //     Body with **marks**, [links](/x), and blocks.
        //     ```
        //
        // The block form of an inset. `![](@Component){params}` is an atom with
        // no children (`agents.md` scopes insets to "self-contained,
        // param-driven"), and child sections are file-level, so a callout
        // between two paragraphs had nowhere to live.
        //
        // The info string is the inset's own token, byte for byte, so this is
        // genuinely one concept at two levels. Purely additive: no language
        // begins with `@`, and `processCodeInfo` splits on `:`, so an
        // `@`-prefixed info string reaches here untouched.
        if (typeof token.lang === "string" && token.lang.startsWith("@")) {
            const container = parseContainerInfo(token.lang);
            if (container) {
                return {
                    type: "inset_block",
                    attrs: container,
                    // The body is markdown, parsed as blocks. What a given
                    // component may hold is the component's contract
                    // (`meta.js` + `uniweb validate`), not the parser's guess —
                    // truncating here would destroy authored prose to satisfy
                    // a schema this parser cannot see.
                    content: parseBlocks(marked.lexer(rawText), schema),
                };
            }
        }

        // Fenced ```math becomes a math_display node, not a codeBlock.
        // LaTeX compilation happens here (build-time) so runtime ships no
        // math library. A `:<id>` suffix (e.g. ```math:einstein) labels
        // the equation for numbered cross-refs via <EquationRef>.
        if (language === "math") {
            nothingAfter();
            const latex = rawText;
            return {
                type: "math_display",
                attrs: {
                    ...(tag && { id: tag }),
                    latex,
                    mathml: latexToMathML(latex, { display: true }),
                },
            };
        }

        // A `md:`-tagged fence is a CONCEPT BLOCK: authored prose under a
        // concept name.
        //
        //     ```md:faq
        //     # What plans do you have?
        //     We have three.
        //     ```
        //
        // The body is markdown, so it is parsed here — once, at read time, by
        // the same recursion the container branch above uses. Nothing
        // downstream re-parses a string as markdown; what gets stored is
        // ProseMirror, like every other node.
        //
        // The `tag` is a DISCRIMINATOR — it says *which concept this is*, so a
        // tool can offer a surface suited to it — and it is deliberately opaque:
        // no branch here or anywhere downstream reads its value, and no schema
        // is consulted to decide the shape. A concept block always derives to an
        // item array, fixed by the fence. That is what keeps the set of concepts
        // out of the framework, where it does not belong; a component name in
        // content would be a rendering instruction, which is a different job.
        //
        // Ordered BEFORE the `if (tag)` branch below, which would otherwise send
        // this to `parseCodeBlockData` — a function that answers with parsed
        // DATA and returns null for anything that is not JSON or YAML. Prose is
        // not data, so it does not belong there; leave that function alone.
        if (language === "md" && tag) {
            nothingAfter();
            return {
                type: "concept_block",
                attrs: { tag },
                content: parseBlocks(marked.lexer(rawText), schema),
            };
        }

        // Tagged blocks become dataBlocks (structured data, not code for display)
        if (tag) {
            nothingAfter();
            const parsedData = parseCodeBlockData(rawText, language);
            if (parsedData !== null) {
                // Successfully parsed - it's a dataBlock.
                //
                // `language` rides along for the same reason it does on the two
                // branches below: it is the serialization the author chose, and
                // it is what `parseCodeBlockData` dispatched on. Without it a
                // ```yaml:nav block has no way back — the parsed value alone
                // cannot say whether it was written as YAML or JSON, so
                // content-writer had to guess, and an author's YAML silently
                // became JSON on an editor sync.
                //
                // Consumers read `tag` and `data` by name (the semantic parser
                // does not spread attrs), so this reaches no rendered output.
                return {
                    type: "dataBlock",
                    attrs: { tag, language, data: parsedData },
                };
            }
            // Parsing failed - fall back to codeBlock with language for runtime fallback
            return {
                type: "codeBlock",
                attrs: { language, tag },
                content: [{ type: "text", text: codeText }],
            };
        }

        // Untagged code block - for display with syntax highlighting, with the
        // title, file name and lines to highlight its info string gives.
        return {
            type: "codeBlock",
            attrs: { language, ...(rest && readCodeMeta(rest, fence)) },
            content: [{ type: "text", text: codeText }],
        };
    }

    if (token.type === "list") {
        return parseList(token, schema, parseBlock);
    }

    if (token.type === "table") {
        return parseTable(token, schema);
    }

    // Handle unknown block types as null
    return null;
}

export { parseBlock, parseBlocks, parseParagraph };
