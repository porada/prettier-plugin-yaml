# Project Documentation

See [`AGENTS.md`](../AGENTS.md) for project instructions.

The plugin uses `yaml` to rewrite the document stream before Prettier formats it. This lets it remove unnecessary quotes by default and apply a consistent collection style when requested. Its options also apply when Prettier uses the YAML parser for front matter and fenced `yaml` code blocks in Markdown or for configuration files.

With `embeddedLanguageFormatting: 'auto'`, Prettier’s YAML printer tries to format `.lintstagedrc`, `.prettierrc`, and `.stylelintrc` as JSON. This can turn the plain string `0X1F` into a number or rewrite `1e0` as `1`. When the plugin applies its YAML options, it keeps the file in YAML if the output meets any of these conditions.

- A scalar contains a backslash outside double quotes. The JSON printer can introduce double quotes that turn a literal backslash into an escape.
- A scalar in plain style begins or ends with whitespace that JavaScript trims. The JSON parser can discard that whitespace and read a string as a number or an empty array slot.
- A scalar in plain style contains `/*`, `//`, `<!--`, or `-->`. The JSON printer can treat part of the string as a comment and reformat the rest.
- A scalar starts with a sign, a digit, or a period followed by a digit, but doesn’t match [`STABLE_JSON_DECIMAL`](../src/preprocess-yaml/index.ts). For example, `0.5` matches, but `1.0` and `00` don’t.
- An implicit mapping key is a non-string scalar, such as `true` in `{true: foo}`.
- The file starts with a dash followed by a space. The JSON parser can read the sequence `- 1` as the number `-1`.

In these cases, the plugin substitutes the YAML printer’s output only when the root `embed` hook successfully formats the entire file as JSON. It ignores surrounding whitespace when comparing the text. Custom printers can still embed fragments and handle failed requests as usual.

## Accepted Limitations

