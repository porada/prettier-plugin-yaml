import type { Parser, ParserOptions, Plugin } from 'prettier';
import type { ParseWithCompatibility, PluginOptions } from './types/index.d.ts';
import { parsers as prettierParsers } from 'prettier/plugins/yaml';
import {
	createPriorParserResolver,
	getParserDelegation,
	markParserAsOwn,
	withPriorParserOptions,
} from './plugin-hooks/index.ts';
import preprocessYAML, {
	createPreprocessState,
} from './preprocess-yaml/index.ts';

/**
 * Creates a parser that defers to the prior compatible parser before Prettier’s
 * native parser.
 */
function createParser(): Parser {
	async function parse(
		text: string,
		options: ParserOptions
	): Promise<unknown> {
		const prior = await resolvePriorParser(options, 'parse');

		if (
			!prior ||
			typeof prior.parser.parse !== 'function' ||
			prior.parser.parse === parse
		) {
			return prettierParsers.yaml.parse(text, options);
		}

		// Read `parse` again so a getter sees the prior parser’s location
		// functions. Older parsers expect options in the third argument.
		return withPriorParserOptions(options, prior, (settings) =>
			(prior.parser.parse as ParseWithCompatibility)(
				text,
				settings,
				settings
			)
		);
	}

	async function preprocess(
		text: string,
		options: ParserOptions
	): Promise<string> {
		const state = getParserDelegation(options, 'preprocess')
			? undefined
			: createPreprocessState(text, options);
		const prior = await resolvePriorParser(options, 'preprocess');
		const hook = prior?.parser.preprocess;

		const input =
			prior && typeof hook === 'function' && hook !== preprocess
				? await withPriorParserOptions(
						options,
						prior,
						(settings): Promise<string> | string =>
							hook.call(prior.parser, text, settings)
					)
				: text;

		return state ? preprocessYAML(input, options, state) : input;
	}

	const parser: Parser = {
		...prettierParsers.yaml,
		astFormat: 'yaml',
		parse,
		preprocess,
	};
	const resolvePriorParser = createPriorParserResolver(
		prettierParsers.yaml.astFormat,
		parser
	);

	return markParserAsOwn(parser);
}

export const parsers = {
	yaml: createParser(),
} satisfies NonNullable<Plugin['parsers']>;

export const options = {
	yamlBlockStyle: {
		category: 'YAML',
		description:
			'Set the block style for multi-line strings outside flow collections.',
		type: 'choice',
		choices: [
			{
				description: 'Use folded scalars.',
				value: 'folded',
			},
			{
				description: 'Use literal scalars.',
				value: 'literal',
			},
		],
	},
	yamlCollectionStyle: {
		category: 'YAML',
		description: 'Choose how to format maps and sequences.',
		type: 'choice',
		choices: [
			{
				description: 'Use indentation and dashes.',
				value: 'block',
			},
			{
				description: 'Use braces and brackets.',
				value: 'flow',
			},
		],
	},
	yamlQuoteKeys: {
		category: 'YAML',
		description:
			'Quote all scalar mapping keys. Removes unnecessary quotes when disabled.',
		type: 'boolean',
		default: false,
	},
	yamlQuoteKeysMatching: {
		category: 'YAML',
		description:
			'Quote scalar mapping keys that match a regular expression.',
		type: 'string',
	},
	yamlQuoteValues: {
		category: 'YAML',
		description:
			'Quote all string values. Removes unnecessary quotes when disabled.',
		type: 'boolean',
		default: false,
	},
	yamlQuoteValuesMatching: {
		category: 'YAML',
		description: 'Quote values that match a regular expression.',
		type: 'string',
	},
} satisfies NonNullable<Plugin['options']>;

export const defaultOptions = {
	useTabs: false,
} satisfies NonNullable<Plugin['defaultOptions']>;

export type { PluginOptions };
