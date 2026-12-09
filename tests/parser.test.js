import { markdownToProseMirror } from "../src/index.js";

describe("Basic Markdown Parsing", () => {
  test("handles plain text with special characters", () => {
    const markdown = `text with 'single', "double", & specials – — © ® ™`;
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: `text with 'single', "double", & specials – — © ® ™`,
            },
          ],
        },
      ],
    });
  });

  test("parses accidental HTML paragraph", () => {
    const markdown = `Some <tag looking> text`;
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Some ",
            },
            {
              type: "text",
              text: "<tag looking>",
            },
            {
              type: "text",
              text: " text",
            },
          ],
        },
      ],
    });
  });

  test("parses basic formatting", () => {
    const markdown = "Some **bold** and *italic* text";
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Some " },
            { type: "text", text: "bold", marks: [{ type: "bold" }] },
            { type: "text", text: " and " },
            { type: "text", text: "italic", marks: [{ type: "italic" }] },
            { type: "text", text: " text" },
          ],
        },
      ],
    });
  });

  test("handles nested formatting", () => {
    const markdown = `**_bold italic_** text with **bold *then italic*** and *italic **then bold***`;
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "bold italic",
              marks: [{ type: "italic" }, { type: "bold" }],
            },
            { type: "text", text: " text with " },
            { type: "text", text: "bold ", marks: [{ type: "bold" }] },
            {
              type: "text",
              text: "then italic",
              marks: [{ type: "italic" }, { type: "bold" }],
            },
            { type: "text", text: " and " },
            { type: "text", text: "italic ", marks: [{ type: "italic" }] },
            {
              type: "text",
              text: "then bold",
              marks: [{ type: "bold" }, { type: "italic" }],
            },
          ],
        },
      ],
    });
  });

  test("triple nested formatting", () => {
    const markdown = `***bold italic both***`;
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "bold italic both",
              marks: [{ type: "bold" }, { type: "italic" }],
            },
          ],
        },
      ],
    });
  });

  test("parses headings", () => {
    const markdown = "# Main Title\n## Subtitle";
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1, id: null },
          content: [{ type: "text", text: "Main Title" }],
        },
        {
          type: "heading",
          attrs: { level: 2, id: null },
          content: [{ type: "text", text: "Subtitle" }],
        },
      ],
    });
  });

  // The only documented trailing-attribute form on a heading is the
  // cross-reference label `{#id}` — see README's "Cross-reference
  // Shorthand" section. Other Pandoc forms (`.class`, `key=value`)
  // are not part of Uniweb's heading surface (no docs, no real
  // markdown uses them, no downstream consumer reads heading.attrs.class).
  test("peels off {#id} cross-ref label from headings", () => {
    const result = markdownToProseMirror("## Method {#sec-method}");
    expect(result.content[0].attrs).toEqual({ level: 2, id: "sec-method" });
    expect(result.content[0].content).toEqual([{ type: "text", text: "Method" }]);
  });

  // Regression: extractTrailingHeadingAttrs used to fire on any trailing
  // `{...}` block, swallowing Loom expressions like `{INITIAL x.y}` and
  // `{membership_information.position_title}` that share dotted-path
  // syntax with Pandoc class selectors. Tightening the gate to
  // `{#id}` only fixes this and rejects every other shape.
  // See: bug report on @uniweb/content-reader@1.1.7.
  test("preserves trailing Loom expressions on headings (id-only gate)", () => {
    const cases = [
      // Original repro — Loom expression at the end of the heading.
      "# {INITIAL identification.first_name} {identification.family_name}, {membership_information.position_title}",
      // Bare brace.
      "# Hello {x}",
      // Dotted path.
      "# Hello {foo.bar}",
      // Loom prefix-verb.
      "# Hello {SHOW publications.title}",
      // .class — historically extractable but never documented for
      // headings; now correctly ignored.
      "# Hero {.featured}",
      // key=value — also historically extractable, never documented.
      "# Hero {role=hero}",
      // #id with extra tokens — strict gate rejects this; only the
      // canonical `{#id}` form is recognized.
      "# Hero {#hero .featured}",
    ];
    for (const md of cases) {
      const result = markdownToProseMirror(md);
      const heading = result.content[0];
      expect(heading.type).toBe("heading");
      expect(heading.attrs.id).toBeNull();
      expect(heading.attrs.class).toBeUndefined();
      // The full original text after the `# ` should round-trip.
      const original = md.replace(/^#\s+/, "");
      const flat = heading.content.map((n) => n.text || "").join("");
      expect(flat).toBe(original);
    }
  });

  test("parses links", () => {
    const markdown = '[Link text](https://example.com "Title")';
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Link text",
              marks: [
                {
                  type: "link",
                  attrs: {
                    href: "https://example.com",
                    title: "Title",
                  },
                },
              ],
            },
          ],
        },
      ],
    });
  });

  // A destination containing parentheses. The naive `[^)"'\s]+` capture stopped at
  // the FIRST `)`, so every such URL was silently truncated on the page —
  // `…/wiki/Turing_(machine)` became `…/wiki/Turing_(machine`. Wikipedia
  // disambiguators are the common real shape, which is why this is not exotic.
  const hrefOf = (md) => {
    const doc = markdownToProseMirror(md);
    let href;
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) return n.forEach(walk);
      for (const m of n.marks || []) if (m.attrs?.href) href = m.attrs.href;
      if (n.content) walk(n.content);
    };
    walk(doc);
    return href;
  };

  test("a link destination keeps balanced parentheses", () => {
    expect(hrefOf("[Turing](https://en.wikipedia.org/wiki/Turing_(machine))")).toBe(
      "https://en.wikipedia.org/wiki/Turing_(machine)"
    );
  });

  test("parentheses in a destination do not swallow the attribute block", () => {
    // The early stop cost more than the href: having committed to ending at the
    // inner `)`, the pattern could no longer see `{…}`, so the attributes went too.
    const doc = markdownToProseMirror("[x](https://e.com/a_(b)){target=_blank}");
    const mark = doc.content[0].content[0].marks[0];
    expect(mark.attrs.href).toBe("https://e.com/a_(b)");
    expect(mark.attrs.target).toBe("_blank");
  });

  test("an image src keeps balanced parentheses", () => {
    const doc = markdownToProseMirror("![alt](/photos/a_(b).png)");
    const img = doc.content[0].content?.[0] ?? doc.content[0];
    expect(img.attrs.src).toBe("/photos/a_(b).png");
  });

  test("deeper nesting degrades to marked's tokenizer: href correct, attrs dropped", () => {
    // Pinned as a KNOWN degradation, not an aspiration. Our pattern handles one
    // nesting level; deeper falls through to marked's own link tokenizer, which is
    // full CommonMark on the href but knows nothing about `{attrs}`. Recording it
    // means a future change to either half is visible rather than silent.
    const doc = markdownToProseMirror("[y](https://e.com/a_(b_(c))){target=_blank}");
    const mark = doc.content[0].content[0].marks[0];
    expect(mark.attrs.href).toBe("https://e.com/a_(b_(c))");
    expect(mark.attrs.target).toBeUndefined();
  });

  // CommonMark's other spelling of a destination, `<…>`, holds what the bare one can't: a space, a
  // quote, an unbalanced parenthesis. A file named as people name files (`education logo hat.jpg`)
  // has no other spelling, and it is what content-writer writes for one. Until 2026-12-09 our
  // pattern knew only the bare form: marked read a bracketed address right but left its attribute
  // block in the text as words, and one without a space matched as bare, brackets and all.
  test("an image address in angle brackets holds spaces and keeps its attributes", () => {
    const doc = markdownToProseMirror('![](</media/a b.jpg> "Caption"){role=banner}');
    expect(doc.content[0]).toEqual({
      type: "image",
      attrs: { src: "/media/a b.jpg", caption: "Caption", alt: null, role: "banner" },
    });
  });

  test("a link address in angle brackets holds spaces and keeps its attributes", () => {
    const doc = markdownToProseMirror("[Plan](</files/Lesson Plans.zip>){target=_blank}");
    const mark = doc.content[0].content[0].marks[0];
    expect(mark.attrs).toMatchObject({ href: "/files/Lesson Plans.zip", target: "_blank" });
  });

  test("a bracketed address loses its brackets and its escapes", () => {
    expect(hrefOf("[x](</a\\<b\\>c>)")).toBe("/a<b>c");
    expect(hrefOf("[x](</a(b>)")).toBe("/a(b");
    expect(hrefOf("[x](</O'Brien>)")).toBe("/O'Brien");
  });

  test("a link around a span keeps its attributes", () => {
    // `[[Apply]{accent}](/apply){target=_blank}`: content-writer writes a link around a span so. The
    // label held no bracket until 2026-12-09, and marked read the span but left `{target=_blank}` as text.
    const doc = markdownToProseMirror("[[Click here]{class=highlight}](https://x.ca/r){target=_blank} now");
    expect(doc.content[0].content).toEqual([
      {
        type: "text",
        text: "Click here",
        marks: [
          { type: "span", attrs: { class: "highlight" } },
          { type: "link", attrs: { href: "https://x.ca/r", title: null, target: "_blank" } },
        ],
      },
      { type: "text", text: " now" },
    ]);
  });

  test("a link whose text holds a bracket keeps its attributes", () => {
    const targetOf = (md) => markdownToProseMirror(md).content[0].content.map((n) => [n.text, n.marks?.[0]?.attrs?.target]);
    expect(targetOf("[see \\[1](/x){target=_blank}")).toEqual([["see ", "_blank"], ["[", "_blank"], ["1", "_blank"]]);
    expect(targetOf("[a \\] b](/x){target=_blank}")).toEqual([["a ", "_blank"], ["]", "_blank"], [" b", "_blank"]]);
    expect(targetOf("[a [b] c](/x){target=_blank}")).toEqual([["a [b] c", "_blank"]]);
  });

  test("a prefix is read inside the brackets", () => {
    const button = markdownToProseMirror("[Go](<button:/a b>)").content[0].content[0].marks[0];
    expect(button).toMatchObject({ type: "button", attrs: { href: "/a b" } });
    const icon = markdownToProseMirror("![x](<icon:/i/a b.svg>)").content[0].content[0];
    expect(icon.attrs).toMatchObject({ src: "/i/a b.svg", role: "icon" });
  });
});