Use the [library comparisons](../AGENTS.md#review-formatting-behavior) to identify which step caused a change. The plugin sets `lineWidth: 0` to keep `yaml` from wrapping strings.

- Prettier trims whitespace from both ends of **front matter** before parsing the YAML. If the plugin removes quotes there, the next pass can change a key or value. For example, a final `"true\u00A0"` can become the boolean `true`. A final block scalar can lose spaces, tabs, or line breaks.
- During **serialization**, `yaml` can rewrite unresolved `!!bool` or `!!null` strings or move a comment on a later pass. If `yaml` alone reproduces a data change, the next pass applies the options to that new data. For example, `yaml` writes `!!str {}` as the string `undefined`, which `yamlQuoteValues` then quotes.
- During **printing**, plain Prettier can add line breaks to block scalars. The exclusion requires valid, data-preserving intermediate YAML consistent with the enabled options.

### Collections

The plugin doesn’t support sequences or mappings as keys. A string inside such a key can gain a line break on each pass. When the key is a multi-line flow mapping, Prettier can drop the `?` marker and produce invalid YAML.

When an empty key has a block mapping or sequence as its value, Prettier can put the first entry on the same line as the outer colon. The result, such as `: foo: bar` or `: - foo`, is invalid YAML.

In a `!!set`, `yamlQuoteValuesMatching` skips the required null value of each member, whether written or omitted. Empty mappings and sequences keep their `{}` and `[]` delimiters even in block style.

With `yamlCollectionStyle: 'flow'`, the plugin makes an exception when `yaml` attaches a trailing comment to a sequence item, mapping key, or mapping value. All enclosing collections use block style. Prettier can otherwise move the comment or print a comma directly before `#`, which prevents `yaml` from parsing the output. For consistency, the plugin also applies block style to the commented collection itself, regardless of its original style. Other collections still use flow style.

Leading comments and comments after the document root don’t affect the choice. Trailing comments on bare keys (`? foo # Comment`) and empty values (`foo: # Comment`) both trigger block style.

After formatting, `yaml` can attach a comment to a different node or treat a trailing comment as a leading one. The affected collections can switch from flow to block style or vice versa on a later pass. If `yaml` attaches consecutive comments to a bare key, the plugin can write an explicit `null` on the next pass.

In flow sequences tagged `!!omap` or `!!pairs`, Prettier can misplace a comma when an empty key has a comment. This can happen when `yamlCollectionStyle` is unset and the sequence keeps its original flow style. The comma can fall inside the comment or directly before the `#`. This can change the comment or layout, drop an entry, or cause `yaml` to reject the output on a later pass. If the last key is empty and carries an anchor or a `!!null` tag, Prettier can throw even without a comment.

If the last item in a flow sequence is an empty `!!null` with a comment, Prettier can put the trailing comma on a separate line. The `yaml` parser then rejects the output on the next pass. This includes `!!null ""`, which `yaml` writes without the quotes.

A scalar key is multi-line if its parsed string contains a carriage return (`\r`) or line feed (`\n`), even when written as an escape. The [second-pass stability requirement](../AGENTS.md#review-formatting-behavior) covers single-line keys and multi-line values. It excludes layout changes caused by a multi-line key, including changes to neighboring entries and enclosing collections. The rules for quoting, data preservation, and valid output still apply, subject to their documented exceptions.

For example, Prettier can add or drop a colon when a mapping entry has no written value. This can change whether `yaml` treats the keys as implicit on the next pass. It may then add or remove quotes around a multi-line key or spell out its omitted value as `null` without changing the data.

If a scalar key with an omitted value has a multi-line comment, `yaml` can print the comment below the key. This can happen when the comment starts on the key’s line or below the last key in a mapping. Prettier can then put the colon inside the comment. The output can fail to parse or turn a mapping into a string.

With `yamlCollectionStyle: 'flow'`, the plugin supplies an explicit `null` for a bare key with a multi-line comment and moves the comment to the value. This keeps the colon outside the comment. Members of `!!set` keep their omitted values.

### Cursor and Range Formatting

An active cursor or a partial range leaves formatting to Prettier. The plugin skips its YAML options and input duplicate-key checks.

Prettier removes a leading byte order mark and normalizes line endings to LF before the plugin sees the text and offsets. A cursor before the mark becomes inactive (`cursorOffset: -1`). The plugin compares `rangeEnd` with the input length on each pass. If line ending normalization or an earlier `preprocess` hook shortens the text enough, a range starting at zero can cover the whole result on the next pass, enabling YAML options and duplicate-key checks.

With `insertPragma` enabled, `requirePragma` disabled, and no active cursor, the plugin uses the built-in YAML printer’s prefix and the range end to recognize an insertion.

- If the input already starts with `# @format\n\n` and the range runs from zero to `input.length - 11`, the plugin mistakes the 11-character prefix for a fresh insertion. It applies YAML options and checks duplicate keys even outside the range.
- If a custom inserter lengthens the input during whole-file formatting and the result misses that prefix or range, the original range end looks partial. The plugin skips even default quote removal and input duplicate-key checks. If the inserted text contains a recognized pragma, the next pass skips insertion and applies those options and checks.

### Error Locations

Prettier uses `loc` to highlight errors in the original source. When an earlier `preprocess` hook changes the input, the plugin keeps `yaml`’s diagnostic for the edited text but omits `loc`.

With `insertPragma` enabled and `requirePragma` disabled, the plugin also omits `loc` if insertion may have shifted the source.

- A printer without an `insertPragma` hook cannot shift the source.
- For the exact `printers.yaml.insertPragma` function from the plugin’s ES module import, the text and range must match [built-in insertion](#cursor-and-range-formatting).
- With an unknown inserter or no printer available, the plugin omits `loc` even if the file already has a pragma. The CommonJS build supplies a different function and counts as unknown.

When a custom insertion [bypasses preprocessing](#cursor-and-range-formatting), Prettier reports its own diagnostics against the text after insertion.

### Ignore Directives

The plugin skips its YAML options and input duplicate-key checks for an ignore directive only when `yaml` attaches `# prettier-ignore` as the last line of a leading comment on a document or node. It skips the whole file to avoid rewriting ignored text before Prettier can honor the directive. Blank lines may follow it. Other placements alone leave preprocessing active, including text inside a scalar, inline comments after values, or a leading directive followed by another comment line, even a bare `#`.

Attachment depends on the directive’s position and the nodes around it.

- After `key:`, a scalar, collection, or alias starting on a later line can receive a leading directive. Written `""` and `null` qualify. A tag alone or an absent value does not.
- After a block or flow mapping entry, a directive before a key with no written content (`: value`) attaches as an ordinary comment. A written empty string (`"": value`) can receive a leading directive. Between explicit keys, the directive can attach to the preceding valueless key instead, including in a `!!set`. An intervening value can let the directive lead the next key.
- A standalone directive before `%YAML` or `%TAG` and an inline directive after `---` in a document with content count as leading comments. Prettier can still reformat a following collection.

Prettier can move a block scalar value’s leading `# prettier-ignore` onto its header without changing the parsed data, so `yaml` no longer treats it as leading and the next pass applies the file’s YAML options if no other directive qualifies.

### Key Quoting

The plugin reports duplicate mapping keys by design. It doesn’t detect every duplicate.

The input duplicate-key check matches a node to itself. Otherwise it compares only scalars, using strict equality of resolved values except for two non-`NaN` numbers with source text for both, which it compares by exact numeric value. Distinct `NaN` nodes and separately resolved objects such as timestamps do not match. Tag resolution can also enforce its own duplicate-key rules. For example, `!!omap` rejects two `NaN` keys.

Quoting options leave alias nodes intact. Even with `yamlQuoteKeys` enabled, an alias key stays an alias.

#### Implicit Key Length

In block mappings and single pairs inside flow sequences, `yaml` requires the colon to fall within 1,024 characters of an implicit key’s start. In a block mapping, the plugin silently keeps a plain string key without a tag or anchor unquoted if adding quotes would exceed that limit. This can happen with a key of 1,023 or 1,024 characters even when a quoting option matches it.

When `yaml` writes an explicit key, Prettier can drop the `?` marker, leaving an implicit key that exceeds the limit and fails to parse on the next pass. This can happen with tags, anchors, non-string keys, quoted multi-line keys whose line breaks become escapes, or a long key followed by a newly written `null` value.

When a key over the limit has an omitted or empty value and the next key is empty, the entries can merge before Prettier runs. In block style, `yaml` writes `?` before the long key. The next entry’s colon can then make that entry part of the long key’s value.

In flow-style `!!pairs` and `!!omap` sequences, quoting a key, adding a missing value, or rewriting a braced or explicit pair can push it past that limit. The plugin then discards its own edits to the entire stream and passes the input it received after any earlier preprocessing to Prettier. It warns once and includes the file path when available. Each fenced YAML block is a separate stream.

Prettier can drop an empty value’s colon or a tag or anchor inside braces. If the keys then fit, the next pass can apply the plugin’s options.

#### Key Collisions

A collision occurs when two distinct keys become the same string, either directly through `yamlQuoteKeys` or `yamlQuoteKeysMatching`, or through an alias to an anchored scalar converted by either key option or `yamlQuoteValuesMatching`. Every alias takes the anchor’s new type, even without a collision.

For **sibling** keys, `!!omap` rejects direct collisions on the first pass. Ordinary mappings and `!!set` can print both keys, then fail duplicate-key validation on the next pass. With an alias on either side, formatting stays stable, but conversion to JavaScript keeps only one mapping entry or set member and rejects duplicate `!!omap` keys. `!!pairs` retains both entries throughout in either case.

When the keys meet through a **merge**, formatting stays stable. Consumers that apply merges, including `yaml` in YAML 1.1, prefer an explicit entry in the receiving mapping. Among merge sources, the first source containing the key wins.

### Parser Composition

Prettier must select this plugin’s parser. [List it last](../README.md#usage) among plugins that register the selected parser name. A plugin that supplies only `printers.yaml` can appear in either position. Its `insertPragma` hook can affect [preprocessing](#cursor-and-range-formatting) and [error locations](#error-locations) if Prettier selects that printer.

The plugin supports only one registration per formatting call. This limit covers repeated entries for the same object and separately loaded copies of any version. Register each earlier parser only once. All YAML parsers must use Prettier’s `yaml` AST format. Earlier parsers must leave `options.plugins`, `options.parser`, and `options.astFormat` unchanged. They must not copy, inherit from, wrap, re-register, or call this plugin’s parser.

The plugin delegates `preprocess` and `parse` to the nearest earlier parser registered under the selected name. Both hooks share that parser, even when it’s loaded lazily. If it omits `preprocess`, no earlier preprocessor runs. The plugin applies YAML options and checks for duplicate keys after prior preprocessing. It uses the earlier parser’s location functions during delegation and after a successful parse. Changes to those functions carry over between hooks. If the earlier preprocessor changes the text, the plugin [omits `loc` from diagnostics](#error-locations).

Prettier checks pragmas with the built-in YAML predicates. A pragma recognized only by an earlier parser has no effect, so `requirePragma` skips the file and `checkIgnorePragma` permits formatting.

### Scalar Styles

When the plugin restyles a string as a block scalar, `yaml` can combine several lines of comments into one comment on the block header.

Default quote removal requests plain style. `yamlBlockStyle` requests folded or literal style for multi-line string values outside flow collections, subject to value quoting. The plugin checks the style of each enclosing collection after applying [`yamlCollectionStyle`](#collections). In a sequence tagged `!!pairs` or `!!omap`, `yaml` resolves an entry such as `- { a: b }` to a pair, leaving no flow mapping around `b`. String mapping keys follow the key quoting options, which request plain or double-quoted style even for folded or literal keys.

If a string key or value contains `U+FEFF`, `U+FFFE`, or `U+FFFF`, the plugin never changes it to plain or block style. Even with `singleQuote: true`, it requests double quotes for a block scalar in a collection written in flow style and for a plain or single-quoted scalar whose parsed value contains a line break. Otherwise, it keeps the source style, so a plain scalar that spans several lines but folds to one stays plain. Options that request double quotes still apply. The final quote style can change when `yaml` or Prettier prints the string.

In scalar content, YAML allows a raw `U+FEFF` only inside quotes. Converting a flow mapping to block style can put an unquoted key’s leading `U+FEFF` at the start of the document. The parser then treats it as a byte order mark and drops it from the key. `U+FFFE` and `U+FFFF` fall outside YAML’s printable character set. Writing either character unescaped, even inside quotes, is a fault in `yaml`.

For string keys and values that contain none of these three characters, the plugin requests double quotes if a line feed (`\n`) in the parsed value immediately precedes or follows a whitespace character. Here, whitespace means any character JavaScript’s `trim()` removes except an ASCII space, a tab (`\t`), or another line feed. Outside flow collections, the plugin keeps the source style of block scalars and honors `yamlBlockStyle` for values. Options that request double quotes take precedence.

Outside flow collections in the output, the plugin requests double quotes for quoted multi-line string keys with trailing blank lines, spaces, or tabs. Prettier can add blank lines or trim whitespace when it prints these keys as block scalars. With `proseWrap: 'preserve'`, this safeguard also joins the key’s comment lines to keep the [colon out of the comment](#collections). If a quoting option already requires double quotes for the key, the plugin skips this safeguard and leaves the comment lines separate.

The same quoting rule applies to a quoted multi-line string value at the end of an embedded YAML stream unless an explicit `yamlBlockStyle` takes precedence. This keeps Prettier from trimming trailing whitespace on the next pass through front matter. The YAML parser can’t distinguish front matter from fenced code, so the rule applies to both.

A trailing comment or document end marker (`...`) doesn’t affect which value counts as last.

When `yamlQuoteKeysMatching` or `yamlQuoteValuesMatching` matches a string, the plugin requests double quotes on one line. This can change the quote style and escapes even when the string already requires quotes.

When `yaml` would otherwise choose single quotes under `singleQuote: true`, Prettier keeps the matched form double-quoted if it contains an escape other than `\"`. A tab can become `\t` or a physical line break can become `\n` without changing the string.

An explicitly tagged scalar follows string rules whenever `yaml` resolves it to a JavaScript string. The plugin uses the string writer for custom-tagged strings and unresolved `!!int` and `!!float` strings. Quoting options skip explicitly tagged non-strings. Their tag writers determine the spelling.

Prettier can treat a document as empty when its only value is a plain scalar made up of whitespace that JavaScript trims. For example, removing the quotes around a lone `U+2028` can leave a blank document on the next pass.

When a new style assigned to a string node fails to parse as the same string in context, the plugin restores the source style. This can preserve significant whitespace or keep a colon from becoming mapping syntax.

When `yaml` can’t honor a request for plain style, it chooses quotes or a block. If the writer falls back to a block for a multi-line value or explicit key, it uses `yamlBlockStyle`, or literal by default. When the node retains its source block style, the plugin passes any `yamlBlockStyle` setting to `yaml` as `blockQuote` without a read-back check. With or without that setting, `yaml` decides whether to write a block and quotes strings that end in a line break followed by spaces or tabs.

## Scalar Spelling

When a block mapping is the value of a mapping entry, an anchor or tag on its empty first key can attach to the entire mapping. The plugin writes `null` if the key resolves to null and quotes the key if it resolves to an empty binary value. Key quoting options can still convert an untagged null key to the string `"null"`. In a `!!set`, the `?` marker already keeps the anchor or tag on the key.

In a block mapping, `yaml` writes `?` before alias keys and bare keys with a trailing comment. When the value has no text, a colon on the next line can make the following entry part of that value. To keep the entries separate, the plugin writes the next empty key as `null` unless an anchor or tag already precedes the colon.

For alias keys, the plugin checks the value before applying quoting options. It still writes the next empty key as `null` when the alias’s empty binary value has quotes or block style, or when `yamlQuoteValuesMatching` turns an empty value into `"null"`.

The plugin writes numbers from their source text. Writing the parsed JavaScript number can round a large integer or lose precision in a decimal.

Key quoting options never add quotes to an untagged `<<` key. In plain style, this key resolves to the merge symbol in YAML 1.1 and to a string in the default YAML 1.2 schema. Quoting it would disable the merge for consumers that honor it, even in YAML 1.2.

For every string key spelled `<<`, the plugin requests plain style if the key was plain and quotes otherwise, regardless of tag or key quoting options. Untagged keys and keys with tags outside the `tag:yaml.org,2002:` namespace keep that distinction. In YAML 1.1, `yaml` applies a merge when a plain `<<` key resolves to the string `<<` or the merge symbol. An explicit `!!merge` keeps its merge interpretation in either schema and can print as plain `<<` even when quoted in the source.

For `<<` keys with any other `tag:yaml.org,2002:` tag, the output is unspecified. The tag’s writer decides the spelling. The plugin substitutes the string writer for unresolved numeric and timestamp strings. In YAML 1.1, the stock `!!str` writer quotes a plain `!!str <<` key.

The YAML 1.1 merge writer emits plain `<<` even for strings, so the plugin uses the string writer when it selects a non-plain style for them. An untagged `<<` string value follows the usual style rules. Unnecessary quotes come off by default, value quoting options can request them, and a folded or literal block can keep its style.

When a comment separates two documents, Prettier can trim trailing whitespace from the preceding block scalar or include the comment in its value. The plugin adds `...` before the comment if the root scalar uses block style, is a string with a line break, or is a string starting with `---` or `...`. If the last scalar in a collection is a block string or contains a line break, the plugin checks its last line. An empty line or a trailing space or tab also calls for `...`.

In the YAML 1.1 schema, the plugin writes both implicit and explicitly tagged timestamps from their source text. When the schema carries forward in a stream, `yaml` repeats the `%YAML 1.1` directive on later documents. The plugin writes `%YAML 1.2` when the next document switches back to the default schema, even if `yaml` omits the directive that caused the switch. It ends the preceding document with `...` before later directives. In the default YAML 1.2 schema, untagged date-like text stays a string, and `yaml` can rewrite an explicit `!!timestamp` in UTC and discard fractional digits beyond milliseconds.

### String Representation

For all four quoting options, a scalar is in key position only when it is itself the key of a parsed pair. Every other scalar is in value position, including mapping values, ordinary sequence items, and a scalar at the document root.

In a sequence explicitly tagged `!!pairs` or `!!omap`, `yaml` resolves a bare entry such as `- foo` to a pair with `foo` as its key.

The key and value patterns test scalar nodes in their respective positions, and an omitted mapping value can match as `null`. Neither pattern tests a collection or an [alias](#key-quoting) node.

For `yamlQuoteKeysMatching` and `yamlQuoteValuesMatching`, the string representation of a number or timestamp is its source text. When a quoting option converts one to a string, it writes that same text. Converting a parsed timestamp to a JavaScript date string would make the result depend on the local time zone.

Booleans and null use `true`, `false`, and `null` for both matching and quoting. This lets the [README’s boolean and null example](../README.md#how-do-i-automatically-quote-integer-values) match spellings such as `True` and `~`.
