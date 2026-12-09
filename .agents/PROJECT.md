# Project Documentation

See [`AGENTS.md`](../AGENTS.md) for project instructions.

## Accepted Limitations

### Block Scalars

Outside flow collections, `yamlBlockStyle` or [default quote removal](#scalar-styles) can move a quoted value’s inline comment onto a literal or folded block header. If the value is non-empty and its first content line is empty after JavaScript’s `trim()`, Prettier adds one leading line break per pass.

Unquoting a key with multiple trailing breaks can produce `|+` or `>+` in a `!!set` or a block mapping whose entries all omit `:`. Immediately before the final document’s `...` or stream end, a valueless key in either style gains one trailing break per Prettier pass.

Unquoting a nested mapping’s last value can produce a `|+` block. If a comment at that mapping’s indentation follows, Prettier adds two trailing breaks per pass when the comment ends the stream and can add one per pass before an enclosing collection’s next entry.

When the plugin restyles a valueless folded or literal key that opens the stream without `---`, Prettier can expose its leading `U+FEFF` as a byte order mark. YAML then drops it from the key.

### Cursor and Range Formatting

When the plugin detects an active cursor offset or a partial range, it passes the text through to Prettier without applying its YAML options or rejecting duplicate keys.

With `insertPragma` enabled, `requirePragma` disabled, and no active cursor, the plugin uses the built-in YAML printer’s prefix and the range end to detect pragma insertion.

- If the input already starts with `# @format\n\n` and the range runs from zero to `input.length - 11`, the plugin mistakes that 11-character prefix for a fresh insertion. It preprocesses the whole file and can rewrite text or reject duplicate keys outside the requested range.
- During whole-file formatting, a custom inserter can lengthen input that lacks a recognized pragma. If the result doesn’t match the built-in prefix and range, the original range end looks partial. The plugin skips even default quote removal and duplicate-key validation. If Prettier recognizes a pragma in the inserted text, the next pass skips insertion and the plugin can change the output or reject duplicate keys.

### Error Locations

When the plugin parses YAML after an earlier `preprocess` hook changes the text, a parse error’s line and column refer to the edited input. The plugin keeps the `yaml` diagnostic and omits the location Prettier would use to highlight the original text. With `insertPragma` enabled and `requirePragma` disabled, it also omits that location if the text and range match an insertion by the built-in YAML printer or if the active pragma inserter is custom or unknown. When a custom insertion [causes the plugin to skip preprocessing](#cursor-and-range-formatting), Prettier’s own diagnostics can point into the text after insertion.

### Ignore Directives

A `# prettier-ignore` directive in any document leaves the whole file to Prettier. This keeps preprocessing from rewriting ignored text before Prettier sees it. The directive must be the last comment line in a leading comment on a document or node. Blank lines may follow it, but another comment line, even a bare `#`, prevents the match. An inline comment after a value or the same text inside a scalar doesn’t trigger the fallback.

For `key: # prettier-ignore`, `yaml` reports a leading comment only if a value starts on a later line (block or flow collection, scalar, or alias). Prettier can still reformat those collections. A standalone `# prettier-ignore` before `%YAML` or `%TAG` also counts as a leading comment. Both placements bypass YAML options for the whole file, even with a blank line after the comment.

### Key Quoting

In an ordinary mapping, `yamlQuoteKeys` or `yamlQuoteKeysMatching` can turn `1` beside `"1"` into two directly written `"1"` keys. The first formatting pass writes both keys and the next pass rejects them. The same happens to the members of `!!set {1, "1"}`. For `!!omap` entries `1: a` and `"1": b`, Prettier rejects the duplicate keys when it parses the converted entries on the first pass.

If a collision involves an alias key, the output can stay stable while one entry overrides the other when read. This can happen with `yamlQuoteValuesMatching` alone if converting an anchored non-string value makes an alias key resolve to the same string as a sibling key.

Key quoting can convert a non-string key in a merged mapping to match a string key written in the receiving mapping. Formatting succeeds and the output is stable. For consumers that apply the merge, including `yaml` in its YAML 1.1 schema, the explicit entry overrides the merged one.

When either key quoting option converts an anchored non-string scalar key, formatting can succeed and produce stable output even though every alias to that key now resolves to the new string, including aliases used as values.

### Parser Composition

Parser composition requires Prettier’s `yaml` AST format for both prior parsers and wrappers. The plugin supports the [documented plugin order](../README.md#usage), with this plugin last among YAML plugins. It also recognizes wrappers that spread its parser or inherit from it by prototype. A selected wrapper built by hand lacks the marker that identifies it as already running. If it calls back into this plugin, its hook can run twice.

A wrapper that edits the text before calling this plugin’s `preprocess` directly gives the plugin only the edited text. Error locations then refer to that text. If the wrapper makes the text longer, the original range end can look like a partial range, so the plugin skips its options and the duplicate-key check.

### Scalar Styles

When the plugin selects a new style for a string, it checks whether the text `yaml` would write parses as the same string. If the check fails, the plugin falls back to the source style. Quotes can therefore stay around a string when a colon at the end of a line would become mapping syntax or when the parser would consume a leading `U+FEFF` as a byte order mark. A string of whitespace and line breaks can also keep its quotes if removing them or applying `yamlBlockStyle` would lose whitespace. For example, `" \n"` stays quoted with default options.

When the plugin removes quotes from a multi-line string outside flow collections, `yaml` can write a literal block if the value cannot be written plain. This can happen with default options.

When `yaml` writes a folded or literal key in a block mapping as an explicit plain or quoted key, Prettier can drop the `?`. If the resulting implicit key exceeds 1,024 UTF-16 code units, the next formatting pass rejects it. This can happen with default options or either key quoting option.

### Whitespace in Multi-Line Flow Scalars

In multi-line plain or quoted scalars, Prettier can strip whitespace that YAML preserves but JavaScript’s `trim()` removes. It does so immediately before an internal line break or after the next line’s indentation.

Quote removal can expose an escaped `\n` as a physical break in plain style at any length. Inside a collection, `yamlCollectionStyle: 'flow'` can also convert a block scalar to plain style.

### YAML Round Trip

The plugin sets `lineWidth: 0` to keep `yaml` from wrapping strings. When a line break represents a space in a folded block scalar or a multi-line plain or quoted scalar, `yaml` alone with this setting can print the text on one line where plain Prettier keeps the original break. The `yaml` printer can also insert a blank line before a comment that ends a document.

When a collection keeps its flow style or `yamlCollectionStyle: 'flow'` converts it to that style, `yaml` treats an inline comment after the last item’s trailing comma as belonging to the collection. It can print the comment after the closing brace or bracket. If the input already contains the comma, parsing and printing that input with `yaml` alone reproduces the first-pass move. If Prettier adds the comma, parsing and printing the first-pass output with `yaml` alone reproduces the move on the next pass. Prettier can move the comment past later entries and outside an enclosing mapping, and successive passes can move it outward through nested sequences. These moves preserve the parsed data.

Duplicate keys that resolve to timestamps or binary data can pass the uniqueness check. Each occurrence resolves to a separate object, and the key comparison tests those objects by identity. The same keys pass with `yaml` alone.

See [Scalar Spelling](#scalar-spelling) for how `yaml` rewrites explicit timestamps in the default YAML 1.2 schema.

## Scalar Spelling

The plugin writes numbers from their source text. Writing the parsed JavaScript number can round a large integer or lose precision in a decimal.

For a string key spelled `<<`, the plugin requests plain style if the key was plain and quotes otherwise, regardless of tag or key quoting options. In YAML 1.1, `yaml` applies a merge when a plain `<<` key resolves to the string `<<` or the merge symbol. Without a tag, a plain `<<` key resolves to a merge symbol in YAML 1.1 and to a string in the default YAML 1.2 schema. Some consumers honor plain `<<` as a merge key even in YAML 1.2, and quoting the key disables that merge.

The YAML 1.1 merge writer emits plain `<<` even for strings, so the plugin uses the string writer when it selects a non-plain style for them. The stock `!!str` writer still quotes a plain `!!str <<` key in YAML 1.1. An untagged `<<` string value follows the usual style rules. Unnecessary quotes come off by default, value quoting options can request them, and a folded or literal block can keep its style.

In the YAML 1.1 schema, the plugin writes both implicit and explicitly tagged timestamps from their source text. When the schema carries forward in a stream, `yaml` repeats the `%YAML 1.1` directive on later documents. The plugin ends the preceding document with the required `...` marker before any later directives. In the default YAML 1.2 schema, untagged date-like text stays a string, and `yaml` can rewrite an explicit `!!timestamp` in UTC and discard fractional digits beyond milliseconds.

### String Representation

For `yamlQuoteKeysMatching` and `yamlQuoteValuesMatching`, the string representation of a number or timestamp is its source text. When a quoting option converts one to a string, it writes that same text. Converting a parsed timestamp to a JavaScript date string would make the result depend on the local time zone.

Booleans and null use `true`, `false`, and `null` for both matching and quoting. This lets the [README’s boolean and null example](../README.md#how-do-i-automatically-quote-integer-values) match spellings such as `True` and `~`.
