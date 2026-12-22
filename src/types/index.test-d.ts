import type {
	Parser,
	ParserOptions,
	Options as PrettierOptions,
} from 'prettier';
import type {
	ParserHookName,
	ParserInitializer,
	ParseWithCompatibility,
	PluginWithParsers,
	PreprocessState,
	ResolvedPriorParser,
} from './index.d.ts';
import { expectTypeOf, test } from 'vite-plus/test';

test('exposes valid types', () => {
	expectTypeOf<ParserHookName>().toEqualTypeOf<'parse' | 'preprocess'>();

	expectTypeOf<ParserInitializer>().toBeFunction();

	expectTypeOf<ParseWithCompatibility>().toBeFunction();

	expectTypeOf<PluginWithParsers>().toBeObject();
	expectTypeOf<PluginWithParsers>().toHaveProperty('parsers');

	expectTypeOf<PreprocessState>().toBeObject();
	expectTypeOf<PreprocessState>().toHaveProperty('preserveSourcePositions');

	expectTypeOf<ResolvedPriorParser>().toEqualTypeOf<{
		active: boolean;
		locEnd: Parser['locEnd'] | undefined;
		locStart: Parser['locStart'] | undefined;
		parser: Parser;
		plugins: ParserOptions['plugins'];
	}>();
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
