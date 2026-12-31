# Project Documentation

See [`AGENTS.md`](../AGENTS.md) for project instructions.

The plugin uses `yaml` to rewrite the document stream before Prettier formats it. This lets it remove unnecessary quotes by default and apply a consistent collection style when requested. Its options also apply when Prettier uses the YAML parser for front matter and fenced `yaml` code blocks in Markdown or for configuration files.

With `embeddedLanguageFormatting: 'auto'`, Prettier’s YAML printer tries to format `.lintstagedrc`, `.prettierrc`, and `.stylelintrc` as JSON. This can turn the plain string `0X1F` into a number or rewrite `1e0` as `1`. When the plugin applies its YAML options, it keeps the file in YAML if the output meets any of these conditions.

- A mapping value is omitted. For example, the JSON parser can read `{ foo:1 }` as a key `foo` with the value `1` instead of a key `foo:1` with a null value.
- A scalar contains a backslash outside double quotes. The JSON printer can introduce double quotes that turn a literal backslash into an escape.
- A scalar in plain style begins or ends with whitespace that JavaScript trims. The JSON parser can discard that whitespace and read a string as a number or an empty array slot.
- A scalar in plain style contains `/*`, `//`, `<!--`, or `-->`. The JSON printer can treat part of the string as a comment and reformat the rest.
- A scalar starts with a sign, a digit, or a period followed by a digit, but doesn’t match [`STABLE_JSON_DECIMAL`](../src/preprocess-yaml/index.ts). For example, `0.5` matches, but `1.0` and `00` don’t.
- An implicit mapping key is a non-string scalar, such as `true` in `{true: foo}`.
- The file starts with a dash followed by a space. The JSON parser can read the sequence `- 1` as the number `-1`.

In these cases, the plugin substitutes the YAML printer’s output only when the root `embed` hook successfully formats the entire file as JSON. It ignores surrounding whitespace when comparing the text. Custom printers can still embed fragments and handle failed requests as usual.

## Accepted Limitations