describe("Extended Syntax", () => {
  test("parses images without role", () => {
    // Images are extracted from paragraphs to root level for component rendering
    const markdown = "![Alt Text](path/to/image.svg)";
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "image",
          attrs: {
            src: "path/to/image.svg",
            caption: null,
            alt: "Alt Text",
            role: "image",
          },
        },
      ],
    });
  });

  test("parses images with roles", () => {
    // Icons stay inline (inside paragraphs) so the semantic parser can
    // associate them with adjacent links. Non-icon images are extracted
    // to root level.
    const markdown = '![Alt Text](icon:path/to/image.svg "Caption text")';
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "image",
              attrs: {
                src: "path/to/image.svg",
                caption: "Caption text",
                alt: "Alt Text",
                role: "icon",
              },
            },
          ],
        },
      ],
    });
  });

  test("keeps icon inline with adjacent link for icon-link association", () => {
    // Icons must stay inline so the semantic parser can associate them
    // with adjacent links (iconBefore / iconAfter)
    const markdown = "![](lu-home) [Sports](/sports)";
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "image",
              attrs: {
                src: null,
                caption: null,
                alt: null,
                role: "icon",
                library: "lu",
                name: "home",
              },
            },
            { type: "text", text: " " },
            {
              type: "text",
              text: "Sports",
              marks: [
                {
                  type: "link",
                  attrs: { href: "/sports", title: null },
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("parses images with URL", () => {
    // Images are extracted from paragraphs to root level for component rendering
    const markdown = "![Alt Text](https://test.com)";
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "image",
          attrs: {
            src: "https://test.com",
            caption: null,
            alt: "Alt Text",
            role: "image",
          },
        },
      ],
    });
  });

  test("parses button links", () => {
    const markdown = "[Button Text](button:https://example.com)";
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Button Text",
              marks: [
                {
                  type: "button",
                  attrs: {
                    href: "https://example.com",
                    title: null,
                    variant: "primary",
                  },
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("parses dividers", () => {
    const markdown = "Text\n\n---\n\nMore text";
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Text" }],
        },
        {
          // No attrs: `style`/`size` were retired 2026-07-29 as unreachable
          // vocabulary, and a bare `---` sets no `type`.
          type: "divider",
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "More text" }],
        },
      ],
    });
  });

  test("ignores HTML comments", () => {
    const markdown = "<!-- Comment -->\nText\n<!-- Another comment -->";
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Text" }],
        },
      ],
    });
  });
});

