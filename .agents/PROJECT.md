# Project Documentation

See [`AGENTS.md`](../AGENTS.md) for project instructions.

The plugin applies its options when Prettier uses the YAML parser for front matter and fenced `yaml` code blocks in Markdown or for configuration files.

With `embeddedLanguageFormatting: 'auto'`, Prettier’s YAML printer tries to format `.lintstagedrc`, `.prettierrc`, and `.stylelintrc` as JSON. This can turn the plain string `0X1F` into a number or rewrite `1e0` as `1`. When the plugin applies its YAML options, it keeps the file in YAML if the output meets any of these conditions.

- A scalar contains a backslash outside double quotes. The JSON printer can introduce double quotes that turn a literal backslash into an escape.
- A scalar in plain style contains `/*`, `//`, or `<!--`. The JSON printer can treat part of the string as a comment and reformat the rest.
- A scalar starts with a sign, a digit, or a period followed by a digit, but doesn’t match [`STABLE_JSON_DECIMAL`](../src/preprocess-yaml/index.ts). For example, `0.5` matches, but `1.0` and `00` don’t.
- An implicit mapping key is a non-string scalar, such as `true` in `{true: foo}`.
- The file starts with a dash followed by a space. The JSON parser can read the sequence `- 1` as the number `-1`.

In these cases, the plugin substitutes the YAML printer’s output only when the root `embed` hook successfully formats the entire file as JSON. It ignores surrounding whitespace when comparing the text. Custom printers can still embed fragments and handle failed requests as usual.

## Accepted Limitations

