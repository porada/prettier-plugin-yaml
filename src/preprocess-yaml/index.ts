import type { ParserOptions, Printer } from 'prettier';
import type { Node, ScalarTag, YAMLError } from 'yaml';
import type { StringifyContext } from 'yaml/util';
import type { PluginOptions, PreprocessState } from '../types/index.d.ts';
import { utils } from 'prettier/doc';
import { printers as prettierPrinters } from 'prettier/plugins/yaml';
import {
	isCollection,
	isMap,
	parseAllDocuments,
	parseDocument,
	Scalar,
	visit,
} from 'yaml';
import { stringTag } from 'yaml/util';
import compareYAMLKeys from '../compare-yaml-keys/index.ts';

// Prettier’s YAML printer tries to format these files as JSON.
const JSON_CONFIG_PATH = /(?:[/\\]|^)\.(?:lintstaged|prettier|stylelint)rc$/;

// Prettier can trim whitespace beside a line feed in plain and single-quoted
// scalars. The `yaml` writer already protects spaces and tabs with double
// quotes or block style. Exclude line feeds themselves so blank lines alone
// don’t force double quotes.
const LINE_EDGE_WHITESPACE = /[^\S\t\n ]\n|\n[^\S\t\n ]/;

// Prettier’s JSON parser accepts comments between a sign and the digits.
const NUMBER_PREFIX = /^(?:[+-]|\.?\d)/;

// The `yaml` writer can leave these characters unquoted even though YAML
// forbids them in plain and block scalars.
const QUOTED_ONLY_CHARACTERS = /[\uFEFF\uFFFE\uFFFF]/;

// Read every scalar as a string with the failsafe schema. The `yaml` writer
// already quotes strings that would otherwise resolve to a different type.
// Allow duplicate keys because the placeholder can match the key under test.
const READ_BACK_OPTIONS = { schema: 'failsafe', uniqueKeys: false } as const;

const STABLE_JSON_DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;
const YAML_PRAGMA_PREFIX = prettierPrinters.yaml.insertPragma!('');

type TagStringifier = NonNullable<ScalarTag['stringify']>;

/**
 * Captures the input for cursor offsets, formatting ranges, and diagnostics.
 */
