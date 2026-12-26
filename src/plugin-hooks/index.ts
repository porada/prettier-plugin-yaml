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
		const selectedName = options.parser as string;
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

			const expected = currentParser.astFormat;

			if (parser.astFormat !== expected) {
				throw new TypeError(
					`[prettier-plugin-yaml] Unsupported AST format for the \`${selectedName}\` parser. Expected \`${expected}\`, received \`${parser.astFormat}\``
				);
			}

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
 * Adjusts the shared options in place before calling the earlier parser’s hook.
 * Restores the plugin list even if the hook throws.
 *
 * Each location function reverts unless the hook changes it or parsing
 * succeeds. Explicit overrides carry over between hooks.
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

	const { parser } = prior;
	const { locEnd, locStart, plugins } = options;
	const original = { locEnd, locStart };
	const delegated = {
		locEnd: prior.locEnd ?? parser.locEnd,
		locStart: prior.locStart ?? parser.locStart,
	};
	let parsed = false;

	prior.active = true;

	try {
		Object.assign(options, delegated);
		options.plugins = prior.plugins;

		const hook = parser[name];

		if (typeof hook === 'function') {
			if (name === 'preprocess') {
				return await Reflect.apply(hook, parser, [text, options]);
			}

			// Parsers can read options from the second or third argument.
			const result = await Reflect.apply(
				hook as ParseWithCompatibility,
				parser,
				[text, options, options]
			);

			parsed = true;

			return result;
		}
	} finally {
		prior.active = false;
		options.plugins = plugins;

		for (const key of ['locEnd', 'locStart'] as const) {
			if (options[key] !== delegated[key]) {
				prior[key] = options[key];
			} else if (!parsed) {
				options[key] = original[key];
			}
		}
	}

	return fallback();
}