Use the [library comparisons and exclusions](../AGENTS.md#review-formatting-behavior) to identify which step caused a change. The plugin sets `lineWidth: 0` to keep `yaml` from wrapping strings.

- Prettier trims whitespace from both ends of **front matter** before parsing the YAML. If the plugin removes quotes there, the next pass can change a key or value. For example, a final `"true\u00A0"` can become the boolean `true`. Prettier also trims **Vue custom blocks** such as `<i18n lang="yaml">` before parsing. In either context, a final block scalar can lose trailing spaces, tabs, or line breaks, including on the next pass after a quoted value becomes a block. In fenced Markdown, a string containing only `"\n"` can lose its line break at the root or gain one in a sequence when printed as a block.
- During **serialization**, `yaml` can rewrite unresolved `!!bool` or `!!null` strings or move a comment on a later pass. In a block scalar containing only whitespace, it can also drop indentation or include a final document comment in the value. If `yaml` alone reproduces a data change, the next pass applies the options to that new data. For example, `yaml` writes `!!str {}` as the string `undefined`, which `yamlQuoteValues` then quotes.
- During **printing**, plain Prettier can add line breaks to block scalars, including on every pass for blocks that keep trailing blank lines. It can drop a comment before a document marker or move a neighboring comment into a multi-line string in a flow mapping. When `yaml` writes a double-quoted string, it can escape a space just before `\n`. With `proseWrap: 'always'`, Prettier can drop that space when it wraps the string. Wrapping can also drop a tab beside a space or leave a folded block with too little indentation.

### Collections

The plugin doesn’t support omitted keys or keys that are aliases, sequences, or mappings. With these keys, formatting can fail, change data, produce invalid YAML, or change the output again on a second pass. The exclusion covers only problems those keys cause, so unrelated entries keep their usual guarantees.

A key is omitted if it has no written content apart from any anchor or tag, as in `: value`, `&k : value`, or `!!null : value`. Written scalar keys such as `""`, `null`, `&k foo`, and `!Ref foo` remain supported. In `foo:`, only the value is omitted.

In block style, the plugin can spell out an omitted key as `&k null` or `!!binary ""` to [keep the anchor or tag on the key](#scalar-spelling). After an alias key or a bare key with a trailing comment, the plugin can write the next omitted key as `null` to keep the entries from merging. This can happen even when the alias’s value gains quotes during formatting.

In a `!!set`, `yamlQuoteValuesMatching` skips the required null value of each member, whether written or omitted. Empty mappings and sequences keep their `{}` and `[]` delimiters even in block style.

With `yamlCollectionStyle: 'flow'`, the plugin makes an exception when `yaml` attaches a trailing comment to a sequence item, mapping key, or mapping value. All enclosing collections use block style. Prettier can otherwise move the comment or print a comma directly before `#`, which prevents `yaml` from parsing the output. For consistency, the plugin also applies block style to the commented collection itself, regardless of its original style. Other collections still use flow style.

Even without a style request, an empty value with a trailing comment forces its enclosing collections into block style. This applies to written colons such as `foo: # Comment` when the value has no anchor or tag.

In YAML 1.1, a key with an anchor or tag in `!!omap` or `!!pairs` needs braces around the pair. The writer omits them, so the sequence and its enclosing collections use block style instead. This applies when the pair has a value or quoting supplies one. This includes a timestamp key that needs a tag to preserve a tab. A property on the value alone doesn’t require block style.

With either collection style, a flow collection with a trailing `# prettier-ignore` stays in flow style when it’s the value of an anchored or tagged scalar key. Moving the comment onto its own line can cause Prettier to ignore the next key. The enclosing collections use block style. When a pair requires block style inside the document, the plugin moves the marker to the last printed node if it has no trailing comment. In a `!!set`, that’s the member’s key. Without a style request, the marker stays outside any nested flow collection. A trailing comment inside the value takes precedence and forces block style throughout its enclosing collections. In that case the marker can still move, and Prettier can print the next entry with inconsistent indentation. For example, at `tabWidth: 4`, a nested key can become a sibling of its parent.

Leading comments and comments after the document root don’t affect the choice. This includes [block key header comments](#scalar-styles) that the plugin moves before the value prior to choosing collection styles. Trailing comments on bare keys (`? foo # Comment`) and empty values (`foo: # Comment`) both trigger block style.

In YAML 1.1 flow collections, the plugin writes an empty, untagged value without an anchor as `null` before a comma. The colon alone would touch the comma. Quoting options and the rules for `!!set` still apply.

Converting a YAML 1.1 `!!omap` or `!!pairs` to block style can [turn a bare `<<` key into a merge symbol](#scalar-spelling).

At narrow widths, Prettier can put a comma inside an empty collection. With a bare key, it can put the colon inside a comment or take an extra pass to settle the spacing.

After formatting, `yaml` can attach a comment to a different node or treat a trailing comment as a leading one. The affected collections can switch from flow to block style or vice versa on a later pass. If `yaml` attaches consecutive comments to a bare key, the plugin can write an explicit `null` on the next pass.

The `yaml` writer can drop the quotes from `!!null ""`. If this key has no value and comes last in a flow mapping or a flow sequence tagged `!!omap` or `!!pairs`, Prettier can throw.

If the last item in a flow sequence is an empty `!!null` with a comment, Prettier can put the trailing comma on a separate line. The `yaml` parser then rejects the output on the next pass. This includes `!!null ""`.

A scalar key is multi-line if its parsed string contains a carriage return (`\r`) or line feed (`\n`), even when written as an escape. The [second-pass stability requirement](../AGENTS.md#review-formatting-behavior) covers supported single-line keys and multi-line values. It excludes layout changes caused by a multi-line key, including changes to neighboring entries and enclosing collections. The rules for quoting, data preservation, and valid output still apply, subject to their documented exceptions.

For example, Prettier can add or drop a colon when a mapping entry has no written value. This can change whether `yaml` treats the keys as implicit on the next pass. It may then add or remove quotes around a multi-line key or spell out its omitted value as `null` without changing the data.

If a bare key in a flow collection or a multi-line key with an omitted value has a multi-line comment, `yaml` can print the comment below the key. This can happen when the comment starts on the key’s line or below the last key in a mapping. Prettier can then put the colon inside the comment. The output can fail to parse or turn a mapping into a string.

For a single-line scalar key in block style, the plugin writes an explicit `null` and moves the comment to the value if the comment spans several lines or ends in a blank line. This keeps the colon outside the comment. With `yamlCollectionStyle: 'flow'`, the same safeguard applies to multi-line keys. Members of `!!set` keep their omitted values. When quoting `null` supplies a value for a bare key in `!!omap` or `!!pairs` and the key has a multi-line trailing comment, the sequence and its enclosing collections use block style even without a style request. Otherwise, Prettier can put the closing bracket inside the comment.

### Cursor and Range Formatting

When you format a file directly with the `yaml` parser, an active cursor or a partial range leaves formatting to Prettier. The plugin skips its YAML options and input duplicate-key checks. Prettier resets the cursor and range before formatting embedded YAML, so the plugin can still apply its options and check for duplicate keys there.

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

Prettier can move a block scalar value’s leading `# prettier-ignore` onto its header without changing the parsed data, so `yaml` no longer treats it as leading and the next pass applies the file’s YAML options if no other directive qualifies. Conversely, when a tagged or anchored bare key gains a null value, a trailing `# prettier-ignore` can become a leading directive for the next key. Ordinary comments can also move across `...` on the next pass.

### Key Quoting

The plugin reports duplicate mapping keys by design. It doesn’t detect every duplicate.

The input duplicate-key check matches a node to itself. Otherwise it compares only scalars, using strict equality of resolved values except for two non-`NaN` numbers with source text for both, which it compares by exact numeric value. Distinct `NaN` nodes and separately resolved objects such as timestamps do not match. Tag resolution can also enforce its own duplicate-key rules. For example, `!!omap` rejects two `NaN` keys.

Quoting options leave alias nodes intact.

#### Implicit Key Length

In block mappings and single pairs inside flow sequences, `yaml` requires the colon to fall within 1,024 UTF-16 code units of an implicit key’s start. For YAML 1.1 flow mappings, the plugin also checks the length of the printed key, including any anchor, tag, quotes, and escapes. It counts Unicode code points. After an empty value, `yaml` can count the line breaks and indentation before the next key toward the limit.

In a block mapping, the plugin can silently keep a plain string key unquoted if its double-quoted form alone would exceed that limit, before counting any tag or anchor, even when a quoting option matches it. The quotes alone put keys of 1,023 or 1,024 UTF-16 code units over the limit. Escape sequences can push shorter keys over it too. The [rules for a leading `U+FEFF`, document markers in root keys, and YAML 1.1 line breaks](#scalar-styles) take precedence.

If the YAML writer produces an overlong implicit key or drops required quotes around YAML 1.1 flow punctuation to stay within the limit, the plugin discards its edits to the entire stream and passes the input it received after any earlier preprocessing to Prettier. This can happen when quoting a key, converting a flow mapping to block style, or rewriting a braced pair in a flow-style `!!pairs` or `!!omap` sequence. The plugin warns once and includes the file path when available. Each fenced YAML block is a separate stream.

The check covers the YAML the plugin passes to Prettier. Dropping an explicit key’s `?` marker or widening indentation can push a key past the limit and cause a parse error on the next pass. For example, escaping a YAML 1.1 line break can lengthen a key enough for `yaml` to make it explicit. Prettier can then make it implicit again.

Writing CRLF line breaks can also push a key past the limit. Reading the file directly with `yaml` can produce `KEY_OVER_1024_CHARS` even when the next formatting pass succeeds. Prettier normalizes line breaks to LF before parsing.

Prettier can remove blank lines, drop an empty value’s colon, or remove a tag or anchor inside braces. If the keys then fit, the next pass can apply the plugin’s options.

#### Key Collisions

A collision occurs when two distinct keys become the same string, either directly through `yamlQuoteKeys` or `yamlQuoteKeysMatching`, or through an alias to an anchored scalar converted by either key option or `yamlQuoteValuesMatching`. Every alias takes the anchor’s new type, even without a collision.

For **sibling** keys, `!!omap` rejects direct collisions on the first pass. Ordinary mappings and `!!set` can print both keys, then fail duplicate-key validation on the next pass. When either key is an [alias](#collections), conversion to JavaScript keeps only one mapping entry or set member and rejects duplicate `!!omap` keys. `!!pairs` retains both entries throughout in either case.

When the keys meet through a **merge**, formatting stays stable. Consumers that apply merges, including `yaml` in YAML 1.1, prefer an explicit entry in the receiving mapping. Among merge sources, the first source containing the key wins.

### Parser Composition

Prettier must select this plugin’s parser. This plugin [must be last](../README.md#usage) among the plugins that register the selected parser name. A plugin that supplies only `printers.yaml` can appear in either position. Its `insertPragma` hook can affect [preprocessing](#cursor-and-range-formatting) and [error locations](#error-locations) if Prettier selects that printer.

The plugin supports only one registration per formatting call. This limit covers repeated entries for the same object and separately loaded copies of any version. Register each earlier parser only once. All YAML parsers must use Prettier’s `yaml` AST format. Earlier parsers must leave `options.plugins`, `options.parser`, and `options.astFormat` unchanged. They must not copy, inherit from, wrap, re-register, or call this plugin’s parser.

The plugin delegates `preprocess` and `parse` to the nearest earlier parser registered under the selected name. Both hooks share that parser, even when it’s loaded lazily. If it omits `preprocess`, no earlier preprocessor runs. By default, the plugin uses the earlier parser’s location functions during delegation and after a successful parse. An override of `options.locStart` or `options.locEnd` takes precedence and carries over between hooks. The plugin applies YAML options and checks for duplicate keys after prior preprocessing. If the earlier preprocessor changes the text, the plugin [omits `loc` from diagnostics](#error-locations).

Prettier checks pragmas with the built-in YAML predicates. A pragma recognized only by an earlier parser has no effect, so `requirePragma` skips the file and `checkIgnorePragma` permits formatting.

### Scalar Styles

In YAML 1.1, the plugin writes `U+0085`, `U+2028`, and `U+2029` in string keys and values as `\N`, `\L`, and `\P` inside double quotes, even with `yamlBlockStyle` set. YAML 1.1 treats these characters as line breaks. Writing them literally can split a plain scalar or turn part of it into a comment. The plugin also escapes `U+007F` through `U+009F`, which YAML 1.1 forbids in literal form apart from `U+0085`. If a string without a line feed carries a collection tag, as in `!!seq "a\u2028b"`, `yaml` can bypass the string writer and print these characters literally.

In a root block mapping other than a `!!set`, the plugin requests double quotes for single-line keys starting with `---` or `...`. Prettier can drop a key’s `?` and leave the marker at the start of the line.

When the plugin restyles a string as a block scalar, `yaml` can combine several lines of comments into one comment on the block header.

In YAML 1.1, the plugin keeps tabs out of plain scalars and writes flow keys on one line. In plain scalars, YAML 1.1 rules out `:#` anywhere and `-#` or `?#` at the start. The plugin uses literal style for these strings when it can write a multi-line block and no other style takes precedence. Otherwise it keeps them quoted. It quotes simple string keys that contain a comma, bracket, or brace even in block mappings. Block sets keep the explicit key marker, so their keys can contain this punctuation without quotes. A timestamp with a tab keeps its source spelling inside double quotes, with the tab escaped. The plugin adds an explicit timestamp tag when needed to preserve the type.

In both YAML versions, when the selected handle covers the entire timestamp URI, the plugin writes `!<tag:yaml.org,2002:timestamp>` unless the writer drops an unused `%TAG !!` directive. In that case, the plugin writes `!!timestamp`.

Default quote removal requests plain style. `yamlBlockStyle` requests folded or literal style for multi-line string values outside flow collections, subject to value quoting. The plugin checks the style of each enclosing collection after applying [`yamlCollectionStyle`](#collections). In a sequence tagged `!!pairs` or `!!omap`, `yaml` resolves an entry such as `- { a: b }` to a pair, leaving no flow mapping around `b`. String mapping keys follow the key quoting options, which request plain or double-quoted style even for folded or literal keys.

If a string key or value contains `U+FEFF`, `U+FFFE`, or `U+FFFF`, the plugin never changes it to plain or block style. Even with `singleQuote: true`, it requests double quotes for a block scalar in a collection written in flow style and for a plain or single-quoted scalar whose parsed value contains a line break. It also requests double quotes for a plain key that starts with `U+FEFF` in a block mapping other than a `!!set`. Otherwise, it keeps the source style unless a quoting option or one of the rules below for inline ignore markers or leading spaces takes precedence. For example, a plain scalar that spans several lines but folds to one normally stays plain. The final quote style can change when `yaml` or Prettier prints the string.

In scalar content, YAML allows a raw `U+FEFF` only inside quotes. Converting a flow mapping to block style can put that character at the start of the document, where the parser drops it as a byte order mark. `U+FFFE` and `U+FFFF` fall outside YAML’s printable character set. Writing either character unescaped, even inside quotes, is a fault in `yaml`.

For strings that contain none of these three characters, the plugin requests double quotes if a line feed (`\n`) in the parsed value immediately precedes or follows a whitespace character. This rule skips keys and values that retain their block style. Here, whitespace means any character JavaScript’s `trim()` removes except an ASCII space, a tab (`\t`), or another line feed. For multi-line string values outside flow collections, an explicit `yamlBlockStyle` takes precedence over this whitespace rule.

Outside flow collections, the plugin requests double quotes for quoted keys and values that have a trailing comment and start with a blank line. The line can contain spaces or tabs. If the comment moves to the block header, Prettier can add a blank line on every pass. Unless a quoting option already requires double quotes, the plugin keeps a multi-line trailing comment on one line when an anchor or tag on the key could detach it from the value. An explicit `yamlBlockStyle` still takes precedence for values except for the inline ignore marker below.

When a block scalar key has a header comment and its value is a string or a block scalar, the plugin places the comment before the value. Otherwise, Prettier can move the comment to the value’s header. On the next pass, Prettier can add line breaks or the plugin can quote an empty block, including an empty `!!binary` block.

For these values, an inline `# prettier-ignore` on the key stays inline if moving it would activate the directive. The plugin keeps any trailing value comments on the same line as the marker. With other values, the marker can become a leading [ignore directive](#ignore-directives) on the next pass.

Outside flow collections, when a string value starts with a blank line and its trailing comment begins with `# prettier-ignore` on its own or followed by another comment, the plugin requests double quotes even with an explicit `yamlBlockStyle`. Otherwise, Prettier can add a blank line on every pass.

When `yaml` attaches a header comment to an empty block scalar, the plugin requests double quotes. Without quotes, `yaml` can write the comment as content, changing a string or making a `!!binary` scalar unreadable. A bare `#` at the end of the header can disappear because `yaml` doesn’t attach it. For other block scalars outside flow collections, the plugin keeps the source style and honors `yamlBlockStyle` for values unless a quoting option, the inline ignore rule above, or the leading space rule below takes precedence.

Leading spaces can require an explicit block indentation indicator. At the document root, `yaml` can count a leading space as indentation. Prettier can also move an enclosing collection without adjusting the block’s indentation. Outside flow collections, the plugin uses quotes even with an explicit `yamlBlockStyle` when a multi-line string or existing block scalar starts with a space, possibly after initial line feeds, and any of these conditions holds.

- The string is the document root.
- The string is inside two or more collections and `tabWidth` differs from `2`.
- The YAML is embedded outside Markdown.

In these cases, the plugin requests double quotes for multi-line strings and strings containing `U+FEFF`, `U+FFFE`, or `U+FFFF`. For other blocks that parse as a single line, the leading space still requires quotes, but the writer can choose the same style as on the next pass.

Outside flow collections in the output, the plugin requests double quotes for quoted multi-line string keys with trailing blank lines, spaces, or tabs. Prettier can add blank lines or trim whitespace when it prints these keys as block scalars. With `proseWrap: 'preserve'`, the whitespace safeguards join the key’s comment lines to keep the [colon out of the comment](#collections). If a quoting option already requires double quotes for the key, the plugin skips these safeguards and leaves the comment lines separate.

The same quoting rule applies to a quoted multi-line string value at the end of an embedded YAML stream unless an explicit `yamlBlockStyle` takes precedence. This keeps Prettier from trimming trailing whitespace on the next pass through front matter. The YAML parser can’t distinguish front matter from fenced code, so the rule applies to both.

A trailing comment or document end marker (`...`) doesn’t affect which value counts as last.

When `yamlQuoteKeysMatching` or `yamlQuoteValuesMatching` matches a string, the plugin requests double quotes on one line. This can change the quote style and escapes even when the string already requires quotes.

When `yaml` would otherwise choose single quotes under `singleQuote: true`, Prettier keeps the matched form double-quoted if it contains an escape other than `\"`. A tab can become `\t` or a physical line break can become `\n` without changing the string.

An explicitly tagged scalar follows string rules whenever `yaml` resolves it to a JavaScript string. The plugin quotes empty tagged strings, including omitted values that resolve to strings, unless it keeps a block scalar’s style. This protects empty keys even when a collection tag such as `!!seq` bypasses the string writer. The plugin uses the string writer for custom-tagged strings, unresolved `!!int` and `!!float` strings, and unresolved `!!timestamp` strings in YAML 1.1. Quoting options skip explicitly tagged non-strings. Their tag writers determine the spelling.

Prettier can treat a document as empty when its only value is a plain scalar made up of whitespace that JavaScript trims. For example, removing the quotes around a lone `U+2028` can leave a blank document on the next pass.

When a new style assigned to a string node fails to parse as the same string in context, the plugin restores the source style. This can preserve significant whitespace or keep a colon from becoming mapping syntax.

When `yaml` can’t honor a request for plain style, it chooses quotes or a block. If the writer falls back to a block for a multi-line value or explicit key, it uses `yamlBlockStyle`, or literal by default. For unresolved numeric and timestamp strings, the plugin checks that even a retained block preserves the value. The same check applies when a string contains a line feed and its tag names a collection in the document’s schema. For example, in YAML 1.2 a real `!!omap` collection can register that tag anywhere in the document. If folding changes it and the user hasn’t requested folding, the plugin tries a literal block. If the block still changes the value or the requested style would change it, the plugin lets the writer choose quotes for single-line strings. It requests double quotes for multi-line strings and for strings with tabs in YAML 1.1. For other strings, when the node retains its source block style, the plugin passes any `yamlBlockStyle` setting to `yaml` as `blockQuote` without a read-back check. With or without that setting, `yaml` decides whether to write a block and quotes strings that end in a line break followed by spaces or tabs.

## Scalar Spelling

When a block mapping is the value of a mapping entry, an anchor or tag on its first key can attach to the entire mapping if `yaml` drops the key’s content. If that first key is a written scalar with empty content that resolves to null, the plugin spells out `null`. For example, `!!null ""` becomes `!!null null`. The plugin quotes empty binary keys in that position. In a `!!set`, the `?` marker already keeps the anchor or tag on the key.

The plugin writes numbers from their source text. Writing the parsed JavaScript number can round a large integer or lose precision in a decimal.

Key quoting options never add quotes to an untagged `<<` key. In plain style, this key resolves to the merge symbol in YAML 1.1 and to a string in the default YAML 1.2 schema. Quoting it would disable the merge for consumers that honor it, even in YAML 1.2.

In YAML 1.1, `yaml` can read a bare `<<` in `!!omap [ << ]` or `!!pairs [ << ]` as a string. Converting to block style or supplying the omitted value can turn that same plain key into a merge symbol. The plugin keeps the plain spelling. Quote the key in the input to keep a string.

For every string key spelled `<<`, the plugin requests plain style if the key was plain and quotes otherwise, regardless of tag or key quoting options. Untagged keys and keys with tags outside the `tag:yaml.org,2002:` namespace keep that distinction. In YAML 1.1, `yaml` applies a merge when a plain `<<` key resolves to the string `<<` or the merge symbol. An explicit `!!merge` keeps its merge interpretation in either schema and can print as plain `<<` even when quoted in the source.

For `<<` keys with any other `tag:yaml.org,2002:` tag, the output is unspecified. The tag’s writer decides the spelling. The plugin substitutes the string writer for unresolved numeric and timestamp strings. In YAML 1.1, the stock `!!str` writer quotes a plain `!!str <<` key.

The YAML 1.1 merge writer emits plain `<<` even for strings, so the plugin uses the string writer when it selects a non-plain style for them. An untagged `<<` string value follows the usual style rules. Unnecessary quotes come off by default, value quoting options can request them, and a folded or literal block can keep its style.

When a comment separates two documents, Prettier can trim trailing whitespace from the preceding block scalar or include the comment in its value. The plugin adds `...` before the comment if the root scalar uses block style, is a string with a line break, or is a string starting with `---` or `...`. It also adds `...` when `%`, `---`, or `...` immediately follows `U+2028` or `U+2029` in a root string. The writer treats these characters as line breaks when checking for document markers. If a collection ends in a block string or a string with a line break, the plugin checks the string’s last content line. It adds `...` if that line is blank or ends in a space or tab. If the next document has a comment above, beside, or below an empty root, the plugin adds `...` after a final block or multi-line string regardless of its last line. This includes a document containing only `# Comment` after `---`.

If any enclosing collection uses flow style, its closing bracket or brace already separates the last value from trailing collection comments. When the value needs protection and all enclosing collections use block style, the plugin moves those comments after `...`. It can then apply a request for flow style. If the last comment would put `# prettier-ignore` on its own line, the plugin keeps the comments together after `...` so the marker won’t affect the next document.

In the YAML 1.1 schema, the plugin writes both implicit and explicitly tagged timestamps from their source text. When the schema carries forward in a stream, `yaml` repeats the `%YAML 1.1` directive on later documents. The plugin writes `%YAML 1.2` when the next document switches back to the default schema, even if `yaml` omits the directive that caused the switch. It ends the preceding document with `...` before later directives. In the default YAML 1.2 schema, untagged date-like text stays a string, and `yaml` can rewrite an explicit `!!timestamp` in UTC and discard fractional digits beyond milliseconds.

### String Representation

For all four quoting options, a scalar is in key position only when it is itself the key of a parsed pair. Every other scalar is in value position, including mapping values, ordinary sequence items, and a scalar at the document root.

In a sequence explicitly tagged `!!pairs` or `!!omap`, `yaml` resolves a bare entry such as `- foo` to a pair with `foo` as its key.

The key and value patterns test scalar nodes in their respective positions, and an omitted mapping value can match as `null`. Neither pattern tests a collection or an [alias](#key-quoting) node.

For `yamlQuoteKeysMatching` and `yamlQuoteValuesMatching`, the string representation of a number or timestamp is its source text. When a quoting option converts one to a string, it writes that same text. Converting a parsed timestamp to a JavaScript date string would make the result depend on the local time zone.

Booleans and null use `true`, `false`, and `null` for both matching and quoting. This lets the [README’s boolean and null example](../README.md#how-do-i-automatically-quote-integer-values) match spellings such as `True` and `~`.