export function createPreprocessState(
	text: string,
	options: ParserOptions
): PreprocessState {
	const hasInsertedPragma = detectInsertedPragma(text, options);

	return {
		mayHaveInsertedPragma: detectPossiblePragmaInsertion(
			options,
			hasInsertedPragma
		),
		preserveSourcePositions: requiresSourcePositionPreservation(
			text,
			options,
			hasInsertedPragma
		),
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
				(!scalar.startsWith('"') && scalar.includes('\\')) ||
				(NUMBER_PREFIX.test(scalar) &&
					!STABLE_JSON_DECIMAL.test(scalar))
			) {
				requiresYAML = true;
			}

			return scalar;
		};
	}

	const documents = parseAllDocuments(text, {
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
		uniqueKeys: compareYAMLKeys,
	});

	if (documents.some(hasPrettierIgnore)) {
		return text;
	}

	const {
		singleQuote,
		yamlBlockStyle,
		yamlCollectionStyle,
		yamlQuoteKeys,
		yamlQuoteValues,
	} = options;

	const { BLOCK_FOLDED, BLOCK_LITERAL, PLAIN, QUOTE_DOUBLE, QUOTE_SINGLE } =
		Scalar;

	const matchedKeyExpression = compilePatternOption(
		options,
		'yamlQuoteKeysMatching'
	);

	const isMatchedKey = matchedKeyExpression
		? (key: unknown) => matchedKeyExpression.test(String(key))
		: () => false;

	const matchedValueExpression = compilePatternOption(
		options,
		'yamlQuoteValuesMatching'
	);

	const isMatchedValue = matchedValueExpression
		? (value: unknown) => matchedValueExpression.test(String(value))
		: () => false;

	for (const document of documents) {
		const [error] = document.errors;

		if (error) {
			throw createSyntaxError(error, text, state);
		}
	}

	const scalarVisitor: Parameters<typeof visit>[1] = {
		// An omitted value has no scalar node. If the pattern matches `null`,
		// add a node to quote the value. Skip members of `!!set` mappings.
		Pair(_key, pair, path) {
			const collection = path.at(-1);

			if (
				pair.value !== null ||
				!isMatchedValue(null) ||
				(isMap(collection) &&
					collection.tag === 'tag:yaml.org,2002:set')
			) {
				return;
			}

			const key = pair.key as Node;
			const value = new Scalar(null);

			// Keep a comment after the key on the value’s line, where `yaml`
			// places it for a written empty value. Otherwise, the comment can
			// move before the value on the next pass.
			value.comment = key.comment;
			key.comment = undefined;
			pair.value = value;
		},
		Scalar(key, node, path) {
			const { type, value } = node;

			// Match and quote numbers and timestamps by their source text to
			// preserve numeric precision and avoid local time zone conversions.
			const stringValue =
				(typeof value === 'number' || value instanceof Date) &&
				node.source !== undefined
					? node.source
					: String(value);

			const isKey = key === 'key';
			const isQuoted = isKey
				? isMatchedKey(stringValue)
				: isMatchedValue(stringValue);

			if (typeof value !== 'string') {
				if (node.tag) {
					return;
				}

				// Quoting the symbol for a YAML 1.1 merge key would turn `<<`
				// into an ordinary string key.
				if (typeof value === 'symbol') {
					return;
				}

				const collection = path.at(-2);

				// `yaml` can write a `!!set` only if all its values are `null`.
				if (
					!isKey &&
					isMap(collection) &&
					collection.tag === 'tag:yaml.org,2002:set'
				) {
					return;
				}

				if (isQuoted || (isKey && yamlQuoteKeys)) {
					node.value = stringValue;
					node.type = QUOTE_DOUBLE;
				}

				return;
			}

			sourceTypes.set(node, type);

			// A scalar at the document root can use block style even when
			// collections use flow style. Without `yamlCollectionStyle`, check
			// the style of each enclosing collection in the parsed document.
			const isInFlowCollection =
				yamlCollectionStyle !== 'block' &&
				path.some(
					(ancestor) =>
						isCollection(ancestor) &&
						(yamlCollectionStyle === 'flow' ||
							ancestor.flow === true)
				);

			const isBlock = type === BLOCK_FOLDED || type === BLOCK_LITERAL;

			// For strings that match `QUOTED_ONLY_CHARACTERS`, keep the source
			// style unless a quoting option applies or double quotes could
			// prevent data loss. Prettier can trim `U+FEFF` beside line feeds
			// in plain or single-quoted scalars. With `singleQuote: true`,
			// `yaml` can single-quote block scalars in flow collections.
			const requiresQuotes = QUOTED_ONLY_CHARACTERS.test(value);
			// For values outside flow collections, `yamlBlockStyle` overrides
			// the whitespace check. `requiresQuotes` takes priority over both.
			const hasLineEdgeWhitespace = LINE_EDGE_WHITESPACE.test(value);
			const preservedType =
				((type === PLAIN || type === QUOTE_SINGLE) &&
					value.includes('\n')) ||
				(isBlock && isInFlowCollection)
					? QUOTE_DOUBLE
					: type;

			if (isKey) {
				// In YAML 1.1, even a tagged `<<` key can trigger a merge when
				// written in plain style. Request plain style only if the
				// original key was plain.
				if (value === '<<') {
					node.type = type === PLAIN ? PLAIN : QUOTE_DOUBLE;
				} else if (isQuoted || yamlQuoteKeys) {
					node.type = QUOTE_DOUBLE;
				} else {
					node.type =
						requiresQuotes || hasLineEdgeWhitespace
							? preservedType
							: PLAIN;
				}

				return;
			}

			if (isQuoted) {
				node.type = QUOTE_DOUBLE;
				return;
			}

			if (isBlock) {
				if (yamlQuoteValues) {
					node.type = QUOTE_DOUBLE;
				} else if (isInFlowCollection) {
					node.type =
						requiresQuotes || hasLineEdgeWhitespace
							? preservedType
							: PLAIN;
				}

				return;
			}

			if (yamlQuoteValues) {
				node.type = QUOTE_DOUBLE;
			} else if (requiresQuotes) {
				node.type = preservedType;
			} else if (
				yamlBlockStyle &&
				!isInFlowCollection &&
				value.includes('\n')
			) {
				node.type =
					yamlBlockStyle === 'folded' ? BLOCK_FOLDED : BLOCK_LITERAL;
			} else {
				node.type = hasLineEdgeWhitespace ? preservedType : PLAIN;
			}
		},
	};

	for (const document of documents) {
		visit(document, scalarVisitor);
	}

	if (documents.length === 0) {
		return text;
	}

	// `yaml` writes documents separately. A later document’s directives require
	// a `...` marker at the end of the preceding document.
	for (const [index, document] of documents.entries()) {
		const previousDocument = documents[index - 1];

		if (previousDocument && document.directives.toString(document)) {
			previousDocument.directives.docEnd = true;
		}
	}

	const output = documents
		.map((document) =>
			document.toString({
				...(yamlBlockStyle && { blockQuote: yamlBlockStyle }),
				// With `collectionStyle: 'flow'`, `yaml` would quote a block
				// scalar at the document root.
				...(yamlCollectionStyle &&
					isCollection(document.contents) && {
						collectionStyle: yamlCollectionStyle,
					}),
				// Keep line breaks escaped in double-quoted strings. Prettier
				// can trim an escaped space at a physical line ending and
				// change the string’s value.
				doubleQuotedMinMultiLineLength: Number.MAX_SAFE_INTEGER,
				lineWidth: 0,
				singleQuote,
			})
		)
		.join('');

	// The JSON parser can also read a block sequence like `- 1` as `-1`.
	if (canEmbedJSON && (requiresYAML || output.startsWith('- '))) {
		preserveYAMLDocument(options);
	}

	return output;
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
 * Checks whether the scalar still parses as the original string in context. The
 * sample accounts for indentation, flow style, and implicit keys.
 */