describe("Curly Brace Attributes", () => {
  test("parses image with role attribute", () => {
    const markdown = "![Hero Image](./hero.jpg){role=hero}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0]).toEqual({
      type: "image",
      attrs: expect.objectContaining({
        src: "./hero.jpg",
        alt: "Hero Image",
        role: "hero",
      }),
    });
  });

  test("parses image with multiple attributes", () => {
    const markdown = '![Photo](./photo.jpg "A beautiful photo"){width=800 height=600 loading=lazy}';
    const result = markdownToProseMirror(markdown);

    expect(result.content[0]).toEqual({
      type: "image",
      attrs: expect.objectContaining({
        src: "./photo.jpg",
        alt: "Photo",
        caption: "A beautiful photo",
        width: 800,
        height: 600,
        loading: "lazy",
      }),
    });
  });

  // A title holds the other quotes as they are, and its own where a backslash escapes them, as in
  // CommonMark. A title holding an apostrophe once failed the pattern, and the attribute block after
  // it was left in the text, with the picture inside a paragraph.
  test.each([
    ['an apostrophe in double quotes', `![Plate](./plate.svg "The observatory's clock"){author="Drawn for the book"}`, "The observatory's clock"],
    ['double quotes in single quotes', `![Plate](./plate.svg 'The "regulator", 1874'){author="Drawn for the book"}`, 'The "regulator", 1874'],
    ['a quote escaped by a backslash', String.raw`![Plate](./plate.svg "The \"regulator\", 1874"){author="Drawn for the book"}`, 'The "regulator", 1874'],
    ['in parentheses', `![Plate](./plate.svg (The observatory's clock)){author="Drawn for the book"}`, "The observatory's clock"],
    ['a backslash that escapes nothing', String.raw`![Plate](./plate.svg "C:\plates\one"){author="Drawn for the book"}`, String.raw`C:\plates\one`],
  ])("a title with %s keeps the picture's attributes", (_, markdown, caption) => {
    const result = markdownToProseMirror(markdown);
    expect(result.content).toEqual([
      { type: "image", attrs: expect.objectContaining({ src: "./plate.svg", alt: "Plate", caption, author: "Drawn for the book" }) },
    ]);
  });

  test("a link's title with an apostrophe keeps the link's attributes", () => {
    const result = markdownToProseMirror(`[The plate](/plate.svg "The observatory's clock"){download}`);
    const link = result.content[0].content[0].marks.find((mark) => mark.type === "link");
    expect(link.attrs).toEqual(expect.objectContaining({ href: "/plate.svg", title: "The observatory's clock", download: true }));
  });

  test("parses video with poster attribute", () => {
    const markdown = "![Intro Video](./intro.mp4){role=video poster=./poster.jpg autoplay muted loop}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0]).toEqual({
      type: "image",
      attrs: expect.objectContaining({
        src: "./intro.mp4",
        role: "video",
        poster: "./poster.jpg",
        autoplay: true,
        muted: true,
        loop: true,
      }),
    });
  });

  test("parses PDF with preview attribute", () => {
    const markdown = "![User Guide](./guide.pdf){role=pdf preview=./guide-preview.jpg}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0]).toEqual({
      type: "image",
      attrs: expect.objectContaining({
        src: "./guide.pdf",
        role: "pdf",
        preview: "./guide-preview.jpg",
      }),
    });
  });

  test("parses image with class and id", () => {
    const markdown = "![Logo](./logo.svg){.featured #main-logo}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0]).toEqual({
      type: "image",
      // `.featured` is no longer a class, and the image builder keeps only
      // the names it knows — so a dotted label simply does not survive here.
      attrs: expect.objectContaining({
        src: "./logo.svg",
        id: "main-logo",
      }),
    });
  });

  test("parses link with target attribute", () => {
    const markdown = '[External Link](https://example.com){target=_blank rel="noopener noreferrer"}';
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content[0]).toEqual({
      type: "text",
      text: "External Link",
      marks: [
        {
          type: "link",
          attrs: expect.objectContaining({
            href: "https://example.com",
            target: "_blank",
            rel: "noopener noreferrer",
          }),
        },
      ],
    });
  });

  test("parses download link", () => {
    const markdown = "[Download PDF](./document.pdf){download}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content[0]).toEqual({
      type: "text",
      text: "Download PDF",
      marks: [
        {
          type: "link",
          attrs: expect.objectContaining({
            href: "./document.pdf",
            download: true,
          }),
        },
      ],
    });
  });

  test("parses button with the bare `button` flag", () => {
    const markdown = "[Get Started](https://example.com){button variant=secondary size=lg}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content[0]).toEqual({
      type: "text",
      text: "Get Started",
      marks: [
        {
          type: "button",
          attrs: expect.objectContaining({
            href: "https://example.com",
            variant: "secondary",
            size: "lg",
          }),
        },
      ],
    });
  });

  test("parses button with icon", () => {
    const markdown = "[Learn More](https://example.com){button icon=arrow-right}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content[0]).toEqual({
      type: "text",
      text: "Learn More",
      marks: [
        {
          type: "button",
          attrs: expect.objectContaining({
            href: "https://example.com",
            icon: "arrow-right",
          }),
        },
      ],
    });
  });

  test("attribute role overrides prefix role (legacy compatibility)", () => {
    // If both prefix and attribute role are present, attribute takes precedence
    const markdown = "![Alt](icon:./image.svg){role=hero}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].attrs.role).toBe("hero");
  });

  test("parses image with fit and position attributes", () => {
    const markdown = "![Background](./bg.jpg){fit=cover position=center}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0]).toEqual({
      type: "image",
      attrs: expect.objectContaining({
        src: "./bg.jpg",
        fit: "cover",
        position: "center",
      }),
    });
  });

  test("parses video with controls attribute", () => {
    const markdown = "![Demo Video](./demo.mp4){role=video controls muted}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0]).toEqual({
      type: "image",
      attrs: expect.objectContaining({
        src: "./demo.mp4",
        role: "video",
        controls: true,
        muted: true,
      }),
    });
  });

  test("parses download link with custom filename", () => {
    const markdown = '[Get Report](./data.pdf){download="annual-report.pdf"}';
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content[0]).toEqual({
      type: "text",
      text: "Get Report",
      marks: [
        {
          type: "link",
          attrs: expect.objectContaining({
            href: "./data.pdf",
            download: "annual-report.pdf",
          }),
        },
      ],
    });
  });

  test("an image keeps only the names it knows — dotted labels do not survive", () => {
    // There is no class syntax any more: a leading dot is part of the NAME, so
    // these are three unknown boolean attributes, and the image node builder
    // drops names it does not recognise.
    const markdown = "![Gallery](./photo.jpg){.featured .rounded .shadow}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].attrs.class).toBeUndefined();
    expect(result.content[0].attrs[".featured"]).toBeUndefined();
    expect(result.content[0].attrs.src).toBe("./photo.jpg");
  });

  test("parses booleans in different positions", () => {
    const markdown = "![Video](./clip.mp4){muted role=video autoplay loop}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0]).toEqual({
      type: "image",
      attrs: expect.objectContaining({
        src: "./clip.mp4",
        role: "video",
        muted: true,
        autoplay: true,
        loop: true,
      }),
    });
  });
});

