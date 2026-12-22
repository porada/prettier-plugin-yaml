import type { Parser, ParserOptions } from 'prettier';
import type {
	ParserHookName,
	ParseWithCompatibility,
	PluginWithParsers,
	ResolvedPriorParser,
} from '../types/index.d.ts';

/**
 * Creates a resolver for the nearest earlier parser. Both hooks share the
 * result or error of a lazy initializer.
 */
export function createPriorParserResolver(
	currentParser: Parser
): (options: ParserOptions) => Promise<ResolvedPriorParser | undefined> {
	const cache = new WeakMap<
		ParserOptions,
		Promise<ResolvedPriorParser | undefined>
	>();

	async function findPriorParser(
		options: ParserOptions
	): Promise<ResolvedPriorParser | undefined> {
		const { plugins } = options;
		const selectedName =
			typeof options.parser === 'string' ? options.parser : 'yaml';
		let delegatedPlugins = plugins;

		for (let index = plugins.length - 1; index >= 0; index -= 1) {
			const parsers = (
				plugins[index] as Partial<PluginWithParsers> | undefined
			)?.parsers;

			if (!parsers || !Object.hasOwn(parsers, selectedName)) {
				continue;
			}

			const entry = parsers[selectedName];

			if (!entry) {
				continue;
			}

			const parser = typeof entry === 'function' ? await entry() : entry;

			if (parser === currentParser) {
				const currentPlugin = plugins[index];
				delegatedPlugins = plugins.filter(
					(plugin) => plugin !== currentPlugin
				);
				continue;
			}

			assertCompatibleParser(
				selectedName,
				parser,
				currentParser.astFormat
			);

			// Keep explicit overrides even when the caller copies the options.
			return {
				active: false,
				locEnd:
					options.locEnd === currentParser.locEnd
						? undefined
						: options.locEnd,
				locStart:
					options.locStart === currentParser.locStart
						? undefined
						: options.locStart,
				parser,
				plugins: delegatedPlugins,
			};
		}

		return undefined;
	}

	return async (options) => {
		let prior = cache.get(options);

		if (!prior) {
			prior = findPriorParser(options);
			cache.set(options, prior);
		}

		return prior;
	};
}

/**
 * Throws when a parser’s AST format is incompatible with this plugin.
 */
function assertCompatibleParser(
	name: string,
	parser: Parser,
	expectedAstFormat: string
): void {
	if (parser.astFormat !== expectedAstFormat) {
		throw new TypeError(
			`[prettier-plugin-yaml] Unsupported AST format for the \`${name}\` parser. Expected \`${expectedAstFormat}\`, received \`${parser.astFormat}\``
		);
	}
}

/**
 * Calls the earlier parser’s hook with its own options. Preserves explicit
 * location overrides across hooks and uses the successful parser’s location
 * functions for its AST.
 */
export async function callPriorParser(
	name: ParserHookName,
	text: string,
	options: ParserOptions,
	prior: ResolvedPriorParser | undefined,
	nativeParser: Parser
): Promise<unknown> {
	const fallback = (): unknown =>
		name === 'parse' ? nativeParser.parse(text, options) : undefined;

	if (!prior) {
		return fallback();
	}

	if (prior.active) {
		throw new TypeError(
			'[prettier-plugin-yaml] Recursive parser delegation'
		);
	}

	const { locEnd, locStart, plugins } = options;
	const delegatedLocEnd = prior.locEnd ?? prior.parser.locEnd;
	const delegatedLocStart = prior.locStart ?? prior.parser.locStart;
	let parsed = false;

	prior.active = true;

	try {
		options.locEnd = delegatedLocEnd;
		options.locStart = delegatedLocStart;
		options.plugins = prior.plugins;

		const hook = prior.parser[name];

		if (typeof hook === 'function') {
			if (name === 'preprocess') {
				return await Reflect.apply(hook, prior.parser, [text, options]);
			}

			// Parsers can read options from the second or third argument.
			const result = await Reflect.apply(
				hook as ParseWithCompatibility,
				prior.parser,
				[text, options, options]
			);
			parsed = true;
			return result;
		}
	} finally {
		prior.active = false;
		options.plugins = plugins;

		if (options.locEnd !== delegatedLocEnd) {
			prior.locEnd = options.locEnd;
		} else if (!parsed) {
			options.locEnd = locEnd;
		}

		if (options.locStart !== delegatedLocStart) {
			prior.locStart = options.locStart;
		} else if (!parsed) {
			options.locStart = locStart;
		}
	}

	return fallback();
}