function readsBack(
	text: string,
	item: Scalar,
	{ doc, implicitKey, indent, inFlow }: StringifyContext
): boolean {
	let source: string;
	let expectedValues: unknown[];

	// Preserve the document start marker so the parser knows whether a leading
	// byte order mark belongs to the scalar.
	const documentStart = doc.directives!.docStart ? '---\n' : '';

	if (!indent) {
		source = `${documentStart}${text}`;
		expectedValues = [item.value];
	} else if (inFlow) {
		source = implicitKey ? `{ ${text}: _ }` : `[ ${text} ]`;
		expectedValues = implicitKey ? [item.value, '_'] : [item.value];
	} else {
		// Put the text in a mapping indented one step less than the text,
		// matching where `yaml` writes it.
		let prefix = documentStart;
		let prefixValues: string[] = [];

		if (indent.length > 2) {
			prefix = `_:\n${' '.repeat(indent.length - 2)}`;
			prefixValues = ['_'];
		} else if (
			implicitKey &&
			!(isMap(doc.contents) && doc.contents.items[0]?.key === item)
		) {
			// Only the first key of a top-level mapping can start the document.
			prefix = '_: _\n';
			prefixValues = ['_', '_'];
		}

		source = implicitKey ? `${prefix}${text}: _` : `${prefix}_: ${text}`;
		expectedValues = implicitKey
			? [...prefixValues, item.value, '_']
			: [...prefixValues, '_', item.value];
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
 * Checks whether a cursor offset or partial range requires unchanged input.
 */
function requiresSourcePositionPreservation(
	text: string,
	options: ParserOptions,
	hasInsertedPragma: boolean
): boolean {
	const { cursorOffset, originalText, rangeEnd, rangeStart } = options;
	const sourceLength =
		typeof originalText === 'string'
			? originalText.length
			: text.length - (hasInsertedPragma ? YAML_PRAGMA_PREFIX.length : 0);

	// Prettier tracks cursor and range positions in the original text. A parser
	// preprocessor can’t return a source map to adjust them.
	return (
		(typeof cursorOffset === 'number' && cursorOffset >= 0) ||
		(typeof rangeStart === 'number' && rangeStart > 0) ||
		(typeof rangeEnd === 'number' && rangeEnd < sourceLength)
	);
}

/**
 * Checks the text and range for the pragma added by Prettier’s YAML printer.
 */
function detectInsertedPragma(
	text: string,
	{
		insertPragma,
		originalText,
		rangeEnd,
		rangeStart,
		requirePragma,
	}: ParserOptions
): boolean {
	if (typeof originalText === 'string') {
		return false;
	}

	const sourceWithoutPragma = text.slice(YAML_PRAGMA_PREFIX.length);

	return (
		insertPragma &&
		!requirePragma &&
		rangeStart === 0 &&
		typeof rangeEnd === 'number' &&
		sourceWithoutPragma.length === rangeEnd &&
		prettierPrinters.yaml.insertPragma!(sourceWithoutPragma) === text
	);
}

/**
 * Checks whether pragma insertion could have shifted source locations.
 */
function detectPossiblePragmaInsertion(
	{
		insertPragma,
		printer,
		requirePragma,
	}: ParserOptions & { printer?: Pick<Printer, 'insertPragma'> },
	hasInsertedPragma: boolean
): boolean {
	if (!insertPragma || requirePragma || (printer && !printer.insertPragma)) {
		return false;
	}

	// The text check assumes Prettier’s built-in pragma format. A custom
	// inserter may shift source positions in other ways.
	return (
		printer?.insertPragma !== prettierPrinters.yaml.insertPragma ||
		hasInsertedPragma
	);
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