describe("Bracketed Spans", () => {
  test("parses span with class", () => {
    const markdown = "This is [highlighted text]{.highlight} in a sentence.";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content).toEqual([
      { type: "text", text: "This is " },
      {
        type: "text",
        text: "highlighted text",
        marks: [{ type: "span", attrs: { ".highlight": true } }],
      },
      { type: "text", text: " in a sentence." },
    ]);
  });

  test("parses span with multiple classes", () => {
    const markdown = "[important note]{.callout .bold}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content[0]).toEqual({
      type: "text",
      text: "important note",
      marks: [{ type: "span", attrs: { ".callout": true, ".bold": true } }],
    });
  });

  test("parses muted span", () => {
    const markdown = "[This is less important]{.muted}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content[0]).toEqual({
      type: "text",
      text: "This is less important",
      marks: [{ type: "span", attrs: { ".muted": true } }],
    });
  });

  test("parses span with id and class", () => {
    const markdown = "[key term]{#glossary-term .highlight}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content[0]).toEqual({
      type: "text",
      text: "key term",
      marks: [{ type: "span", attrs: { ".highlight": true, id: "glossary-term" } }],
    });
  });

  test("parses span with custom attributes", () => {
    const markdown = "[tooltip text]{data-tooltip=\"More info\" .info}";
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content[0]).toEqual({
      type: "text",
      text: "tooltip text",
      marks: [{ type: "span", attrs: { ".info": true, "data-tooltip": "More info" } }],
    });
  });

  test("does not confuse span with link", () => {
    const markdown = "[Link](https://example.com) and [span]{.highlight}";
    const result = markdownToProseMirror(markdown);

    const content = result.content[0].content;
    // First should be a link
    expect(content[0].marks[0].type).toBe("link");
    // Last should be a span
    expect(content[content.length - 1].marks[0].type).toBe("span");
  });

  test("parses multiple spans in same paragraph", () => {
    const markdown = "[first]{.highlight} normal [second]{.muted}";
    const result = markdownToProseMirror(markdown);

    const content = result.content[0].content;
    expect(content[0].marks[0].attrs[".highlight"]).toBe(true);
    expect(content[1].text).toBe(" normal ");
    expect(content[2].marks[0].attrs[".muted"]).toBe(true);
  });
});

