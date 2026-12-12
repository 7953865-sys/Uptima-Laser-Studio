# PiLight user guide (sources)

These Markdown pages are the PiLight user guide. `python3 scripts/make-help.py` turns them into the website's help
pages in `site/help/` (static HTML, no build step on the site). Edit the pages here, never the HTML.

## Pages

Each page is `NN-slug.md`; the number sets its place in the guide's contents. The first line is the page title as
`# Title`. Use `##` for sections and `###` below that; the contents on each page are made from the `##` headings.

## Writing style

- Write for someone who owns a laser but may be new to laser software. Plain, friendly, short sentences; second
  person ("you"). Explain a laser term the first time it appears on a page.
- Say what to do, then why it matters. Numbered steps for tasks, a short paragraph for ideas.
- Use the app's exact English labels in **bold**: menus as **File ▸ Import…**, buttons as **Start**, fields as
  **Line interval**. Check every label against the code (`src/ui`, `src/lib`, `src-tauri/src/menu.rs`); don't
  invent features, fields or shortcuts. Shortcuts as ⌘ on Mac with the Windows / Linux key after:
  **⌘I** (Ctrl+I).
- Units in mm and mm/s by default; mention that inches and per-minute speeds can be chosen.
- "PiLight", never "Claude" or "the AI" for the app itself. The AI assistant is "an AI assistant".
- "Manufacturer" means the company that makes a laser; a "maker" is a person who makes things.
- LightBurn: PiLight opens LightBurn files and device files, and people may come from it; you can say so plainly.
  Never compare PiLight with it ("like LightBurn", "better than", "unlike").
- Don't promise anything about a particular laser model working; say what PiLight does and how to check.
- Safety first where it applies: eye protection, never leave a running laser, fire, ventilation, materials not to
  burn (PVC / vinyl).
- Notes and warnings as a blockquote starting with **Tip:**, **Note:** or **Warning:**.
- Link to other pages as `[Layers](05-layers.md)` and to a section as `[Line interval](05-layers.md#line-interval)`
  (the anchor is the heading in lowercase, spaces as hyphens, other punctuation dropped).
- Put a button's icon before its name the first time a section describes it: `{{file.new}} New`. The names are the keys
  of `src/lib/icons.json` (the toolbar and menu icons, always the app's own) and of `icons.json` here (icons the app
  draws beside their button: tools, shapes, layers, pages). `make-help.py` stops if a name is wrong or if an icon in
  `icons.json` no longer matches the app. Not in headings.
- No screenshots yet: where one would help, leave a line `<!-- screenshot: what it should show -->`.
