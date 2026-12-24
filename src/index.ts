import type {
	ChoiceSupportOption,
	Parser,
	ParserOptions,
	Plugin,
} from 'prettier';
import type { PluginOptions } from './types/index.d.ts';
import { parsers as prettierParsers } from 'prettier/plugins/yaml';
import {
	callPriorParser,
	createPriorParserResolver,
} from './plugin-hooks/index.ts';
import preprocessYAML, {
	createPreprocessState,
} from './preprocess-yaml/index.ts';

/**
 * Creates a parser that delegates to the nearest earlier parser or, if none
 * exists, to Prettier’s native parser. It rejects incompatible AST formats.
 */
function createParser(): Parser {
	async function parse(
		text: string,
		options: ParserOptions
	): Promise<unknown> {
		const prior = await resolvePriorParser(options);

		return callPriorParser(
			'parse',
			text,
			options,
			prior,
			prettierParsers.yaml
		);
	}

	async function preprocess(
		text: string,
		options: ParserOptions
	): Promise<string> {
		const state = createPreprocessState(text, options);
		const prior = await resolvePriorParser(options);
		const input = await callPriorParser(
			'preprocess',
			text,
			options,
			prior,
			prettierParsers.yaml
		);

		return preprocessYAML((input ?? text) as string, options, state);
	}

	// Distinct defaults let the resolver tell when an earlier parser explicitly
	// chose the native location functions.
	const parser = {
		...prettierParsers.yaml,
		locEnd: prettierParsers.yaml.locEnd.bind(prettierParsers.yaml),
		locStart: prettierParsers.yaml.locStart.bind(prettierParsers.yaml),
		parse,
		preprocess,
	};
	const resolvePriorParser = createPriorParserResolver(parser);

	return parser;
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
	} satisfies ChoiceSupportOption<
		NonNullable<PluginOptions['yamlBlockStyle']>
	>,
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
	} satisfies ChoiceSupportOption<
		NonNullable<PluginOptions['yamlCollectionStyle']>
	>,
	yamlQuoteKeys: {
		category: 'YAML',
		description:
			'Quote scalar mapping keys. Removes unnecessary quotes when disabled.',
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
