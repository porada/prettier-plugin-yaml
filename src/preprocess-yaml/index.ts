import type { ParserOptions, Printer } from 'prettier';
import type {
	Node,
	ParseOptions,
	ScalarTag,
	SchemaOptions,
	YAMLError,
} from 'yaml';
import type { StringifyContext } from 'yaml/util';
import type { PluginOptions, PreprocessState } from '../types/index.d.ts';
import { utils } from 'prettier/doc';
import { printers as prettierPrinters } from 'prettier/plugins/yaml';
import {
	isAlias,
	isCollection,
	isMap,
	isPair,
	isScalar,
	isSeq,
	parseAllDocuments,
	parseDocument,
	Scalar,
	visit,
} from 'yaml';
import { stringTag } from 'yaml/util';
import createYAMLKeyComparator from '../compare-yaml-keys/index.ts';

// Prettier’s YAML printer tries to format these files as JSON.
const JSON_CONFIG_PATH = /(?:[/\\]|^)\.(?:lintstaged|prettier|stylelint)rc$/;

// Prettier can trim whitespace beside a line feed in plain and single-quoted
// scalars. The `yaml` writer already protects spaces and tabs with double
// quotes or block style. Exclude line feeds themselves so blank lines alone
// don’t force double quotes.
const LINE_EDGE_WHITESPACE = /[^\S\t\n ]\n|\n[^\S\t\n ]/;

// In block mappings and flow sequences, count from the start of the implicit
// key to its colon.
const MAX_IMPLICIT_KEY_LENGTH = 1024;

// Prettier’s JSON parser accepts comments between a sign and the digits.
const NUMBER_PREFIX = /^(?:[+-]|\.?\d)/;

// The `yaml` writer can leave these characters unquoted even though YAML
// forbids them in plain and block scalars.
const QUOTED_ONLY_CHARACTERS = /[\uFEFF\uFFFE\uFFFF]/;

// Read scalars as strings. The `yaml` writer quotes strings that would change
// type, except for `<<` keys that YAML 1.1 can treat as merges.
const READ_BACK_OPTIONS = { schema: 'failsafe' } as const;

const STABLE_JSON_DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;

const YAML_PRAGMA_PREFIX = prettierPrinters.yaml.insertPragma!('');

type TagStringifier = NonNullable<ScalarTag['stringify']>;

/**
 * Captures the input for cursor offsets, formatting ranges, and diagnostics.
 */
export function createPreprocessState(
	text: string,
	{
		cursorOffset,
		insertPragma,
		originalText,
		printer,
		rangeEnd,
		rangeStart,
		requirePragma,
	}: ParserOptions & { printer?: Pick<Printer, 'insertPragma'> }
): PreprocessState {
	const skipPragma = !insertPragma || requirePragma;
	const inserted =
		!skipPragma &&
		typeof originalText !== 'string' &&
		rangeStart === 0 &&
		rangeEnd === text.length - YAML_PRAGMA_PREFIX.length &&
		prettierPrinters.yaml.insertPragma!(
			text.slice(YAML_PRAGMA_PREFIX.length)
		) === text;

	// Prettier tracks offsets in the original text, before pragma insertion.
	const sourceLength =
		typeof originalText === 'string' ? originalText.length : text.length;

	// An unknown inserter can shift error locations even when the text lacks
	// Prettier’s usual pragma prefix.
	const canInsert =
		!skipPragma && (!printer || Boolean(printer.insertPragma));

	return {
		mayHaveInsertedPragma:
			canInsert &&
			(inserted ||
				printer?.insertPragma !== prettierPrinters.yaml.insertPragma),
		preserveSourcePositions:
			(typeof cursorOffset === 'number' && cursorOffset >= 0) ||
			(typeof rangeStart === 'number' && rangeStart > 0) ||
			(!inserted &&
				typeof rangeEnd === 'number' &&
				rangeEnd < sourceLength),
		sourceText: text,
	};
}

/**
 * Applies YAML formatting options to the document stream. Preserves the input
 * for cursor or partial-range formatting and `prettier-ignore` directives.
 */