describe("Component References (@)", () => {
  test("parses bare @ComponentName", () => {
    const markdown = "![](@Hero)";
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "inset_ref",
          attrs: {
            component: "Hero",
            // `!` prefix => visual embed (standalone-on-its-line form
            // is hoisted to block level by the paragraph parser).
            embedKind: "visual",
            alt: null,
          },
        },
      ],
    });
  });

  test("parses @ComponentName with alt text and params", () => {
    const markdown = "![Architecture diagram](@NetworkDiagram){variant=compact size=lg}";
    const result = markdownToProseMirror(markdown);

    expect(result).toEqual({
      type: "doc",
      content: [
        {
          type: "inset_ref",
          attrs: {
            component: "NetworkDiagram",
            embedKind: "visual",
            alt: "Architecture diagram",
            variant: "compact",
            size: "lg",
          },
        },
      ],
    });
  });

  test("bare @ is treated as regular image", () => {
    const markdown = "![](@)";
    const result = markdownToProseMirror(markdown);

    // Bare @ doesn't match component ref (length check), falls through to image
    expect(result.content[0].type).toBe("image");
  });

  test("mid-prose @ ref STAYS inline (does not hoist)", () => {
    const markdown = "Some text before ![](@Widget) and after";
    const result = markdownToProseMirror(markdown);

    // Visual insets surrounded by other inline content stay inline —
    // they're mid-prose badges/quotes that the author intentionally
    // placed in the flow. Only standalone-on-their-line visual insets
    // hoist to block level. See block.js's onlyBlockEligible check.
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe("paragraph");
    const inlineTypes = result.content[0].content.map((n) => n.type);
    expect(inlineTypes).toEqual(["text", "inset_ref", "text"]);
  });

  test("standalone @ ref on its own line hoists to block level", () => {
    const markdown = "![](@Widget)";
    const result = markdownToProseMirror(markdown);
    // Standalone visual inset hoists out of the wrapping paragraph.
    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe("inset_ref");
  });

  test("icon syntax is not affected by @ detection", () => {
    const markdown = "![](lu-house)";
    const result = markdownToProseMirror(markdown);

    // Icons still work as before
    expect(result.content[0].type).toBe("paragraph");
    expect(result.content[0].content[0].attrs.role).toBe("icon");
    expect(result.content[0].content[0].attrs.library).toBe("lu");
    expect(result.content[0].content[0].attrs.name).toBe("house");
  });

  test("multiple @ refs in same section", () => {
    const markdown = "![](@Widget)\n\n![](@Chart)";
    const result = markdownToProseMirror(markdown);

    expect(result.content).toHaveLength(2);
    expect(result.content[0]).toEqual({
      type: "inset_ref",
      attrs: { component: "Widget", embedKind: "visual", alt: null },
    });
    expect(result.content[1]).toEqual({
      type: "inset_ref",
      attrs: { component: "Chart", embedKind: "visual", alt: null },
    });
  });
});

