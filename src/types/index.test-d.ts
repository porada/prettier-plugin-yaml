import type { ParserOptions, Options as PrettierOptions } from 'prettier';
import type {
	ParserDelegation,
	ParserHookName,
	ParserInitializer,
	ParseWithCompatibility,
	PluginWithParsers,
	PreprocessState,
	ResolvedPriorParser,
} from './index.d.ts';
import { expectTypeOf, test } from 'vite-plus/test';

test('exposes valid types', () => {
	expectTypeOf<ParserDelegation>().toEqualTypeOf<{
		hook: ParserHookName;
		parserName: 'yaml';
		resolveNext: () => Promise<ResolvedPriorParser | undefined>;
	}>();

	expectTypeOf<ParserHookName>().toEqualTypeOf<'parse' | 'preprocess'>();

	expectTypeOf<ParserInitializer>().toBeFunction();

	expectTypeOf<ParseWithCompatibility>().toBeFunction();

	expectTypeOf<PluginWithParsers>().toBeObject();
	expectTypeOf<PluginWithParsers>().toHaveProperty('parsers');

	expectTypeOf<PreprocessState>().toBeObject();
	expectTypeOf<PreprocessState>().toHaveProperty('preserveSourcePositions');

	expectTypeOf<ResolvedPriorParser>().toBeObject();
	expectTypeOf<
		Pick<ResolvedPriorParser, 'delegation' | 'entryOptions'>
	>().toEqualTypeOf<{
		delegation: ParserDelegation;
		entryOptions: Pick<ParserOptions, 'locEnd' | 'locStart' | 'plugins'>;
	}>();
	expectTypeOf<ResolvedPriorParser>().toHaveProperty('lifecycleState');
	expectTypeOf<ResolvedPriorParser>().toHaveProperty('parser');
	expectTypeOf<ResolvedPriorParser>().toHaveProperty('plugins');
	expectTypeOf<ResolvedPriorParser>().toHaveProperty('shouldSkip');
});

test('extends Prettier’s `Options`', () => {
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('yamlBlockStyle')
		.toEqualTypeOf<'folded' | 'literal' | undefined>();
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('yamlCollectionStyle')
		.toEqualTypeOf<'block' | 'flow' | undefined>();
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('yamlQuoteKeys')
		.toEqualTypeOf<boolean | undefined>();
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('yamlQuoteKeysMatching')
		.toEqualTypeOf<string | undefined>();
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('yamlQuoteValues')
		.toEqualTypeOf<boolean | undefined>();
	expectTypeOf<PrettierOptions>()
		.toHaveProperty('yamlQuoteValuesMatching')
		.toEqualTypeOf<string | undefined>();
});