export default function preprocessYAML(
	text: string,
	options: ParserOptions & PluginOptions,
	state: PreprocessState = createPreprocessState(text, options)
): string {
	if (state.preserveSourcePositions) {
		return text;
	}

	// Keep each string’s source style in case the new style changes its value.
	const sourceTypes = new Map<Scalar, Scalar.Type | undefined>();
	const canEmbedJSON =
		options.embeddedLanguageFormatting === 'auto' &&
		JSON_CONFIG_PATH.test(options.filepath);
	let requiresYAML = false;

	// Check the scalar as `yaml` writes it. If the writer drops the quotes
	// around `"0X1F"`, Prettier’s JSON parser reads the string as a number.
	function checkJSONScalar(stringify: TagStringifier): TagStringifier {
		return (item, ctx, ...callbacks) => {
			const scalar = stringify(item, ctx, ...callbacks);

			if (
				(ctx.implicitKey === true && typeof item.value !== 'string') ||
				(!/^["'>|]/.test(scalar) &&
					(scalar.trim() !== scalar ||
						/-->|\/[*/]|<!--/.test(scalar))) ||
				(!scalar.startsWith('"') && scalar.includes('\\')) ||
				(NUMBER_PREFIX.test(scalar) &&
					!STABLE_JSON_DECIMAL.test(scalar))
			) {
				requiresYAML = true;
			}

			return scalar;
		};
	}

	const parseOptions: ParseOptions & SchemaOptions = {
		customTags: (tags) =>
			tags.map((tag) => {
				if (typeof tag === 'string' || !tag.stringify) {
					return tag;
				}

				const stringify = keepReadableStyle(
					getStringifier(tag, tag.stringify),
					sourceTypes
				);

				return {
					...tag,
					stringify: canEmbedJSON
						? checkJSONScalar(stringify)
						: stringify,
				};
			}),
		// Compare numeric keys by source text to avoid rounding errors.
		uniqueKeys: createYAMLKeyComparator(),
	};

	// Markdown omits the line break before a closing fence. HTML and Vue pass
	// the full script contents, even when they end in a line break.
	const { parentParser } = options;
	const embedded = typeof parentParser === 'string';
	const inMarkdown =
		embedded && ['markdown', 'mdx', 'remark'].includes(parentParser);
	const documents = parseAllDocuments(
		inMarkdown ? `${text}\n` : text,
		parseOptions
	);

	if (documents.some(hasPrettierIgnore)) {
		return text;
	}

	const {
		singleQuote,
		yamlBlockStyle,
		yamlCollectionStyle,
		yamlQuoteKeys = false,
		yamlQuoteValues = false,
	} = options;

	const { BLOCK_FOLDED, BLOCK_LITERAL, PLAIN, QUOTE_DOUBLE, QUOTE_SINGLE } =
		Scalar;

	const keyPattern = compilePatternOption(options, 'yamlQuoteKeysMatching');
	const valuePattern = compilePatternOption(
		options,
		'yamlQuoteValuesMatching'
	);

	if (documents.length === 0) {
		return text;
	}

	for (const [index, document] of documents.entries()) {
		const [error] = document.errors;

		if (error) {
			// Prefer the original error. Restoring the line break can shift
			// end-of-input positions or reveal a duplicate key.
			const originalError = inMarkdown
				? parseAllDocuments(text, parseOptions)[index]?.errors[0]
				: undefined;

			throw createSyntaxError(originalError ?? error, text, state);
		}
	}

	const quoteNull = valuePattern?.test('null') ?? false;
	let needsBoundary = false;

	// Prettier trims front matter. Switching to block style can remove the
	// closing delimiter that protects the last value’s trailing whitespace.
	let lastValue: unknown = embedded ? documents.at(-1)?.contents : undefined;

	while (isCollection(lastValue)) {
		const item = lastValue.items.at(-1);

		lastValue = isPair(item) ? item.value : item;
	}

	const scalarVisitor: Parameters<typeof visit>[1] = {
		Map(key, node) {
			const firstKey = node.items[0]?.key;

			// When a block mapping is a value, an empty first key’s anchor or
			// tag can attach to the entire mapping. In a `!!set`, the `?`
			// marker makes the key explicit.
			if (
				key !== 'value' ||
				node.flow === true ||
				!isEmptyScalar(firstKey) ||
				(firstKey.anchor === undefined && firstKey.tag === undefined) ||
				isYAMLSet(node)
			) {
				return;
			}

			if (firstKey.value === null) {
				firstKey.source = 'null';
			} else {
				firstKey.type = QUOTE_DOUBLE;
			}
		},
		Pair(index, pair, path) {
			const collection = path.at(-1);
			const key = pair.key as Node;
			const aliasKey = isAlias(key);
			const emptyAliasValue = aliasKey && isEmptyScalar(pair.value);
			const omitted = pair.value === null;

			if ((!omitted && !emptyAliasValue) || isYAMLSet(collection)) {
				return;
			}

			// An omitted value needs a node for quoting. When the key’s comment
			// forces block style, writing the value also keeps Prettier from
			// putting the colon inside a multi-line comment.
			const needsValue =
				yamlCollectionStyle === 'flow' && key.comment?.includes('\n');

			if (omitted && (quoteNull || needsValue)) {
				const value = new Scalar(null);

				// Keep a comment after the key on the value’s line, where
				// `yaml` places it for a written empty value. Otherwise, the
				// comment can move before the value on the next pass.
				value.comment = key.comment;
				key.comment = undefined;
				pair.value = value;
				return;
			}

			// JSON can read a colon in a bare key as a value separator.
			requiresYAML ||= omitted;

			// In block mappings, `yaml` uses `?` for alias keys and bare keys
			// with trailing comments. If the value has no text, the next empty
			// key’s colon can merge the two entries.
			if (
				(aliasKey || key.comment) &&
				isMap(collection) &&
				!collection.flow &&
				typeof index === 'number'
			) {
				const nextKey = collection.items[index + 1]?.key;

				if (
					isEmptyScalar(nextKey) &&
					nextKey.anchor === undefined &&
					nextKey.tag === undefined
				) {
					nextKey.source = 'null';
				}
			}
		},
		Scalar(key, node, path) {
			const { type, value } = node;
			const isBlock = type === BLOCK_FOLDED || type === BLOCK_LITERAL;
			const isString = typeof value === 'string';
			const multiline = isString && value.includes('\n');
			const hasTrailingWhitespace =
				(isBlock || multiline) &&
				isString &&
				/(?:^|\n)\n$|[\t ]\n?$/u.test(value);

			// Root blocks can contain tagged data such as `!!binary`. Inside
			// collections, Prettier can trim trailing whitespace or treat the
			// document comment as part of the block’s last blank line.
			needsBoundary =
				key === null
					? isBlock ||
						multiline ||
						(isString && /^(?:---|\.\.\.)/u.test(value))
					: hasTrailingWhitespace;

			const isKey = key === 'key';
			const pattern = isKey ? keyPattern : valuePattern;

			// The writer can move an empty block’s header comment onto the next
			// line, where it becomes part of the value.
			if (
				isBlock &&
				node.comment &&
				(value === '' || isEmptyScalar(node))
			) {
				node.type = QUOTE_DOUBLE;
				return;
			}

			if (!isString) {
				// Quoting an untagged YAML 1.1 merge key would turn the merge
				// symbol into a string. A `!!set` requires null values even
				// when the pattern matches `null`.
				if (
					node.tag !== undefined ||
					typeof value === 'symbol' ||
					(!isKey && isYAMLSet(path.at(-2)))
				) {
					return;
				}

				const parent = path.at(-1);

				// In flow style, empty items can vanish or leave stray commas.
				if (
					yamlCollectionStyle === 'flow' &&
					value === null &&
					node.source === '' &&
					isSeq(parent) &&
					parent.flow
				) {
					node.source = 'null';
				}

				// Use the source spelling to preserve numeric precision and
				// avoid local time zone conversions for timestamps.
				const stringValue =
					(typeof value === 'number' || value instanceof Date) &&
					node.source !== undefined
						? node.source
						: String(value);

				if ((isKey && yamlQuoteKeys) || pattern?.test(stringValue)) {
					node.value = stringValue;
					node.type = QUOTE_DOUBLE;
				}

				return;
			}

			const isInFlowCollection = path.some(
				(ancestor) => isCollection(ancestor) && ancestor.flow
			);

			// Block style can move `U+FEFF` to the start of the document, where
			// the parser drops it as a byte order mark.
			if (
				isKey &&
				type === PLAIN &&
				value.startsWith('\uFEFF') &&
				!isInFlowCollection &&
				!isYAMLSet(path.at(-2))
			) {
				node.type = QUOTE_DOUBLE;
				return;
			}

			sourceTypes.set(node, type);

			// In YAML 1.1, a plain `<<` key can merge mappings even if tagged.
			if (isKey && value === '<<') {
				node.type = type === PLAIN ? PLAIN : QUOTE_DOUBLE;
				return;
			}

			if (
				(isKey ? yamlQuoteKeys : yamlQuoteValues) ||
				pattern?.test(value)
			) {
				node.type = QUOTE_DOUBLE;
				return;
			}

			const requiresQuotes = QUOTED_ONLY_CHARACTERS.test(value);

			// Leading spaces require an explicit block indentation indicator.
			// At the root, `yaml` can count a content space as indentation.
			// Prettier can move the parent without reindenting the block.
			const protectLeadingSpaces =
				(isBlock || multiline) &&
				/^\n* /u.test(value) &&
				(key === null ||
					(embedded && !inMarkdown) ||
					(options.tabWidth !== 2 &&
						path.filter(isCollection).length > 1));

			// Prettier can add blank lines or trim whitespace in block keys.
			// Protect the last value in both front matter and fenced code
			// because the YAML parser can’t tell them apart.
			const protectTrailingWhitespace =
				(node === lastValue || isKey) &&
				hasTrailingWhitespace &&
				(type === QUOTE_DOUBLE || type === QUOTE_SINGLE) &&
				(isKey || !yamlBlockStyle);

			if (
				!isInFlowCollection &&
				(protectLeadingSpaces || protectTrailingWhitespace)
			) {
				// With `proseWrap: 'preserve'`, Prettier can drop the `?` and
				// put the colon inside the last comment line.
				if (
					isKey &&
					options.proseWrap === 'preserve' &&
					node.comment?.includes('\n')
				) {
					node.comment = node.comment.replaceAll('\n', ' ');
				}

				// Let the writer choose how to quote single-line strings so it
				// makes the same choice on the next pass.
				node.type = multiline || requiresQuotes ? QUOTE_DOUBLE : PLAIN;
				return;
			}

			if (!isKey && isBlock && !isInFlowCollection) {
				return;
			}

			// For values outside flow collections, `yamlBlockStyle` overrides
			// the whitespace check. Required quotes take precedence over both.
			if (
				!isKey &&
				yamlBlockStyle &&
				!isInFlowCollection &&
				multiline &&
				!requiresQuotes
			) {
				node.type =
					yamlBlockStyle === 'folded' ? BLOCK_FOLDED : BLOCK_LITERAL;
			} else if (!requiresQuotes && !LINE_EDGE_WHITESPACE.test(value)) {
				node.type = PLAIN;
			} else if (
				(multiline && (type === PLAIN || type === QUOTE_SINGLE)) ||
				(isBlock && isInFlowCollection)
			) {
				// Prettier can trim whitespace beside line feeds in plain or
				// single-quoted strings. In flow collections, `yaml` can use
				// single quotes for a block scalar.
				node.type = QUOTE_DOUBLE;
			}
		},
	};

	for (const [index, document] of documents.entries()) {
		const previousNeedsBoundary = needsBoundary;

		if (yamlCollectionStyle) {
			// Choose collection styles before scalar styles. Flow collections
			// can’t contain block scalars.
			setCollectionStyle(document, yamlCollectionStyle);
		}

		needsBoundary = false;
		visit(document, scalarVisitor);

		const previous = documents[index - 1];

		if (!previous) {
			continue;
		}

		// An unused `%TAG` directive can reset the schema to YAML 1.2. If the
		// writer drops it, the next document can inherit YAML 1.1.
		if (
			previous.directives.yaml.version === '1.1' &&
			document.directives.yaml.version === '1.2'
		) {
			document.directives.yaml.explicit = true;
		}

		// Directives require the preceding document to end with `...`. This
		// also keeps later comments out of its final block scalar.
		if (
			document.directives.toString(document) ||
			(previousNeedsBoundary &&
				(previous.comment ?? document.commentBefore))
		) {
			previous.directives.docEnd = true;
		}
	}

	const output = documents
		.map((document) =>
			document.toString({
				...(yamlBlockStyle && { blockQuote: yamlBlockStyle }),
				// Keep line breaks escaped in double-quoted strings. Prettier
				// can trim an escaped space at a physical line ending and
				// change the string’s value.
				doubleQuotedMinMultiLineLength: Number.MAX_SAFE_INTEGER,
				lineWidth: 0,
				// The `!!binary` writer can split Base64 at `minContentWidth`
				// even when `lineWidth` is zero.
				minContentWidth: Number.MAX_SAFE_INTEGER,
				singleQuote,
			})
		)
		.join('');

	// Let the parser measure long keys. After an empty value, line breaks and
	// indentation can count toward the next key’s length.
	if (
		output.length > MAX_IMPLICIT_KEY_LENGTH &&
		output
			.split('\n')
			.some((line) => line.length > MAX_IMPLICIT_KEY_LENGTH) &&
		parseAllDocuments(output, { uniqueKeys: false }).some(({ errors }) =>
			errors.some(({ code }) => code === 'KEY_OVER_1024_CHARS')
		)
	) {
		const location = options.filepath ? ` in \`${options.filepath}\`` : '';

		/* oxlint-disable-next-line eslint/no-console */
		console.warn(
			`[prettier-plugin-yaml] Skipped YAML formatting options${location} because an implicit key would exceed the ${MAX_IMPLICIT_KEY_LENGTH}-character limit`
		);
		return text;
	}

	// The JSON parser can also read a block sequence like `- 1` as `-1`.
	if (canEmbedJSON && (requiresYAML || output.startsWith('- '))) {
		preserveYAMLDocument(options);
	}

	// The parent printer supplies the line break after embedded YAML.
	return embedded ? output.slice(0, -1) : output;
}

/**
 * Applies the requested style, falling back to block style for trailing
 * comments below the root.
 */
function setCollectionStyle(
	document: ReturnType<typeof parseAllDocuments>[number],
	style: NonNullable<PluginOptions['yamlCollectionStyle']>
): void {
	visit(document, {
		Node(key, node, path) {
			// In flow style, Prettier can put a comma inside a trailing comment
			// or directly before the `#`. No comma follows the root.
			const hasTrailingComment =
				key !== null && typeof node.comment === 'string';

			if (isCollection(node)) {
				node.flow = style === 'flow' && !hasTrailingComment;
			}

			// A flow collection can’t contain a block collection.
			if (style === 'flow' && hasTrailingComment) {
				for (const ancestor of path) {
					if (isCollection(ancestor)) {
						ancestor.flow = false;
					}
				}
			}
		},
	});
}

/**
 * Identifies scalars the writer can emit without any text.
 */
function isEmptyScalar(node: unknown): node is Scalar {
	return (
		isScalar(node) &&
		((node.value === null && node.source === '') ||
			(node.value instanceof Uint8Array && node.value.length === 0))
	);
}

/**
 * Identifies mappings whose members must have null values.
 */
function isYAMLSet(node: unknown): boolean {
	return isMap(node) && node.tag === 'tag:yaml.org,2002:set';
}

/**
 * Preserves YAML values and numeric spellings when a printer requests JSON for
 * the entire file. Custom printers can still embed JSON fragments.
 */
function preserveYAMLDocument(
	options: ParserOptions & { printer?: Printer }
): void {
	const { printer } = options;
	const embed = printer?.embed;

	if (!embed) {
		return;
	}

	const embedYAML: typeof embed = (path, settings) => {
		const result = embed(path, settings);

		if (!path.isRoot || typeof result !== 'function') {
			return result;
		}

		return async (textToDoc, print, ...args) => {
			const embedText: typeof textToDoc = async (source, config) => {
				// Let the printer handle JSON parse errors. Substituting YAML
				// before parsing succeeds can strip or duplicate blank lines
				// that belong to a block scalar.
				const doc = await textToDoc(source, config);

				if (
					config.parser === 'json' &&
					source.trim() === options.originalText.trim()
				) {
					return utils.stripTrailingHardline(print());
				}

				return doc;
			};

			return result(embedText, print, ...args);
		};
	};

	// Prettier attaches the traversal function to the normalized embed hook.
	const getVisitorKeys: unknown = Reflect.get(embed, 'getVisitorKeys');

	options.printer = {
		...printer,
		embed: Object.assign(embedYAML, { getVisitorKeys }),
	};
}

/**
 * Selects the writer for `<<` strings, numbers, and timestamps. Other scalars
 * use their tag’s own writer.
 */
function getStringifier(
	{ tag }: ScalarTag,
	stringify: TagStringifier
): TagStringifier {
	// The YAML 1.1 merge tag writes plain `<<`. Use the string writer for
	// quoted keys and other non-plain strings.
	if (tag === 'tag:yaml.org,2002:merge') {
		return (...args) =>
			typeof args[0].value === 'string' && args[0].type !== Scalar.PLAIN
				? stringTag.stringify!(...args)
				: stringify(...args);
	}

	// Preserve the source spelling because writing the parsed values can round
	// numbers and convert timestamps to UTC.
	if (
		[
			'tag:yaml.org,2002:float',
			'tag:yaml.org,2002:int',
			'tag:yaml.org,2002:timestamp',
		].includes(tag)
	) {
		return (...args) =>
			typeof args[0].value === 'string'
				? stringTag.stringify!(...args)
				: (args[0].source ?? stringify(...args));
	}

	return stringify;
}

/**
 * Wraps a tag writer so a string keeps its source style unless the new text
 * parses as the same string.
 */
function keepReadableStyle(
	stringify: TagStringifier,
	sourceTypes: Map<Scalar, Scalar.Type | undefined>
): TagStringifier {
	return (item, ctx, onComment, onChompKeep) => {
		// In YAML 1.1, even quoted line and paragraph separators are line
		// breaks unless escaped.
		if (
			ctx.doc.directives!.yaml.version === '1.1' &&
			typeof item.value === 'string' &&
			/[\u2028\u2029]/.test(item.value)
		) {
			item.type = Scalar.QUOTE_DOUBLE;
			return stringify(item, ctx, onComment, onChompKeep)
				.replaceAll('\u2028', String.raw`\L`)
				.replaceAll('\u2029', String.raw`\P`);
		}

		if (!sourceTypes.has(item) || sourceTypes.get(item) === item.type) {
			return stringify(item, ctx, onComment, onChompKeep);
		}

		// Notify the caller about header comments and preserved line breaks
		// only if the new output passes the check.
		const callbacks: Array<() => void> = [];
		const defer = (callback?: () => void) =>
			callback && (() => callbacks.push(callback));

		const text = stringify(item, ctx, defer(onComment), defer(onChompKeep));

		if (readsBack(text, item, ctx)) {
			for (const callback of callbacks) {
				callback();
			}

			return text;
		}

		item.type = sourceTypes.get(item);

		return stringify(item, ctx, onComment, onChompKeep);
	};
}

/**
 * Checks whether the scalar still parses as the original string, accounting for
 * indentation, flow style, and implicit keys.
 */
function readsBack(
	text: string,
	item: Scalar,
	{ doc, implicitKey, indent, inFlow }: StringifyContext
): boolean {
	let source: string;

	// In either collection style, an implicit key needs a placeholder value.
	const expectedValues =
		indent && implicitKey ? [item.value, '_'] : [item.value];

	if (!indent) {
		source = text;

		// A comment on the block header makes `yaml` insert a blank line before
		// the document comment. A `|+` or `>+` block keeps that line.
		if (doc.comment && !doc.directives!.docEnd) {
			source += item.comment ? '\n\n#' : '\n#';
		}
	} else if (inFlow) {
		source = implicitKey ? `{ ${text}: _ }` : `[ ${text} ]`;
	} else {
		let prefix = '';

		// Put the text in a mapping indented one step less than the text,
		// matching where `yaml` writes it.
		if (indent.length > 2) {
			prefix = `_:\n${' '.repeat(indent.length - 2)}`;
			expectedValues.unshift('_');
		}

		source = implicitKey ? `${prefix}${text}: _` : `${prefix}_: ${text}`;

		if (!implicitKey) {
			expectedValues.unshift('_');
		}
	}

	// Include the document’s final line break in case the block scalar
	// preserves trailing line breaks.
	const document = parseDocument(`${source}\n`, READ_BACK_OPTIONS);
	const values: unknown[] = [];

	visit(document, {
		Scalar(_key, node) {
			values.push(node.value);
		},
	});

	return (
		document.errors.length === 0 &&
		values.length === expectedValues.length &&
		values.every((readValue, index) => readValue === expectedValues[index])
	);
}

/**
 * Compiles a quoting pattern and names the option if the expression is invalid.
 */
function compilePatternOption(
	options: PluginOptions,
	name: 'yamlQuoteKeysMatching' | 'yamlQuoteValuesMatching'
): RegExp | undefined {
	const pattern = options[name];

	if (typeof pattern !== 'string') {
		return undefined;
	}

	try {
		return new RegExp(pattern);
	} catch (error) {
		throw new SyntaxError(
			`[prettier-plugin-yaml] Failed to compile the regular expression for \`${name}\`:\n\n${(error as SyntaxError).message}`,
			{ cause: error }
		);
	}
}

/**
 * Preserves the YAML error as the cause and includes file coordinates when the
 * parser’s positions still apply to the source.
 */
function createSyntaxError(
	error: YAMLError,
	text: string,
	{ mayHaveInsertedPragma, sourceText }: PreprocessState
): SyntaxError {
	// A pragma or an earlier preprocessor can shift the error location. Without
	// a source map, we can’t recover its position in the file.
	if (mayHaveInsertedPragma || text !== sourceText) {
		return new SyntaxError(
			`[prettier-plugin-yaml] Failed to parse YAML:\n\n${error.message}`,
			{ cause: error }
		);
	}

	const syntaxError = new SyntaxError(error.message, { cause: error });

	if (error.linePos) {
		const [start, end] = error.linePos;

		Object.assign(syntaxError, {
			loc: {
				...(end && { end: { column: end.col, line: end.line } }),
				start: { column: start.col, line: start.line },
			},
		});
	}

	return syntaxError;
}

/**
 * Checks the document and its nodes for a `prettier-ignore` directive.
 */
function hasPrettierIgnore(
	document: ReturnType<typeof parseAllDocuments>[number]
): boolean {
	let hasIgnoreComment = hasPrettierIgnoreComment(document);

	visit(document, {
		Node(_key, node) {
			if (hasPrettierIgnoreComment(node)) {
				hasIgnoreComment = true;
				return visit.BREAK;
			}

			return undefined;
		},
	});

	return hasIgnoreComment;
}

/**
 * Checks whether the last leading comment line is `prettier-ignore`.
 */
function hasPrettierIgnoreComment({
	commentBefore,
}: {
	commentBefore?: string | null;
}): boolean {
	// `yaml` can retain blank lines as trailing newlines in `commentBefore`.
	const lastLine = commentBefore?.replace(/\n+$/, '').split('\n').at(-1);

	return lastLine?.trim() === 'prettier-ignore';
}