describe("Line breaks", () => {
  // A hard break is a NODE. It used to be a "\n" text node, which is a space
  // in HTML and re-parses as a soft break — so the break was lost twice over.
  test.each([
    ["two trailing spaces", "line one  \nline two"],
    ["backslash", "line one\\\nline two"],
  ])("a hard break (%s) becomes a hardBreak node", (_label, markdown) => {
    const result = markdownToProseMirror(markdown);

    expect(result.content[0].content).toEqual([
      { type: "text", text: "line one" },
      { type: "hardBreak" },
      { type: "text", text: "line two" },
    ]);
  });

  test("a soft break is a space in the text node", () => {
    // A single newline is a soft break — a space, not a line break. It must
    // NOT become a hardBreak, or every wrapped paragraph grows a break.
    const result = markdownToProseMirror("wrapped\nparagraph");

    expect(result.content[0].content).toEqual([
      { type: "text", text: "wrapped paragraph" },
    ]);
  });

  // ⭐ A re-wrap changes nothing a reader sees, so it changes nothing in the
  // document — and a push of one has nothing to send. Until 2026-10-16 the
  // newline was kept, so a re-wrapped paragraph was a different document.
  test.each([
    ["wrapped at a space", "one two\nthree four"],
    ["a space before the newline", "one two \nthree four"],
    ["an indented continuation", "one two\n    three four"],
    ["wrapped twice", "one\ntwo three\nfour"],
  ])("a re-wrapped paragraph is the one-line paragraph (%s)", (_label, markdown) => {
    expect(markdownToProseMirror(markdown)).toEqual(markdownToProseMirror("one two three four"));
  });

  test("a re-wrap inside a mark or a link reads as a space there too", () => {
    expect(markdownToProseMirror("**one\ntwo** [three\nfour](https://example.com)")).toEqual(
      markdownToProseMirror("**one two** [three four](https://example.com)")
    );
  });

  test("the line ending after a <br> is no space: the line already broke", () => {
    // ⛔ Until 2026-10-16 it was kept as a "\n" opening the next text.
    expect(markdownToProseMirror("line one<br>\nline two").content[0].content).toEqual([
      { type: "text", text: "line one" },
      { type: "hardBreak" },
      { type: "text", text: "line two" },
    ]);
  });
});