The plugin sets `lineWidth: 0` to keep `yaml` from wrapping strings. Examples of [faults attributable to the libraries](../AGENTS.md#review-formatting-behavior) include `yaml` rewriting unresolved `!!bool` or `!!null` strings or moving a comment on a later pass, and plain Prettier adding line breaks to a block scalar in valid, data-preserving plugin output. For `? { a: "foo\nbar" }` followed by `: val`, another Prettier fault occurs when the multi-line string is in plain style and the flow mapping remains an explicit key in a block mapping. The plugin’s default quote removal can produce this valid, data-preserving intermediate YAML, for example with no YAML options or with `yamlBlockStyle` set. Plain Prettier then prints the flow mapping as an invalid multi-line implicit key that fails to parse on the next pass.

If a pass produces output that parses to different data and `yaml` alone reproduces that change, the next pass applies the enabled options to the new data. For example, `yaml` writes `!!str {}` as the string `undefined`, which `yamlQuoteValues` quotes on the next pass.

### Collections

In a `!!set`, `yamlQuoteValuesMatching` skips the required null value of each member, whether written or omitted. With `yamlCollectionStyle: 'block'`, empty mappings and sequences keep their `{}` and `[]` delimiters.

Prettier can drop the colon from a flow mapping entry with no written value, leaving the key alone. If every entry then omits its value, `yaml` no longer treats the keys as implicit on the next pass. It can write a previously quoted multi-line string key in plain style without changing the data. The third pass is stable.

### Cursor and Range Formatting

All conditions below use the text and offsets Prettier supplies after removing any leading byte order mark and converting line endings to LF. A cursor before the mark reaches the plugin as inactive (`cursorOffset: -1`).

An active cursor offset or a detected partial range leaves the input to Prettier. The plugin skips its YAML options and input duplicate-key checks.

The plugin compares `rangeEnd` with the input length on each pass. If a partial range starts at zero and the formatted text is no longer than `rangeEnd`, the same range covers the whole result and the next pass can apply YAML options. Converting CRLF to LF can cause this change.

With `insertPragma` enabled, `requirePragma` disabled, and no active cursor, the plugin uses the built-in YAML printer’s prefix and the range end to recognize an insertion.

- If the input already starts with `# @format\n\n` and the range runs from zero to `input.length - 11`, the plugin mistakes the 11-character prefix for a fresh insertion. It applies YAML options and checks duplicate keys even outside the range.
- If a custom inserter lengthens the input during whole-file formatting and the result misses that prefix or range, the original range end looks partial. The plugin skips even default quote removal and input duplicate-key checks. If the inserted text contains a recognized pragma, the next pass skips insertion and applies those options and checks.

### Error Locations

When the plugin calls an earlier `preprocess` hook and that hook changes the input, the plugin keeps `yaml`’s diagnostic for the edited text and omits `loc`, which Prettier uses to highlight the source.

With `insertPragma` enabled and `requirePragma` disabled, the plugin also checks whether pragma insertion could have shifted the error location.

- If the selected printer has no `insertPragma` hook, pragma detection leaves `loc` unchanged even when the text and range match built-in insertion.
- If the hook is the exact `printers.yaml.insertPragma` function the plugin imports from the ES module build of `prettier/plugins/yaml`, the plugin omits `loc` when the text and range match built-in insertion.
- Any other function, including the separate copy in Prettier’s CommonJS build, counts as an unknown inserter. The inserter is also unknown if no printer is available. In either case, the plugin omits `loc` even when the file already has a pragma.

When a custom insertion [bypasses preprocessing](#cursor-and-range-formatting), Prettier reports its own diagnostics against the text after insertion.

### Ignore Directives

The plugin skips its YAML options and input duplicate-key checks for an ignore directive only when `yaml` attaches `# prettier-ignore` as the last line of a leading comment on a document or node. It skips the whole file to avoid rewriting ignored text before Prettier can honor the directive. Blank lines may follow it. Other placements alone leave preprocessing active, including text inside a scalar, inline comments after values, or a leading directive followed by another comment line, even a bare `#`.

For example, `yaml` treats a directive after `key:` as leading when a scalar, collection, or alias starts on a later line. Written `""` and `null` qualify. A tag alone or an absent value does not. A standalone directive before `%YAML` or `%TAG` and an inline directive after `---` in a document with content also count as leading comments. Prettier can still reformat a following collection.

Before an empty key (`: value`) following another block or flow mapping entry, `yaml` attaches the directive as an ordinary comment on that key. Between two explicit keys, a directive can attach to the preceding valueless key instead, including in a `!!set`. With a value between that key and the directive, the directive can lead the next key.

Prettier can move a block scalar value’s leading `# prettier-ignore` onto its header without changing the parsed data, so `yaml` no longer treats it as leading and the next pass applies the file’s YAML options if no other directive qualifies.

### Key Quoting

The input duplicate-key check matches a node to itself. Otherwise it compares only scalars, using strict equality of resolved values except for two non-`NaN` numbers with source text for both, which it compares by exact numeric value. Distinct `NaN` nodes, separately resolved objects such as timestamps, and structurally equal but distinct collections do not match. Tag resolution can also enforce its own duplicate-key rules. For example, `!!omap` rejects two `NaN` keys.

Quoting options leave alias nodes intact. Even with `yamlQuoteKeys` enabled, an alias key stays an alias.

In flow-style `!!pairs` and `!!omap` sequences, the colon after an implicit key must be within 1,024 characters of the key’s start. The plugin can push the colon past that limit by quoting a key or adding a missing value. The YAML writer can also turn an explicit or braced entry into an overlong implicit pair. If the serialized YAML exceeds the limit, the plugin passes the entire original input to Prettier. Prettier can then drop an empty value’s colon or a tag or anchor inside braces. The next pass can apply the plugin’s options if the edited keys now fit.

The plugin warns once per affected YAML stream and includes the file path when available. Prettier processes each fenced YAML block as a separate stream.

A collision occurs when two distinct keys become the same string, either directly through `yamlQuoteKeys` or `yamlQuoteKeysMatching`, or through an alias to an anchored scalar converted by either key option or `yamlQuoteValuesMatching`. Every alias takes the anchor’s new type, even without a collision.

For colliding siblings written directly, an ordinary mapping or `!!set` prints both keys on the first pass and fails duplicate-key validation on the second. In `!!omap`, Prettier rejects them on the first pass. If either sibling is an alias, formatting stays stable, but `yaml` keeps only one mapping entry or `!!set` member and rejects duplicate `!!omap` keys on conversion to JavaScript. `!!pairs` retains both entries across formatting passes and conversion in either case.

When the keys meet through a merge, consumers that apply it, including `yaml` in YAML 1.1, keep an explicit entry in the receiving mapping over a merged one. Among merge sources, the first listed source containing the key wins. Formatting stays stable in both cases.

### Parser Composition

The [README’s advice to list this plugin last](../README.md#usage) and the conditions in this section apply only to plugins that register a parser under the selected name. A plugin that supplies only `printers.yaml` can appear before or after this plugin. The selected printer’s `insertPragma` hook can still affect [preprocessing](#cursor-and-range-formatting) and [error locations](#error-locations).

The plugin supports two parser arrangements.

- Prettier selects this plugin’s parser when this plugin is listed last among those that register the selected name. A wrapper built on that parser and listed before this plugin counts as an earlier parser.
- Prettier selects a wrapper built on this parser. The wrapper spreads the parser or inherits from it by prototype and reuses or delegates to its hooks. Listing the selected wrapper after this plugin is the exception to the README’s ordering advice. The wrapper can also supply the parser without this plugin in the list. List all earlier YAML parsers before the wrapper.

An earlier YAML parser can participate in either arrangement only if it’s registered under the selected parser’s name. The plugin looks up `parse` and `preprocess` separately. For each hook, it works backward through earlier entries in `plugins`, skipping parsers without that registration and those that reuse this plugin’s implementation of the hook. It stops at the nearest remaining parser and calls only that parser’s hook, if present. If that parser has no `preprocess` hook, no earlier preprocessor runs.

All YAML parsers must use Prettier’s `yaml` AST format. The plugin list must not repeat a parser or include more than one wrapper built on this plugin’s parser. Hooks that change `options.plugins` must assign a replacement array.

The plugin supports only one registration per formatting call. This limit covers repeated entries for the same object and separately loaded copies of any version.

For each options object, the plugin initializes a lazy parser at most once per `plugins` entry and shares the result across both hooks. Prettier doesn’t tell the plugin which entry it selected, so the plugin may initialize a lazy wrapper that Prettier already initialized. Skipping the last matching entry would lose an earlier parser’s edits when the wrapper removes itself before delegating.

Parsers that call this plugin’s hooks must reach earlier parsers through the corresponding hook. An earlier parser that isn’t built on this parser may call other such parsers directly. These calls must stay outside this plugin’s hooks and must not reach a wrapper built on this parser. A wrapper reached this way can re-enter the plugin’s hook and run twice.

An arrangement is unsupported if it isn’t one of the two listed above or if it violates any condition in this section. Hooks may repeat, in-place list changes may be lost, and formatting may fail.

The plugin’s `preprocess` calls the prior preprocessor, if present, then applies YAML options and checks the input for duplicate keys. Its `parse` delegates to the prior parser or uses Prettier’s YAML parser. A selected wrapper that replaces either hook without calling it bypasses that hook’s behavior. The plugin inherits `locStart` and `locEnd` from Prettier. Delegated hooks use the prior parser’s location functions by default. A selected wrapper’s overrides can apply from the first call, and replacements assigned by hooks carry forward.

With this plugin’s inherited `hasPragma` or `hasIgnorePragma`, Prettier passes only text to the built-in YAML predicate. For pragmas recognized only by a prior parser, `requirePragma` skips the file and `checkIgnorePragma` permits formatting. A selected wrapper can override either predicate to recognize its own pragma.

A wrapper that edits text before calling this plugin’s `preprocess` directly gives it only the edited text, so ordinary parse errors carry `loc` in that text. If the new length makes the original range end look partial, the plugin skips its options and input duplicate-key checks. When an earlier hook called by the plugin edits the input, the plugin [omits `loc`](#error-locations).

### Scalar Styles

When the plugin restyles a string as a block scalar, `yaml` can combine several lines of comments into one comment on the block header.

Default quote removal requests plain style. `yamlBlockStyle` requests folded or literal style for multi-line string values outside flow collections, subject to value quoting. A value is outside flow collections if no enclosing collection uses flow style in the output. The plugin uses `yamlCollectionStyle` when set and otherwise checks the style of each enclosing collection in the parsed document. In a sequence tagged `!!pairs` or `!!omap`, `yaml` resolves an entry such as `- { a: b }` to a pair, leaving no flow mapping around `b`. String mapping keys follow the key quoting options, which request plain or double-quoted style even for folded or literal keys.

If a string key or value contains `U+FEFF`, `U+FFFE`, or `U+FFFF`, the plugin never changes it to plain or block style. Even with `singleQuote: true`, it requests double quotes for a block scalar in a collection written in flow style and for a plain or single-quoted scalar whose parsed value contains a line break. Otherwise, it keeps the source style, so a plain scalar that spans several lines but folds to one stays plain. Options that request double quotes still apply. The final quote style can change when `yaml` or Prettier prints the string.

In scalar content, YAML allows a raw `U+FEFF` only inside quotes. `U+FFFE` and `U+FFFF` fall outside YAML’s printable character set. Writing either character unescaped, even inside quotes, is a fault in `yaml`.

For string keys and values that contain none of these three characters, the plugin requests double quotes if a line feed (`\n`) in the parsed value immediately precedes or follows a whitespace character. Here, whitespace means any character JavaScript’s `trim()` removes except an ASCII space, a tab (`\t`), or another line feed. Outside flow collections, the plugin keeps the source style of block scalars and honors `yamlBlockStyle` for values. Options that request double quotes take precedence.

A match by `yamlQuoteKeysMatching` or `yamlQuoteValuesMatching` requests double quotes on one line. A matched string that must be quoted anyway stays quoted and keeps its value. Its quote style and escapes can change. The `PluginOptions` JSDoc and README intentionally omit a separate note about required quotes because both options already promise to quote matching strings.

When `yaml` would otherwise choose single quotes under `singleQuote: true`, Prettier keeps the matched form double-quoted if it contains an escape other than `\"`. A tab can become `\t` or a physical line break can become `\n` without changing the string.

An explicitly tagged scalar follows string rules whenever `yaml` resolves it to a JavaScript string, including custom tags and unresolved built-in tags. Quoting options leave explicitly tagged non-strings in their resolved type. The plugin uses the string writer for custom-tagged strings and unresolved `!!int` and `!!float` strings.

When a new style assigned to a string node fails to parse as the same string in context, the plugin restores the source style. This can preserve significant whitespace or keep a colon from becoming mapping syntax.

When `yaml` can’t honor a request for plain style, it chooses quotes or a block. If the writer falls back to a block for a multi-line value or explicit key, it uses `yamlBlockStyle`, or literal by default. When the node retains its source block style, the plugin passes any `yamlBlockStyle` setting to `yaml` as `blockQuote` without a read-back check. With or without that setting, `yaml` decides whether to write a block and quotes strings that end in a line break followed by spaces or tabs.

## Scalar Spelling

The plugin writes numbers from their source text. Writing the parsed JavaScript number can round a large integer or lose precision in a decimal.

For every string key spelled `<<`, the plugin requests plain style if the key was plain and quotes otherwise, regardless of tag or key quoting options. Untagged keys and keys with tags outside the `tag:yaml.org,2002:` namespace keep that distinction. Quoting a plain key in either case disables the merge for consumers that honor it, even in YAML 1.2. In YAML 1.1, `yaml` applies a merge when a plain `<<` key resolves to the string `<<` or the merge symbol. An untagged plain `<<` resolves to the merge symbol in YAML 1.1 and to a string in the default YAML 1.2 schema. An explicit `!!merge` keeps its merge interpretation in either schema and can print as plain `<<` even when quoted in the source.

For `<<` keys with any other `tag:yaml.org,2002:` tag, the output is unspecified. The tag’s writer decides the spelling. The plugin substitutes the string writer for unresolved numeric and timestamp strings. In YAML 1.1, the stock `!!str` writer quotes a plain `!!str <<` key.

The YAML 1.1 merge writer emits plain `<<` even for strings, so the plugin uses the string writer when it selects a non-plain style for them. An untagged `<<` string value follows the usual style rules. Unnecessary quotes come off by default, value quoting options can request them, and a folded or literal block can keep its style.

In the YAML 1.1 schema, the plugin writes both implicit and explicitly tagged timestamps from their source text. When the schema carries forward in a stream, `yaml` repeats the `%YAML 1.1` directive on later documents. The plugin ends the preceding document with the required `...` marker before any later directives. In the default YAML 1.2 schema, untagged date-like text stays a string, and `yaml` can rewrite an explicit `!!timestamp` in UTC and discard fractional digits beyond milliseconds.

### String Representation

For all four quoting options, a scalar is in key position only when it is itself the key of a parsed pair. Every other scalar is in value position, including mapping values, ordinary sequence items, and a scalar at the document root.

The same rule applies inside a collection used as a key. In `[1, 2]: 3`, all three numbers are in value position. In `{ a: b }: c`, only `a` is in key position.

In a sequence explicitly tagged `!!pairs` or `!!omap`, `yaml` resolves a bare entry such as `- foo` to a pair with `foo` as its key.

The key and value patterns test scalar nodes in their respective positions, and an omitted mapping value can match as `null`. Neither pattern tests a collection or an [alias](#key-quoting) node.

For `yamlQuoteKeysMatching` and `yamlQuoteValuesMatching`, the string representation of a number or timestamp is its source text. When a quoting option converts one to a string, it writes that same text. Converting a parsed timestamp to a JavaScript date string would make the result depend on the local time zone.

Booleans and null use `true`, `false`, and `null` for both matching and quoting. This lets the [README’s boolean and null example](../README.md#how-do-i-automatically-quote-integer-values) match spellings such as `True` and `~`.
