import type { ParserOptions, Printer } from 'prettier';
import type {
	Document,
	Node,
	ParseOptions,
	ScalarTag,
	SchemaOptions,
	YAMLError,
} from 'yaml';
import type { StringifyContext } from 'yaml/util';
import type { PluginOptions, PreprocessState } from '../types/index.ts';
import { utils } from 'prettier/doc';
import { printers as prettierPrinters } from 'prettier/plugins/yaml';
import {
	isAlias,
	isCollection,
	isMap,
	isNode,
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

const COLLECTION_STRING = 'collection-string';

const DOCUMENT_MARKER_PREFIX = /^(?:---|\.\.\.)/u;

const FLOW_PUNCTUATION = /[,[\]{}]/u;

// Prettier’s YAML printer tries to format these files as JSON.
const JSON_CONFIG_PATH = /(?:[/\\]|^)\.(?:lintstaged|prettier|stylelint)rc$/;

// Prettier can trim whitespace beside a line feed in plain and single-quoted
// scalars. The `yaml` writer already protects spaces and tabs with double
// quotes or block style. Exclude line feeds themselves so blank lines alone
// don’t force double quotes.
const LINE_EDGE_WHITESPACE = /[^\S\t\n ]\n|\n[^\S\t\n ]/;

// Count the characters in the emitted implicit key, including its properties.
const MAX_IMPLICIT_KEY_LENGTH = 1024;

// Prettier’s JSON parser accepts comments between a sign and the digits.
const NUMBER_PREFIX = /^(?:[+-]|\.?\d)/;

// The `yaml` writer can leave these characters unquoted even though YAML
// forbids them in plain and block scalars.
const QUOTED_ONLY_CHARACTERS = /[\uFEFF\uFFFE\uFFFF]/;

// Read scalars as strings. The `yaml` writer quotes strings that would change
// type, except for `<<` keys that YAML 1.1 can treat as merges.
const READ_BACK_OPTIONS = { schema: 'failsafe' } as const;

const SOURCE_TAG = /^tag:yaml\.org,2002:(?:float|int|timestamp)$/;

const STABLE_JSON_DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;

const TIMESTAMP_TAG = 'tag:yaml.org,2002:timestamp';

const TRAILING_WHITESPACE = /(?:^|\n)\n$|[\t ]\n?$/u;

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
		printer,
		rangeEnd,
		rangeStart,
		requirePragma,
	}: ParserOptions & { printer?: Pick<Printer, 'insertPragma'> }
): PreprocessState {
	const skipPragma = !insertPragma || requirePragma;
	const inserted =
		!skipPragma &&
		rangeStart === 0 &&
		rangeEnd === text.length - YAML_PRAGMA_PREFIX.length &&
		prettierPrinters.yaml.insertPragma!(
			text.slice(YAML_PRAGMA_PREFIX.length)
		) === text;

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
			rangeStart > 0 ||
			(!inserted && rangeEnd < text.length),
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
	state: PreprocessState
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
	let checkPlainKeys = false;

	const parseOptions: ParseOptions & SchemaOptions = {
		customTags: (tags) =>
			tags.map((tag) => {
				if (typeof tag === 'string' || !tag.stringify) {
					return tag;
				}

				const write = selectWriter(tag.tag, tag.stringify);

				const stringify: TagStringifier = (item, ctx, ...callbacks) => {
					const scalar = writeScalar(
						write,
						sourceTypes,
						item,
						ctx,
						...callbacks
					);

					// A long key can revert to plain style when its quoted form
					// exceeds the limit. YAML 1.1 forbids flow punctuation there.
					checkPlainKeys ||=
						ctx.implicitKey === true &&
						ctx.doc.directives!.yaml.version === '1.1' &&
						item.type === Scalar.PLAIN &&
						scalar === item.value &&
						FLOW_PUNCTUATION.test(scalar);

					// Prettier’s JSON parser reads unquoted `0X1F` as a number.
					if (canEmbedJSON) {
						requiresYAML ||=
							(ctx.implicitKey === true &&
								typeof item.value !== 'string') ||
							isUnsafeJSON(scalar);
					}

					return scalar;
				};

				return { ...tag, stringify };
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

	if (documents.some(prepareComments)) {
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

	// Quoting a timestamp key as a string avoids the explicit tag that
	// would otherwise be needed to preserve a tab.
	const hasKeyProperties = (key: Scalar) =>
		key.anchor !== undefined ||
		key.tag !== undefined ||
		(key.value instanceof Date &&
			key.source!.includes('\t') &&
			!yamlQuoteKeys &&
			!keyPattern?.test(key.source!));
	const hasComments = text.includes('#');
	const quoteNull = valuePattern?.test('null') ?? false;
	let yaml11 = false;

	// Prettier trims front matter. Switching to block style can remove the
	// closing delimiter that protects the last value’s trailing whitespace.
	const lastValue = embedded
		? getLastValue(documents.at(-1)?.contents)
		: undefined;

	const scalarVisitor: Parameters<typeof visit>[1] = {
		Map(key, node) {
			const firstKey = getEmptyScalar(node.items[0]?.key);

			// When a block mapping is a value, an empty first key’s anchor or
			// tag can attach to the entire mapping. In a `!!set`, the `?`
			// marker makes the key explicit.
			if (
				key !== 'value' ||
				node.flow === true ||
				!firstKey ||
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
			const emptyAliasValue =
				aliasKey && getEmptyScalar(pair.value) !== undefined;
			const omitted = pair.value === null;

			// YAML 1.1 requires separation after a value indicator. In a flow
			// collection the next comma would immediately follow the colon.
			if (
				yaml11 &&
				typeof index === 'number' &&
				isCollection(collection) &&
				path.some(
					(ancestor) => isCollection(ancestor) && ancestor.flow
				) &&
				index < collection.items.length - 1 &&
				isScalar(pair.value) &&
				pair.value.value === null &&
				pair.value.source === '' &&
				!pair.value.anchor &&
				!pair.value.tag &&
				!isYAMLSet(collection)
			) {
				pair.value.source = 'null';
			}

			if ((!omitted && !emptyAliasValue) || isYAMLSet(collection)) {
				return;
			}

			// In block style, Prettier can put the colon inside a comment
			// that ends with a blank line or spans several lines.
			const needsValue =
				key.comment?.includes('\n') &&
				(yamlCollectionStyle === 'flow' ||
					(isScalar(key) &&
						!/[\r\n]/u.test(key.source!) &&
						!path.some(
							(ancestor) =>
								isCollection(ancestor) && ancestor.flow
						)));

			if (omitted && (quoteNull || needsValue)) {
				const value = new Scalar(null);

				// Keep a comment after the key on the value’s line, where
				// `yaml` places it for a written empty value. Otherwise, the
				// comment can move before the value on the next pass.
				value.comment = key.comment?.replace(/\n+$/u, '');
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
				const nextKey = getEmptyScalar(
					collection.items[index + 1]?.key
				);

				if (
					nextKey &&
					nextKey.anchor === undefined &&
					nextKey.tag === undefined
				) {
					nextKey.source = 'null';
				}
			}
		},
		Scalar(key, node, path) {
			const { comment, type, value } = node;
			const isBlock = isBlockScalar(node);
			const isString = typeof value === 'string';
			const multiline = isString && value.includes('\n');
			const hasTrailingWhitespace =
				(isBlock || multiline) &&
				isString &&
				TRAILING_WHITESPACE.test(value);

			const isKey = key === 'key';
			const pattern = isKey ? keyPattern : valuePattern;

			// The writer can move an empty block’s header comment onto the next
			// line, where it becomes part of the value.
			if (
				isBlock &&
				node.comment &&
				(value === '' || getEmptyScalar(node) !== undefined)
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
				} else if (
					value instanceof Date &&
					stringValue.includes('\t')
				) {
					// The escaped spelling needs an explicit tag to remain a date.
					node.tag = TIMESTAMP_TAG;
				}

				return;
			}

			// A collection tag on a multi-line string can bypass the read-back
			// check. Register the scalar format after parsing, when other nodes
			// may have added tags to this document’s schema.
			if (multiline && node.tag) {
				const { tags } = (path[0] as Document).schema;
				const match = tags.findLast(({ tag }) => tag === node.tag);

				if (match?.collection) {
					const writer = tags.find(
						({ tag }) => tag === stringTag.tag
					)!;

					tags.push({
						...writer,
						format: COLLECTION_STRING,
						tag: node.tag,
					});
				}

				if (match?.collection ?? match?.format === COLLECTION_STRING) {
					node.format = COLLECTION_STRING;
				}
			}

			const inFlow = path.some(
				(ancestor) => isCollection(ancestor) && ancestor.flow
			);

			// Prettier can drop a single-line key’s `?`, exposing a document
			// marker. Block style can move `U+FEFF` to the start of the
			// document, where the parser drops it as a byte order mark.
			if (
				isKey &&
				!inFlow &&
				!isYAMLSet(path.at(-2)) &&
				((type === PLAIN && value.startsWith('\uFEFF')) ||
					(path.length === 3 &&
						isMap(path[1]) &&
						DOCUMENT_MARKER_PREFIX.test(value) &&
						!/[\r\n]/u.test(value)))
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

			// Prettier can drop the explicit marker on bare block keys
			// except in sets. Flow keys must also fit on one line.
			const quoteKey =
				yaml11 &&
				isKey &&
				((FLOW_PUNCTUATION.test(value) && !isYAMLSet(path.at(-2))) ||
					(inFlow && multiline));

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

			// If a trailing comment moves to the block header, Prettier can add
			// a blank line on every pass. Inline ignore markers must stay inline.
			const commentedBlankLine =
				typeof comment === 'string' && /^[\t ]*\n/u.test(value);
			const protectInlineIgnore =
				!isKey &&
				commentedBlankLine &&
				/^\s*prettier-ignore\s*(?:#|\n|$)/u.test(comment);

			// Prettier can also change trailing whitespace in block keys and
			// front matter. The parser can’t tell front matter from fenced
			// code, so protect the last value in both.
			const protectQuotedWhitespace =
				(type === QUOTE_DOUBLE || type === QUOTE_SINGLE) &&
				(isKey || !yamlBlockStyle) &&
				((hasTrailingWhitespace && (isKey || node === lastValue)) ||
					commentedBlankLine);

			if (
				!inFlow &&
				(protectInlineIgnore ||
					protectLeadingSpaces ||
					protectQuotedWhitespace)
			) {
				// An anchor or tag on the key can make Prettier detach a
				// multi-line comment. On the next pass, the value can lose
				// its quotes and gain extra line breaks.
				const pair = path.at(-1);

				if (
					!isKey &&
					isPair(pair) &&
					isScalar(pair.key) &&
					(pair.key.anchor !== undefined ||
						pair.key.tag !== undefined) &&
					commentedBlankLine &&
					comment.includes('\n')
				) {
					node.comment = comment.replaceAll(/\n+/gu, ' #');
				}

				// With `proseWrap: 'preserve'`, Prettier can drop the `?` and
				// put the colon inside the last comment line.
				if (
					isKey &&
					options.proseWrap === 'preserve' &&
					node.comment?.includes('\n')
				) {
					node.comment = node.comment.replaceAll('\n', ' ');
				}

				node.type = quoteKey
					? QUOTE_DOUBLE
					: getInlineStyle(value, yaml11);
				return;
			}

			const canUseBlock = !isKey && !inFlow;

			if (
				quoteKey ||
				(yaml11 &&
					value.includes('\t') &&
					!(
						canUseBlock &&
						(isBlock || (yamlBlockStyle && multiline))
					))
			) {
				node.type = QUOTE_DOUBLE;
				return;
			}

			if (canUseBlock && isBlock) {
				return;
			}

			// A collection tag can bypass the string writer. In plain style
			// an empty string key could then disappear.
			if (value === '' && node.tag !== undefined) {
				node.type = QUOTE_DOUBLE;
				return;
			}

			// For values outside flow collections, `yamlBlockStyle` overrides
			// the whitespace check. Required quotes take precedence over both.
			if (canUseBlock && yamlBlockStyle && multiline && !requiresQuotes) {
				node.type =
					yamlBlockStyle === 'folded' ? BLOCK_FOLDED : BLOCK_LITERAL;
			} else if (!requiresQuotes && !LINE_EDGE_WHITESPACE.test(value)) {
				// YAML 1.1 excludes a hash immediately after a colon or
				// a leading dash or question mark in plain scalars.
				if (yaml11 && /:#|^[-?]#/u.test(value)) {
					node.type =
						canUseBlock && multiline ? BLOCK_LITERAL : QUOTE_DOUBLE;
				} else {
					node.type = PLAIN;
				}
			} else if (
				(multiline && (type === PLAIN || type === QUOTE_SINGLE)) ||
				(isBlock && inFlow)
			) {
				// Prettier can trim whitespace beside line feeds in plain or
				// single-quoted strings. In flow collections, `yaml` can use
				// single quotes for a block scalar.
				node.type = QUOTE_DOUBLE;
			}
		},
	};

	for (const [index, document] of documents.entries()) {
		const next = documents[index + 1];

		yaml11 = document.directives.yaml.version === '1.1';

		if (yaml11 || yamlCollectionStyle !== undefined || hasComments) {
			// Choose collection styles before scalar styles. Flow collections
			// can’t contain block scalars.
			setCollectionStyle(
				document,
				yamlCollectionStyle,
				quoteNull,
				hasKeyProperties
			);
		}

		// If a nested comment that required block style now follows the
		// document, apply the same style the next pass will choose.
		const movedComment =
			next && prepareDocumentEnd(document, next, documents[index + 2]);

		if (movedComment && yamlCollectionStyle === 'flow') {
			setCollectionStyle(
				document,
				yamlCollectionStyle,
				quoteNull,
				hasKeyProperties
			);
		}

		visit(document, scalarVisitor);

		const { directives } = document;

		// A bare tag handle is invalid or, for `!`, turns the date into a string.
		if (
			directives.tags[directives.tagString(TIMESTAMP_TAG)] ===
			TIMESTAMP_TAG
		) {
			// If the writer drops an unused `%TAG !!` directive, the default
			// handle is available in the output.
			const timestamp = directives.toString(document).includes('%TAG !! ')
				? `!<${TIMESTAMP_TAG}>`
				: '!!timestamp';
			const tagString = directives.tagString.bind(directives);
			directives.tagString = (tag) =>
				tag === TIMESTAMP_TAG ? timestamp : tagString(tag);
		}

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

		// Directives require the preceding document to end with `...`.
		if (document.directives.toString(document)) {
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

	// After an empty value, `yaml` can include line breaks and indentation in
	// the next key’s length. This check counts the colon in place of the first
	// line break in each run.
	if (
		(checkPlainKeys ||
			(output.length > MAX_IMPLICIT_KEY_LENGTH &&
				output
					.split(/(?<!\n)\n/)
					.some((line) => line.length > MAX_IMPLICIT_KEY_LENGTH))) &&
		parseAllDocuments(output, {
			keepSourceTokens: true,
			uniqueKeys: false,
		}).some(
			(document) =>
				document.errors.some(
					({ code }) => code === 'KEY_OVER_1024_CHARS'
				) ||
				(document.directives.yaml.version === '1.1' &&
					hasUnsafeKey(document, output))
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
 * Checks the final YAML 1.1 key spelling. The writer can add `?` after
 * the tag writer returns, making a long key explicit. In braced mappings,
 * `yaml` doesn’t enforce the length limit. Count code points only if
 * the UTF-16 offsets suggest that a key could exceed it.
 */
function hasUnsafeKey(
	document: ReturnType<typeof parseAllDocuments>[number],
	text: string
): boolean {
	let unsafe = false;

	visit(document, {
		Pair(_key, pair, path) {
			const properties = pair.srcToken?.start;

			if (
				!properties ||
				properties.some(({ type }) => type === 'explicit-key-ind')
			) {
				return;
			}

			const parent = path.at(-1);

			if (!isMap(parent) || !parent.flow) {
				// Tagged sequences also contain pairs directly.
				if (
					isScalar(pair.key) &&
					pair.key.type === Scalar.PLAIN &&
					FLOW_PUNCTUATION.test(pair.key.source!)
				) {
					unsafe = true;
				}
				return;
			}

			const [offset, end] = (pair.key as Node).range!;
			const start =
				properties.find(
					({ type }) => type === 'anchor' || type === 'tag'
				)?.offset ?? offset;

			if (
				end - start > MAX_IMPLICIT_KEY_LENGTH &&
				/* oxlint-disable-next-line unicorn/prefer-spread */
				Array.from(text.slice(start, end)).length >
					MAX_IMPLICIT_KEY_LENGTH
			) {
				unsafe = true;
			}
		},
	});

	return unsafe;
}

/**
 * Keeps trailing comments out of the last block scalar. Returns whether
 * a comment moved from a nested collection.
 */
function prepareDocumentEnd(
	document: Document,
	next: Document,
	following?: Document
): boolean {
	const root = document.contents;
	let last: unknown = root;
	const collections = [];

	while (isCollection(last)) {
		collections.push(last);
		last = getLastItem(last, false);
	}

	if (!isScalar(last)) {
		return false;
	}

	// A comment around an empty root can move to the scalar or the
	// following document on the next pass.
	const empty = getEmptyScalar(next.contents);
	const followedByComment = Boolean(
		empty &&
		(empty.comment ??
			empty.commentBefore ??
			next.comment ??
			following?.commentBefore)
	);
	const { value } = last;
	const block =
		isBlockScalar(last) ||
		(typeof value === 'string' && value.includes('\n'));

	// Root blocks can contain tagged data such as `!!binary`. Inside
	// collections, protect the last line’s whitespace before a comment.
	const needsBoundary =
		last === root
			? block ||
				(typeof value === 'string' &&
					(DOCUMENT_MARKER_PREFIX.test(value) ||
						/[\u2028\u2029](?:%|---|\.\.\.)/u.test(value)))
			: block &&
				(followedByComment ||
					(typeof value === 'string' &&
						TRAILING_WHITESPACE.test(value)));

	if (!needsBoundary) {
		return false;
	}

	// A closing bracket or brace already separates the value from
	// any trailing collection comment.
	let moved = false;

	if (!collections.some((node) => node.flow)) {
		for (const node of collections) {
			if (node.comment) {
				document.comment = document.comment
					? `${node.comment}\n${document.comment}`
					: node.comment;
				node.comment = undefined;
				moved ||= node !== root;
			}
		}
	}

	// A marker on its own line after the end marker can become a
	// leading directive for the next document.
	if (
		document.comment?.includes('\n') &&
		hasPrettierIgnoreComment({ commentBefore: document.comment })
	) {
		document.comment = document.comment.replaceAll(/\n+/gu, ' #');
	}

	if (document.comment ?? next.commentBefore ?? followedByComment) {
		document.directives!.docEnd = true;
	}

	return moved;
}

/**
 * Falls back to block style when flow syntax would misplace a comment
 * or expose a pair that requires braces.
 */
function setCollectionStyle(
	document: ReturnType<typeof parseAllDocuments>[number],
	style: PluginOptions['yamlCollectionStyle'],
	quoteNull: boolean,
	hasKeyProperties: (key: Scalar) => boolean
): void {
	const yaml11 = document.directives!.yaml.version === '1.1';

	visit(document, {
		Node(key, node, path) {
			// In flow style, Prettier can put a comma inside a trailing comment
			// or directly before the `#`. No comma follows the root.
			const hasTrailingComment =
				key !== null && typeof node.comment === 'string';

			const parent = path.at(-1);

			if (style && isCollection(node)) {
				// Under an anchored or tagged key, moving an inline ignore
				// marker below the value can make Prettier ignore the next key.
				const keepInline =
					node.flow &&
					key === 'value' &&
					node.comment?.trim() === 'prettier-ignore' &&
					isPair(parent) &&
					isScalar(parent.key) &&
					hasKeyProperties(parent.key);

				node.flow =
					Boolean(keepInline) ||
					(style === 'flow' && !hasTrailingComment);
			}

			// In !!omap and !!pairs, the writer omits the braces around
			// each pair. YAML 1.1 requires them for keys with properties.
			// With a quoted null, Prettier can also put the closing bracket
			// inside a multi-line key comment.
			const blockPair =
				key === 'key' &&
				isPair(parent) &&
				isSeq(path.at(-2)) &&
				((yaml11 &&
					isScalar(node) &&
					hasKeyProperties(node) &&
					(parent.value !== null || quoteNull)) ||
					(quoteNull &&
						parent.value === null &&
						node.comment?.includes('\n') === true));

			const emptyValue =
				key === 'value' &&
				isScalar(node) &&
				node.value === null &&
				node.source === '' &&
				!node.anchor &&
				!node.tag;

			if (
				blockPair ||
				(hasTrailingComment && (style !== undefined || emptyValue))
			) {
				for (const ancestor of path) {
					if (!isCollection(ancestor)) {
						continue;
					}

					// Keep an inline ignore marker off the next entry when
					// a pair forces its sequence into block style.
					if (
						blockPair &&
						ancestor !== document.contents &&
						ancestor.flow &&
						ancestor.comment?.trim() === 'prettier-ignore'
					) {
						// With no style request a nested collection stays in
						// flow style. Keep the marker outside its delimiters.
						const last = style
							? getLastValue(ancestor, true)
							: getLastItem(ancestor, true);

						if (isNode(last) && !last.comment) {
							last.comment = ancestor.comment;
							ancestor.comment = undefined;
						}
					}

					ancestor.flow = false;
				}
			}
		},
	});
}

/**
 * Follows the last entry of each collection. A bare key can carry a
 * trailing comment even though it has no value.
 */
function getLastValue(contents: unknown, includeBareKey = false): unknown {
	let node = contents;

	while (isCollection(node) && node.items.length > 0) {
		node = getLastItem(node, includeBareKey);
	}
	return node;
}

/**
 * Returns the last direct item or mapping value in a collection.
 */
function getLastItem(
	collection: { items: unknown[] },
	includeBareKey: boolean
): unknown {
	const item = collection.items.at(-1);

	if (!isPair(item)) {
		return item;
	}

	// A set prints only the key. A comment on its null value makes
	// the writer reject the entire set.
	return includeBareKey && (item.value === null || isYAMLSet(collection))
		? item.key
		: item.value;
}

/**
 * Returns the scalar if the writer can emit it without any text.
 */
function getEmptyScalar(node: unknown): Scalar | undefined {
	return isScalar(node) &&
		((node.value === null && node.source === '') ||
			(node.value instanceof Uint8Array && node.value.length === 0))
		? node
		: undefined;
}

/**
 * Checks the source style independently of the scalar’s parsed value.
 */
function isBlockScalar(node: Scalar): boolean {
	return (
		node.type === Scalar.BLOCK_FOLDED || node.type === Scalar.BLOCK_LITERAL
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
 * Selects a writer once per tag. Retrying with a different scalar style can
 * change whether a `<<` key needs quotes.
 */
function selectWriter(tag: string, stringify: TagStringifier): TagStringifier {
	if (tag === 'tag:yaml.org,2002:merge') {
		return (item, ...args) =>
			typeof item.value === 'string' && item.type !== Scalar.PLAIN
				? stringTag.stringify!(item, ...args)
				: stringify(item, ...args);
	}

	// Writing parsed values can round numbers and convert dates to UTC.
	if (SOURCE_TAG.test(tag)) {
		return (item, ...args) => {
			if (typeof item.value === 'string') {
				return stringTag.stringify!(item, ...args);
			}

			if (item.value instanceof Date && item.source?.includes('\t')) {
				return JSON.stringify(item.source);
			}

			return item.source ?? stringify(item, ...args);
		};
	}

	return stringify;
}

/**
 * Lets the writer choose how to quote single-line strings so it makes the same
 * choice on the next pass. YAML 1.1 needs escaped tabs.
 */
function getInlineStyle(value: string, yaml11: boolean) {
	return value.includes('\n') ||
		QUOTED_ONLY_CHARACTERS.test(value) ||
		(yaml11 && value.includes('\t'))
		? Scalar.QUOTE_DOUBLE
		: Scalar.PLAIN;
}

/**
 * Keeps a new scalar style only when the text still parses as the same string.
 */
function writeScalar(
	write: TagStringifier,
	sourceTypes: ReadonlyMap<Scalar, Scalar.Type | undefined>,
	item: Scalar,
	ctx: StringifyContext,
	onComment?: () => void,
	onChompKeep?: () => void
): string {
	const { value } = item;

	if (typeof value !== 'string') {
		return write(item, ctx, onComment, onChompKeep);
	}

	const yaml11 = ctx.doc.directives!.yaml.version === '1.1';

	// YAML 1.1 treats NEL and both separators as line breaks even in
	// quotes. It forbids raw DEL and the remaining C1 controls.
	if (yaml11 && /[\u007F-\u009F\u2028\u2029]/.test(value)) {
		item.type = Scalar.QUOTE_DOUBLE;

		return write(item, ctx, onComment, onChompKeep)
			.replaceAll('\u0085', String.raw`\N`)
			.replaceAll('\u2028', String.raw`\L`)
			.replaceAll('\u2029', String.raw`\P`)
			.replaceAll(
				/[\u007F-\u009F]/gu,
				(char) => String.raw`\x${char.codePointAt(0)!.toString(16)}`
			);
	}

	const original = sourceTypes.get(item);

	// A substituted writer can change the indentation or folding even
	// when the requested block style matches the source.
	const substituted =
		item.format === COLLECTION_STRING ||
		(item.tag !== undefined && SOURCE_TAG.test(item.tag));
	const checkBlock = substituted && isBlockScalar(item);

	if ((original !== item.type || checkBlock) && sourceTypes.has(item)) {
		// Report comments and trailing line breaks only for the chosen style.
		const pending: Array<() => void> = [];
		const defer = (callback?: () => void) =>
			callback && (() => pending.push(callback));
		const candidate = write(
			item,
			ctx,
			defer(onComment),
			defer(onChompKeep)
		);

		if (readsBack(candidate, item, ctx)) {
			for (const notify of pending) {
				notify();
			}
			return candidate;
		}

		// If folding changed the value, try the literal block that quote
		// removal could otherwise introduce on the next pass.
		if (!checkBlock) {
			item.type = original;
		} else if (
			item.type === Scalar.BLOCK_FOLDED &&
			ctx.options.blockQuote !== 'folded'
		) {
			item.type = Scalar.BLOCK_LITERAL;
		} else {
			item.type = getInlineStyle(value, yaml11);
		}

		// Check the fallback too, including a key restored to block style.
		if (substituted && isBlockScalar(item)) {
			return writeScalar(
				write,
				sourceTypes,
				item,
				ctx,
				onComment,
				onChompKeep
			);
		}
	}

	return write(item, ctx, onComment, onChompKeep);
}

/**
 * Checks whether Prettier could change the scalar by parsing it as JSON.
 */
function isUnsafeJSON(scalar: string): boolean {
	return (
		(!/^["'>|]/.test(scalar) &&
			(scalar.trim() !== scalar || /-->|\/[*/]|<!--/.test(scalar))) ||
		(!scalar.startsWith('"') && scalar.includes('\\')) ||
		(NUMBER_PREFIX.test(scalar) && !STABLE_JSON_DECIMAL.test(scalar))
	);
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
	let source = text;

	// In either collection style, an implicit key needs a placeholder value.
	const expected = implicitKey ? [item.value, '_'] : [item.value];

	if (!indent) {
		// A comment on the block header makes `yaml` insert a blank line before
		// the document comment. A `|+` or `>+` block keeps that line.
		if (doc.comment && !doc.directives!.docEnd) {
			source += item.comment ? '\n\n#' : '\n#';
		}
	} else if (inFlow) {
		source = implicitKey ? `{ ${text}: _ }` : `[ ${text} ]`;
	} else {
		source = implicitKey ? `${text}: _` : `_: ${text}`;

		if (!implicitKey) {
			expected.unshift('_');
		}

		// Match the indentation where the writer places the mapping.
		if (indent.length > 2) {
			source = `_:\n${indent.slice(2)}${source}`;
			expected.unshift('_');
		}
	}

	// Include the document’s final line break in case the block scalar
	// preserves trailing line breaks.
	const document = parseDocument(`${source}\n`, READ_BACK_OPTIONS);
	let matches = document.errors.length === 0;

	visit(document, {
		Scalar(_key, node) {
			matches &&= node.value === expected.shift();
		},
	});

	return matches && expected.length === 0;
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
 * Places key comments before choosing collection styles. Returns whether a
 * `prettier-ignore` directive requires preserving the original stream.
 */
function prepareComments(
	document: ReturnType<typeof parseAllDocuments>[number]
): boolean {
	let hasIgnoreComment = hasPrettierIgnoreComment(document);

	visit(document, {
		Pair(_index, { key, value }) {
			// A block key loses its header when it becomes an implicit key.
			// Put the comment before the value. On the value’s header it can
			// make Prettier add a blank line to the value on each pass.
			if (
				!isScalar(key) ||
				!isBlockScalar(key) ||
				!key.comment ||
				!isScalar(value) ||
				(typeof value.value !== 'string' && !isBlockScalar(value))
			) {
				return;
			}

			if (value.commentBefore) {
				value.commentBefore = `${key.comment}\n${value.commentBefore}`;
			} else if (
				hasPrettierIgnoreComment({ commentBefore: key.comment })
			) {
				// Keep the marker inline. If a comment spans lines, the
				// writer can detach it from the value on the next pass.
				value.comment = value.comment
					? `${key.comment} #${value.comment.replaceAll(/\n+/gu, ' #')}`
					: key.comment;
			} else {
				value.commentBefore = key.comment;
			}

			key.comment = undefined;
		},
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