describe('divider attribute spelling', () => {
  // `divider.type` is the live axis (kit renders `hr` vs `dots`) but no markdown
  // spelling could set it, so a file author could not write a dots divider at
  // all — and the visual editor DEFAULTS to dots, making that most editor
  // dividers rather than a rare one.
  it('accepts an attribute block on any thematic-break spelling', () => {
    for (const src of ['---{type=dots}', '***{type=dots}', '___{type=dots}', '--- {type=dots}']) {
      const doc = markdownToProseMirror(`x\n\n${src}\n\ny\n`)
      const div = doc.content.find((n) => n.type === 'divider')
      expect(div, src).toBeTruthy()
      expect(div.attrs.type, src).toBe('dots')
    }
  })

  it('leaves a plain thematic break exactly as it was', () => {
    // The tokenizer matches ONLY when an attribute block follows, so every
    // existing divider keeps taking marked's own path. This is what makes the
    // change additive rather than a re-interpretation of stored content.
    for (const src of ['---', '***', '___']) {
      const div = markdownToProseMirror(`x\n\n${src}\n\ny\n`).content.find(
        (n) => n.type === 'divider'
      )
      expect(div, src).toBeTruthy()
      // No attrs object at all now — the only attr a divider has is `type`, and
      // a bare break does not set it.
      expect(div.attrs?.type, src).toBeUndefined()
    }
  })

  it('does NOT overload the bare spellings to mean different things', () => {
    // Reading `***` as "dots" would have needed no tokenizer at all — the raw
    // token is right there — and it is the wrong trade. CommonMark defines the
    // three as identical and authors pick between them as a house style, so a
    // document's rendering would start depending on a choice writers consider
    // free. Pinned so the cheap version cannot be reintroduced as a tidy-up.
    const a = markdownToProseMirror('x\n\n---\n\ny\n').content.find((n) => n.type === 'divider')
    const b = markdownToProseMirror('x\n\n***\n\ny\n').content.find((n) => n.type === 'divider')
    expect(a.attrs).toEqual(b.attrs)
  })
})

// marked hands a block extension's `start` the paragraph from its second character, so a match at its
// index 0 is mid-line. Until 2026-12-09 the pretitle, divider and math blocks answered 0 there, and
// split the paragraph: `x#> label` read as "x" and a label, and an escaped `\#> label` as a backslash.
describe("a block's syntax inside a paragraph's line is text", () => {
  const blocks = (md) => markdownToProseMirror(md).content.map((b) => b.type);
  const text = (md) => markdownToProseMirror(md).content[0].content.map((n) => n.text).join("");

  test.each(["x#> label", "x---{.wide}", "x$$ y"])("%j is one paragraph", (md) => {
    expect(blocks(md)).toEqual(["paragraph"]);
    expect(text(md)).toBe(md);
  });

  test("an escaped block start is the paragraph's text", () => {
    expect(text("\\#> not a label")).toBe("#> not a label");
    expect(text("\\$$ not math")).toBe("$$ not math");
  });

  test("each still opens a block of its own", () => {
    expect(blocks("#> Label\n# Title")).toEqual(["heading", "heading"]);
    expect(blocks("Para\n\n---{.wide}\n\n$$\nx^2\n$$")).toEqual(["paragraph", "divider", "math_display"]);
  });
});

// A role prefix is a word before a colon. Until 2026-12-09 any colon outside an `http` address made
// one, so a picture held in a `data:` address lost its scheme to a role named "data".
describe("an image address's role prefix", () => {
  const image = (md) => markdownToProseMirror(md).content[0].attrs ?? markdownToProseMirror(md).content[0].content[0].attrs;

  test("a data: address is the picture's address", () => {
    expect(image("![](data:image/png;base64,iVBORw0KGgo=)")).toMatchObject({ src: "data:image/png;base64,iVBORw0KGgo=", role: "image" });
  });

  test("an address with a scheme or a colon in its path is kept whole", () => {
    expect(image("![](ftp://files.example.org/a.png)")).toMatchObject({ src: "ftp://files.example.org/a.png", role: "image" });
    expect(image("![](</files/Report: 2020.png>)")).toMatchObject({ src: "/files/Report: 2020.png", role: "image" });
  });

  test("a word before a colon is still a role", () => {
    expect(image("![Logo](icon:./logo.svg)")).toMatchObject({ src: "./logo.svg", role: "icon" });
    expect(image("![Demo](video:./demo.mp4)")).toMatchObject({ src: "./demo.mp4", role: "video" });
  });
});
