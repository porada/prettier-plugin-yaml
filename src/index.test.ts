import type { Doc, Parser, Plugin, SupportOption } from 'prettier';
import type { PluginOptions } from './index.ts';
import { format, formatWithCursor } from 'prettier';
import { builders } from 'prettier/doc';
import * as prettierPluginYAML from 'prettier/plugins/yaml';
import { format as standaloneFormat } from 'prettier/standalone';
import { expect, expectTypeOf, onTestFinished, test, vi } from 'vite-plus/test';
import { parseAllDocuments, YAMLParseError } from 'yaml';
import * as pluginYAML from './index.ts';

test('exposes correct public API', () => {
	expectTypeOf(pluginYAML).toExtend<Plugin>();

	expect(pluginYAML).toHaveProperty('options');
	expect(pluginYAML).toHaveProperty('parsers');

	expect(pluginYAML.parsers).toHaveProperty('yaml');

	expectTypeOf(pluginYAML.parsers.yaml).toExtend<Parser>();

	function checkOption(key: keyof PluginOptions) {
		expect(pluginYAML.options).toHaveProperty(key);

		expectTypeOf(pluginYAML.options[key]).toExtend<SupportOption>();
	}

	checkOption('yamlBlockStyle');
	checkOption('yamlCollectionStyle');
	checkOption('yamlQuoteKeys');
	checkOption('yamlQuoteKeysMatching');
	checkOption('yamlQuoteValues');
	checkOption('yamlQuoteValuesMatching');

	expectTypeOf(pluginYAML.options.yamlBlockStyle.choices)
		.items.toHaveProperty('value')
		.toEqualTypeOf<NonNullable<PluginOptions['yamlBlockStyle']>>();
	expectTypeOf(pluginYAML.options.yamlCollectionStyle.choices)
		.items.toHaveProperty('value')
		.toEqualTypeOf<NonNullable<PluginOptions['yamlCollectionStyle']>>();

	expectTypeOf<PluginOptions>().toEqualTypeOf<{
		yamlBlockStyle?: 'folded' | 'literal' | undefined;
		yamlCollectionStyle?: 'block' | 'flow' | undefined;
		yamlQuoteKeys?: boolean | undefined;
		yamlQuoteKeysMatching?: string | undefined;
		yamlQuoteValues?: boolean | undefined;
		yamlQuoteValuesMatching?: string | undefined;
	}>();
});

const TEST_YAML = `
version: 2

description: >-
  You can use Dependabot to keep the packages you use updated to the latest versions.

updates:
  - package-ecosystem: github-actions
    directory: '/'
    schedule:
      { interval: 'weekly', time: '12:00' }

  - package-ecosystem: npm
    directory: "/"
    schedule:
      interval: "daily"
    versioning-strategy: "increase"
    cooldown:
      default-days: 1
    ignore:
      - dependency-name: |-
          @standard-config/prettier

values:
  0: true
  1: false
  2: null
`;

const RANGE_YAML = 'first: [foo,bar]\nsecond: [baz,qux]\n';

async function getSyntaxError(promise: Promise<unknown>): Promise<SyntaxError> {
	try {
		await promise;
	} catch (error) {
		if (error instanceof SyntaxError) {
			return error;
		}

		throw error;
	}

	throw new TypeError('Expected a `SyntaxError`');
}

function parseYAML(text: string): unknown[] {
	const documents = parseAllDocuments(text);
	const errors =
		'empty' in documents
			? documents.errors
			: documents.flatMap((document) => document.errors);

	expect(errors).toStrictEqual([]);

	return documents.map((document) => document.toJS({ mapAsMap: true }));
}

function spyOnWarnings() {
	const warn = vi.spyOn(console, 'warn').mockReturnValue(undefined);
	onTestFinished(() => {
		warn.mockRestore();
	});
	return warn;
}

test('formats YAML', async () => {
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
	};

	const output = await format(TEST_YAML, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `bracketSpacing`', async () => {
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		bracketSpacing: false,
	};

	const output = await format(TEST_YAML, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `checkIgnorePragma`', async () => {
	const input = '# @noformat\nfoo: [bar,baz]\n';
	const options = {
		checkIgnorePragma: true,
		parser: 'yaml' as const,
		plugins: [pluginYAML],
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"# @noformat
		foo: [bar,baz]
		"
	`);
});

test('respects `cursorOffset`', async () => {
	const input = `foo:
  - bar
  - baz
`;
	const cursorOffset = input.indexOf('baz') + 1;

	const expectedResult = await formatWithCursor(input, {
		cursorOffset,
		parser: 'yaml',
	});
	const result = await formatWithCursor(input, {
		cursorOffset,
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlCollectionStyle: 'flow',
	});

	expect(result).toStrictEqual(expectedResult);
});

test('respects `embeddedLanguageFormatting`', async () => {
	const input = `\`\`\`yaml
foo: [bar,baz]
\`\`\`
`;

	const options = {
		auto: {
			embeddedLanguageFormatting: 'auto' as const,
			parser: 'markdown' as const,
			plugins: [pluginYAML],
			yamlQuoteValues: true,
		},
		off: {
			embeddedLanguageFormatting: 'off' as const,
			parser: 'markdown' as const,
			plugins: [pluginYAML],
			yamlQuoteValues: true,
		},
	};

	const outputs = {
		auto: await format(input, options.auto),
		off: await format(input, options.off),
	};

	expect(outputs).toMatchInlineSnapshot(`
		{
		  "auto": "\`\`\`yaml
		foo: ["bar", "baz"]
		\`\`\`
		",
		  "off": "\`\`\`yaml
		foo: [bar,baz]
		\`\`\`
		",
		}
	`);
	await expect(format(outputs.auto, options.auto)).resolves.toBe(
		outputs.auto
	);
});

test('respects `endOfLine`', async () => {
	const options = {
		endOfLine: 'crlf' as const,
		parser: 'yaml' as const,
		plugins: [pluginYAML],
	};

	const output = await format('foo: bar\nbaz: qux\n', options);

	expect(output).toBe('foo: bar\r\nbaz: qux\r\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `insertPragma`', async () => {
	const input = 'foo: [bar,baz]\n';
	const options = {
		insertPragma: true,
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		yamlQuoteValues: true,
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"# @format

		foo: ["bar", "baz"]
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `printWidth`', async () => {
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		printWidth: 12,
	};

	const output = await format('foo: [bar, baz, qux, quux]\n', options);

	expect(output).toMatchInlineSnapshot(`
		"foo:
		  [
		    bar,
		    baz,
		    qux,
		    quux,
		  ]
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `proseWrap`', async () => {
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		proseWrap: 'always' as const,
	};

	const output = await format(TEST_YAML, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	[0, RANGE_YAML.indexOf('second')],
	[RANGE_YAML.indexOf('second'), RANGE_YAML.length],
])('respects `rangeStart` and `rangeEnd`', async (rangeStart, rangeEnd) => {
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		rangeEnd,
		rangeStart,
		yamlQuoteValues: true,
	};

	const expectedOutput = await format(RANGE_YAML, {
		parser: 'yaml',
		rangeEnd,
		rangeStart,
	});
	const output = await format(RANGE_YAML, options);

	expect(output).toBe(expectedOutput);
});

test.each([
	{ insertPragma: false, pragma: '@format' },
	{ insertPragma: true, pragma: '@prettier' },
])(
	'respects a partial range after an existing `$pragma` pragma',
	async ({ insertPragma, pragma }) => {
		const input = `# ${pragma}\n\nfoo: [bar,baz]\nqux: ["quux"]\n`;
		const options = {
			insertPragma,
			parser: 'yaml' as const,
			rangeEnd: input.length - '# @format\n\n'.length,
			yamlQuoteValues: true,
		};

		const expectedOutput = await format(input, options);
		const output = await format(input, {
			...options,
			plugins: [pluginYAML],
		});

		expect(output).toBe(expectedOutput);
	}
);

test('respects `requirePragma`', async () => {
	const input = '# @format\nfoo: [bar,baz]\n';
	const unformattedInput = 'foo: [bar,baz]\n';
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		requirePragma: true,
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"# @format
		foo: [bar, baz]
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
	await expect(format(unformattedInput, options)).resolves.toBe(
		unformattedInput
	);
});

test('respects `singleQuote`', async () => {
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		singleQuote: true,
	};

	const output = await format('foo: "bar: baz"\n', options);

	expect(output).toMatchInlineSnapshot(`
		"foo: 'bar: baz'
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `tabWidth`', async () => {
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		tabWidth: 4,
	};

	const output = await format(TEST_YAML, options);

	expect(output).toMatchSnapshot();
	await expect(format(output, options)).resolves.toBe(output);
});

test('respects `trailingComma`', async () => {
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		printWidth: 20,
		trailingComma: 'none' as const,
	};

	const output = await format(
		'{ foo: [bar, baz], qux: { quux: corge } }\n',
		options
	);

	expect(output).toMatchInlineSnapshot(`
		"{
		  foo: [bar, baz],
		  qux:
		    { quux: corge }
		}
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('indents YAML with spaces even when `useTabs` is enabled', async () => {
	const output = await format('foo:\n  bar:\n    baz: qux\n', {
		parser: 'yaml',
		plugins: [pluginYAML],
		useTabs: true,
	});

	expect(output).toMatchInlineSnapshot(`
		"foo:
		  bar:
		    baz: qux
		"
	`);
});

test('supports `yamlBlockStyle`', async () => {
	const options = {
		folded: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlBlockStyle: 'folded' as const,
		},
		literal: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlBlockStyle: 'literal' as const,
		},
	};

	const outputs = {
		folded: await format(TEST_YAML, options.folded),
		literal: await format(TEST_YAML, options.literal),
	};

	expect(outputs).toMatchSnapshot();
	await expect(format(outputs.folded, options.folded)).resolves.toBe(
		outputs.folded
	);
	await expect(format(outputs.literal, options.literal)).resolves.toBe(
		outputs.literal
	);
});

test('supports `yamlCollectionStyle`', async () => {
	const options = {
		block: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlCollectionStyle: 'block' as const,
		},
		flow: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			bracketSpacing: true,
			yamlCollectionStyle: 'flow' as const,
		},
		flowWithoutBracketSpacing: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			bracketSpacing: false,
			yamlCollectionStyle: 'flow' as const,
		},
	};

	const outputs = {
		block: await format(TEST_YAML, options.block),
		flow: await format(TEST_YAML, options.flow),
		flowWithoutBracketSpacing: await format(
			TEST_YAML,
			options.flowWithoutBracketSpacing
		),
	};

	expect(outputs).toMatchSnapshot();
	await expect(format(outputs.block, options.block)).resolves.toBe(
		outputs.block
	);
	await expect(format(outputs.flow, options.flow)).resolves.toBe(
		outputs.flow
	);
	await expect(
		format(
			outputs.flowWithoutBracketSpacing,
			options.flowWithoutBracketSpacing
		)
	).resolves.toBe(outputs.flowWithoutBracketSpacing);
});

test('supports `yamlQuoteKeys`', async () => {
	const options = {
		default: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteKeys: true,
		},
		singleQuote: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			singleQuote: true,
			yamlQuoteKeys: true,
		},
		yamlCollectionStyle: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlCollectionStyle: 'flow' as const,
			yamlQuoteKeys: true,
		},
	};

	const outputs = {
		default: await format(TEST_YAML, options.default),
		singleQuote: await format(TEST_YAML, options.singleQuote),
		yamlCollectionStyle: await format(
			TEST_YAML,
			options.yamlCollectionStyle
		),
	};

	expect(outputs).toMatchSnapshot();
	await expect(format(outputs.default, options.default)).resolves.toBe(
		outputs.default
	);
	await expect(
		format(outputs.singleQuote, options.singleQuote)
	).resolves.toBe(outputs.singleQuote);
	await expect(
		format(outputs.yamlCollectionStyle, options.yamlCollectionStyle)
	).resolves.toBe(outputs.yamlCollectionStyle);
});

test('supports `yamlQuoteKeysMatching`', async () => {
	const options = {
		hyphen: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteKeysMatching: '-',
		},
		yamlQuoteKeys: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteKeys: true,
			yamlQuoteKeysMatching: '^\\d+$',
		},
	};

	const outputs = {
		hyphen: await format(TEST_YAML, options.hyphen),
		yamlQuoteKeys: await format(TEST_YAML, options.yamlQuoteKeys),
	};

	expect(outputs).toMatchSnapshot();
	await expect(format(outputs.hyphen, options.hyphen)).resolves.toBe(
		outputs.hyphen
	);
	await expect(
		format(outputs.yamlQuoteKeys, options.yamlQuoteKeys)
	).resolves.toBe(outputs.yamlQuoteKeys);
});

test('supports `yamlQuoteValues`', async () => {
	const options = {
		default: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteValues: true,
		},
		singleQuote: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			singleQuote: true,
			yamlQuoteValues: true,
		},
		singleQuoteAndYamlQuoteKeys: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			singleQuote: true,
			yamlQuoteKeys: true,
			yamlQuoteValues: true,
		},
		yamlCollectionStyle: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlCollectionStyle: 'flow' as const,
			yamlQuoteValues: true,
		},
	};

	const outputs = {
		default: await format(TEST_YAML, options.default),
		singleQuote: await format(TEST_YAML, options.singleQuote),
		singleQuoteAndYamlQuoteKeys: await format(
			TEST_YAML,
			options.singleQuoteAndYamlQuoteKeys
		),
		yamlCollectionStyle: await format(
			TEST_YAML,
			options.yamlCollectionStyle
		),
	};

	expect(outputs).toMatchSnapshot();
	await expect(format(outputs.default, options.default)).resolves.toBe(
		outputs.default
	);
	await expect(
		format(outputs.singleQuote, options.singleQuote)
	).resolves.toBe(outputs.singleQuote);
	await expect(
		format(
			outputs.singleQuoteAndYamlQuoteKeys,
			options.singleQuoteAndYamlQuoteKeys
		)
	).resolves.toBe(outputs.singleQuoteAndYamlQuoteKeys);
	await expect(
		format(outputs.yamlCollectionStyle, options.yamlCollectionStyle)
	).resolves.toBe(outputs.yamlCollectionStyle);
});

test('supports `yamlQuoteValuesMatching`', async () => {
	const options = {
		numeric: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteValuesMatching: '^\\d+(:\\d+)?$',
		},
		whitespaceOrSlash: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteValuesMatching: '[\\s/]',
		},
		yamlQuoteValues: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteValues: true,
			yamlQuoteValuesMatching: '^(\\d+|true|false|null)$',
		},
	};

	const outputs = {
		numeric: await format(TEST_YAML, options.numeric),
		whitespaceOrSlash: await format(TEST_YAML, options.whitespaceOrSlash),
		yamlQuoteValues: await format(TEST_YAML, options.yamlQuoteValues),
	};

	expect(outputs).toMatchSnapshot();
	await expect(format(outputs.numeric, options.numeric)).resolves.toBe(
		outputs.numeric
	);
	await expect(
		format(outputs.whitespaceOrSlash, options.whitespaceOrSlash)
	).resolves.toBe(outputs.whitespaceOrSlash);
	await expect(
		format(outputs.yamlQuoteValues, options.yamlQuoteValues)
	).resolves.toBe(outputs.yamlQuoteValues);
});

test.each([
	{
		context: 'an explicit key’s anchor and a hexadecimal value in YAML 1.1',
		input: '%YAML 1.1\n---\nfoo:\n  ? &bar\n  : 0x0F\nqux: *bar\n',
		output: '%YAML 1.1\n---\nfoo:\n  &bar null: 0x0F\nqux: *bar\n',
		style: undefined,
	},
	{
		context: 'an empty key’s anchor',
		input: 'foo: { &bar : baz }\nqux: *bar\n',
		output: 'foo:\n  &bar null: baz\nqux: *bar\n',
		style: 'block',
	},
	{
		context: 'an empty key’s tag',
		input: 'foo: { !!null : bar }\n',
		output: 'foo:\n  !!null null: bar\n',
		style: 'block',
	},
	{
		context: 'the `!!null` tag on a quoted empty key',
		input: 'foo: { !!null "" : bar }\n',
		output: 'foo:\n  !!null null: bar\n',
		style: 'block',
	},
	{
		context: 'an empty `!!binary` key and its alias in YAML 1.1',
		input: '%YAML 1.1\n---\nfoo: { &bar !!binary : baz }\nqux: *bar\n',
		output: '%YAML 1.1\n---\nfoo:\n  &bar !!binary "": baz\nqux: *bar\n',
		style: 'block',
	},
	{
		context: 'an empty `!!binary` key beside a trailing comment',
		input: 'foo: { !!binary : bar } # Comment\n',
		output: 'foo:\n  !!binary "": bar\n  # Comment\n',
		style: 'flow',
	},
	{
		context: 'a non-empty `!!binary` key',
		input: 'foo: { !!binary Zm9v: bar }\n',
		output: 'foo:\n  !!binary Zm9v: bar\n',
		style: 'block',
	},
	{
		context: 'an anchor beside a trailing comment',
		input: 'foo: { &bar : baz } # Comment\nqux: *bar\n',
		output: 'foo:\n  &bar null: baz\n  # Comment\nqux: *bar\n',
		style: 'flow',
	},
	{
		context: 'an empty key in flow style',
		input: 'foo: { &bar : baz }\nqux: *bar\n',
		output: '{ foo: { &bar : baz }, qux: *bar }\n',
		style: 'flow',
	},
	{
		context: 'an anchored `~` key',
		input: 'foo: { &bar ~: baz }\n',
		output: 'foo:\n  &bar ~: baz\n',
		style: 'block',
	},
	{
		context: 'an empty key at the root',
		input: '{ &foo : bar, baz: *foo }\n',
		output: '&foo : bar\nbaz: *foo\n',
		style: 'block',
	},
	{
		context: 'an empty key in a sequence item',
		input: '- { &foo : bar }\n- *foo\n',
		output: '- &foo : bar\n- *foo\n',
		style: 'block',
	},
	{
		context: 'an empty key after another entry',
		input: 'foo: { bar: baz, &qux : quux }\n',
		output: 'foo:\n  bar: baz\n  &qux : quux\n',
		style: 'block',
	},
	{
		context: 'a YAML 1.1 anchored pair key and its alias',
		input: '%YAML 1.1\n---\n!!pairs\n- &key foo: *key\n',
		style: 'flow',
		output: '%YAML 1.1\n---\n!!pairs\n- &key foo: *key\n',
	},
	{
		context: 'a YAML 1.1 tagged key in an ordered map',
		input: '%YAML 1.1\n---\n!!omap\n- !!str foo: bar\n',
		style: 'flow',
		output: '%YAML 1.1\n---\n!!omap\n- !!str foo: bar\n',
	},
	{
		context: 'flow style for YAML 1.1 `!!pairs` with a tab in a string key',
		input: '%YAML 1.1\n---\n!!pairs [ "foo\tbar": baz ]\n',
		style: 'flow',
		output: '%YAML 1.1\n---\n!!pairs ["foo\\tbar": baz]\n',
	},
	{
		context:
			'flow style for YAML 1.1 `!!omap` with a tab-free timestamp key',
		input: '%YAML 1.1\n---\n!!omap [ 2001-12-14: foo ]\n',
		style: 'flow',
		output: '%YAML 1.1\n---\n!!omap [2001-12-14: foo]\n',
	},
	{
		context:
			'a tab in a YAML 1.1 timestamp key when `!!omap` switches to block style',
		input: '%YAML 1.1\n---\n!!omap [ 2001-12-14\t21:59:43: foo ]\n',
		style: 'flow',
		output: '%YAML 1.1\n---\n!!omap\n- !!timestamp "2001-12-14\\t21:59:43": foo\n',
	},
	{
		context: 'flow style in a pair value before a root ignore marker',
		input: '%YAML 1.1\n---\n!!pairs [{ &key foo: bar }, { baz: { qux: quux } }] # prettier-ignore\n',
		style: 'flow',
		output: '%YAML 1.1\n---\n!!pairs\n- &key foo: bar\n- baz: { qux: quux }\n# prettier-ignore\n',
	},
	{
		context: 'flow style with an anchored YAML 1.1 pair value',
		input: '%YAML 1.1\n---\n!!pairs\n- foo: &value bar\n',
		style: 'flow',
		output: '%YAML 1.1\n---\n!!pairs [foo: &value bar]\n',
	},
	{
		context: 'flow style with an anchored YAML 1.2 pair key',
		input: '!!pairs\n- &key foo: *key\n',
		style: 'flow',
		output: '!!pairs [&key foo: *key]\n',
	},
	{
		context: 'an anchored key when converting its sequence to block style',
		input: '&key foo: [1, 2]\n',
		style: 'block',
		output: '&key foo:\n  - 1\n  - 2\n',
	},
	{
		context: 'an empty key in `!!pairs`',
		input: '!!pairs [ &foo : bar ]\n',
		output: '!!pairs\n- &foo : bar\n',
		style: 'block',
	},
	{
		context: 'an empty key after a bare key with a comment',
		input: '{ foo, # Comment\n  : bar }\n',
		output: '? foo # Comment\nnull: bar\n',
		style: 'block',
	},
	{
		context: 'an empty key in a nested mapping forced into block style',
		input: 'foo: { bar: 1, baz, # Comment\n  : qux }\n',
		output: 'foo:\n  bar: 1\n  ? baz # Comment\n  null: qux\n',
		style: 'flow',
	},
	{
		context: 'an empty key in a separate `!!pairs` item',
		input: '!!pairs [ ? foo, # Comment\n  : bar ]\n',
		output: '!!pairs\n- ? foo # Comment\n- : bar\n',
		style: 'block',
	},
	{
		context: 'an empty key after a bare alias',
		input: '{ foo: &bar baz, *bar , : qux }\n',
		output: 'foo: &bar baz\n*bar :\nnull: qux\n',
		style: 'block',
	},
	{
		context: 'an empty key after an alias with an empty value',
		input: '{ foo: &bar baz, *bar : , : qux }\n',
		output: 'foo: &bar baz\n*bar :\nnull: qux\n',
		style: 'block',
	},
	{
		context: 'an empty key after an alias with an empty `!!null` value',
		input: 'foo: { bar: &baz qux, *baz : !!null , : 1 } # Comment\n',
		output: 'foo:\n  bar: &baz qux\n  *baz : !!null\n  null: 1\n  # Comment\n',
		style: 'flow',
	},
	{
		context: 'an empty key after an alias with an empty `!!binary` value',
		input: '{ foo: &bar baz, *bar : !!binary , : qux }\n',
		output: 'foo: &bar baz\n*bar : !!binary\nnull: qux\n',
		style: 'block',
	},
	{
		context:
			'an empty key after an alias with a quoted empty `!!binary` value',
		input: '{ foo: &bar baz, *bar : !!binary "", : qux }\n',
		output: 'foo: &bar baz\n*bar : !!binary ""\nnull: qux\n',
		style: 'block',
	},
	{
		context: 'an empty key after an alias with an anchored empty value',
		input: '{ foo: &bar baz, *bar : &qux , : 1 }\n',
		output: 'foo: &bar baz\n*bar : &qux\nnull: 1\n',
		style: 'block',
	},
	{
		context: 'an empty key after an alias with an empty string value',
		input: '{ foo: &bar baz, *bar : "", : qux }\n',
		output: 'foo: &bar baz\n*bar : ""\n: qux\n',
		style: 'block',
	},
	{
		context: 'an empty key after a bare key in flow style',
		input: '{ foo, # Comment\n  : bar }\n',
		output: '{\n  foo, # Comment\n  : bar,\n}\n',
		style: undefined,
	},
	{
		context: 'a `~` key after a bare key with a comment',
		input: '{ foo, # Comment\n  ~: bar }\n',
		output: '? foo # Comment\n~: bar\n',
		style: 'block',
	},
	{
		context: 'an empty key after a bare key without a comment',
		input: '{ foo, : bar }\n',
		output: 'foo: null\n: bar\n',
		style: 'block',
	},
	{
		context: 'an anchored empty key after a bare key with a comment',
		input: '{ foo, # Comment\n  &bar : baz }\n',
		output: '? foo # Comment\n&bar : baz\n',
		style: 'block',
	},
	{
		context: 'a tagged empty key after a bare key with a comment',
		input: '{ foo, # Comment\n  !!null : bar }\n',
		output: '? foo # Comment\n!!null : bar\n',
		style: 'block',
	},
	{
		context: 'an empty string key after a bare key with a comment',
		input: '{ foo, # Comment\n  "": bar }\n',
		output: '? foo # Comment\n"": bar\n',
		style: 'block',
	},
	{
		context: 'an empty key without an anchor or tag',
		input: 'foo: { : bar }\n',
		output: 'foo:\n  : bar\n',
		style: 'block',
	},
] as const)(
	'preserves $context',
	async ({ input, output: expectedOutput, style }) => {
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlCollectionStyle: style,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('quotes numeric and string members of a `!!set` with `yamlQuoteKeys`', async () => {
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlQuoteKeys: true,
	};
	const output = await format('!!set {1, foo}\n', options);

	expect(output).toBe('!!set { "1", "foo" }\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test('keeps anchored mapping values, set members, and sequence items empty', async () => {
	const mapping = 'foo: &bar\n';
	const set = 'foo: !!set\n  ? &bar\n  ? baz\nqux: *bar\n';
	const sequence = '[&foo , bar]\n';
	const options = { parser: 'yaml', plugins: [pluginYAML] };

	await expect(format(mapping, options)).resolves.toBe(mapping);
	await expect(format(set, options)).resolves.toBe(set);
	await expect(format(sequence, options)).resolves.toBe(sequence);
});

test.each([
	{
		input: 'foo: # Comment\nbar:\n  -\n  - baz\n',
		output: 'foo: # Comment\nbar: [null, baz]\n',
	},
	{
		input: 'foo:\n  - bar # Comment\n  - baz\nqux:\n  - foo\n  - bar\n',
		output: 'foo:\n  - bar # Comment\n  - baz\nqux: [foo, bar]\n',
	},
	{
		input: 'foo:\n  bar: baz\n  # Comment\nqux:\n  - foo\n',
		output: 'foo:\n  bar: baz\n  # Comment\nqux: [foo]\n',
	},
	{
		input: '{ foo: bar, # Comment\n baz: qux }\n',
		output: 'foo: bar # Comment\nbaz: qux\n',
	},
	{
		input: 'foo: [bar, baz] # Comment\n',
		output: 'foo:\n  - bar\n  - baz\n  # Comment\n',
	},
	{
		input: 'foo:\n  ? bar # Comment\n',
		output: 'foo:\n  ? bar # Comment\n',
	},
	{
		input: '? foo # Comment 1\n# Comment 2\n? bar\n',
		output: 'foo:\n  null\n  # Comment 1\n  # Comment 2\n\nbar: null\n',
	},
	{
		input: '!!pairs\n- # Comment 1\n  # Comment 2\n',
		output: '!!pairs\n- : null\n    # Comment 1\n    # Comment 2\n',
	},
	{
		input: '!!set\n? foo # Comment 1\n# Comment 2\n? bar\n',
		output: '!!set\n? foo\n  # Comment 1\n  # Comment 2\n? bar\n',
	},
	{
		input: '? foo # Comment 1\n? bar\nbaz: 1 # Comment 2\n',
		output: '? foo # Comment 1\nbar: null\nbaz: 1 # Comment 2\n',
	},
	{
		input: 'foo: !!set\n  ? bar\n  # Comment\n',
		output: 'foo: !!set\n  ? bar # Comment\n',
	},
	{
		input: 'foo: &bar "baz"\nqux: *bar # Comment\n',
		output: 'foo: &bar baz\nqux: *bar # Comment\n',
	},
	{ input: '- !!null # Comment\n', output: '- !!null  # Comment\n' },
	{
		input: '- &foo # Comment\n- *foo\n',
		output: '- &foo  # Comment\n- *foo\n',
	},
])(
	'uses block style for collections with trailing comments on entries',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlCollectionStyle: 'flow' as const,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: '# Comment\nfoo: bar\n',
		output: '{\n  # Comment\n  foo: bar,\n}\n',
	},
	{ input: '[foo,bar] # Comment\n', output: '[foo, bar] # Comment\n' },
])(
	'uses flow style when comments precede entries or follow the root',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlCollectionStyle: 'flow' as const,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('preserves comments on a bare key when the second pass adds `null`', async () => {
	const input = '{ foo, # Comment 1\n  # Comment 2\n  bar: 1 }\n';
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlCollectionStyle: 'flow' as const,
	};

	const output = await format(input, options);
	const second = await format(output, options);

	expect(output).toBe('? foo # Comment 1\n# Comment 2\nbar: 1\n');
	expect(second).toBe(
		'foo:\n  null\n  # Comment 1\n  # Comment 2\n\nbar: 1\n'
	);
	await expect(format(second, options)).resolves.toBe(second);
	expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	expect(parseYAML(second)).toStrictEqual(parseYAML(input));
});

test.each(['always', 'never', 'preserve'] as const)(
	'keeps the colon outside a bare key’s comment with `proseWrap` set to `%s`',
	async (proseWrap) => {
		const input =
			'? foo # Comment 1\n# Comment 2\nbar:\n  - baz # Comment 3\n';
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			proseWrap,
			yamlCollectionStyle: 'flow' as const,
		};

		const output = await format(input, options);

		expect(output).toBe(
			'foo:\n  null\n  # Comment 1\n  # Comment 2\n\nbar:\n  - baz # Comment 3\n'
		);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: '? foo # Comment\n? bar\n',
		output: 'foo: "null" # Comment\nbar: "null"\n',
	},
	{
		input: '!!set\n? foo # Comment\n? bar\n',
		output: '!!set\n? foo # Comment\n? bar\n',
	},
])(
	'uses block style for commented keys and quotes `null` only outside `!!set`',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlCollectionStyle: 'flow' as const,
			yamlQuoteValuesMatching: '^null$',
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('applies `yamlBlockStyle` when a trailing comment prevents flow style', async () => {
	const input = 'foo: "bar\\nbaz"\nqux: # Comment\n';
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlBlockStyle: 'literal' as const,
		yamlCollectionStyle: 'flow' as const,
	};

	const output = await format(input, options);

	expect(output).toBe('foo: |-\n  bar\n  baz\nqux: # Comment\n');
	await expect(format(output, options)).resolves.toBe(output);
	expect(parseYAML(output)).toStrictEqual(parseYAML(input));
});

test.each([
	{ input: '-\n', output: '[null]\n' },
	{ input: '-\n- foo\n', output: '[null, foo]\n' },
	{ input: '- foo\n-\n- bar\n', output: '[foo, null, bar]\n' },
	{ input: 'foo:\n  - bar\n  -\n', output: '{ foo: [bar, null] }\n' },
	{ input: '- &foo\n- *foo\n', output: '[&foo null, *foo]\n' },
	{
		input: '- ~\n- Null\n- ""\n- foo:\n-\n',
		output: '[~, Null, "", { foo }, null]\n',
	},
])(
	'writes empty sequence items as `null` in flow style',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlCollectionStyle: 'flow' as const,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		context: 'empty sequence items',
		input: '-\n- foo\n',
		output: '["null", foo]\n',
	},
	{
		context: 'omitted values in `!!omap`',
		input: '!!omap\n- foo\n- bar\n',
		output: '!!omap [foo: "null", bar: "null"]\n',
	},
])(
	'quotes `null` for $context in flow style',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlCollectionStyle: 'flow' as const,
			yamlQuoteValuesMatching: '^null$',
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('leaves sequence items empty in block style', async () => {
	const input = '- foo\n-\n';
	const options = { parser: 'yaml', plugins: [pluginYAML] };

	await expect(format(input, options)).resolves.toBe(input);
	await expect(
		format(input, { ...options, yamlCollectionStyle: 'block' })
	).resolves.toBe(input);
});

test.each([
	{
		context: 'an empty value before a key with a written value',
		input: `foo:\n${'a'.repeat(1022)}: 1\n`,
		options: { yamlQuoteKeys: true },
	},
	{
		context: 'an empty value before a key with no value',
		input: `foo:\n${'a'.repeat(1022)}:\n`,
		options: { yamlQuoteKeys: true },
	},
	{
		context: 'an empty value inside the previous mapping',
		input: `foo:\n  bar:\n${'a'.repeat(1022)}: 1\n`,
		options: { yamlQuoteKeys: true },
	},
	{
		context: 'a blank line after a nested empty value',
		input: `foo:\n  bar:\n\n${'a'.repeat(1021)}:\n  baz: 1\n`,
		options: { yamlQuoteKeys: true },
	},
	{
		context: 'an empty item at the end of a sequence',
		input: `%YAML 1.1\n---\nfoo:\n  - 1\n  -\n${'a'.repeat(1020)}\u2028: 1\n`,
		options: {},
	},
	{
		context: 'a double quote in a single-quoted key',
		input: `foo:\n'"${'a'.repeat(1020)}': 1\n`,
		options: { singleQuote: true, yamlQuoteKeys: true },
	},
	{
		context: 'a leading `U+FEFF` after an empty value',
		input: `foo:\n\uFEFF${'a'.repeat(1021)}: 1\n`,
		options: {},
	},
])(
	'leaves a block mapping to Prettier when $context makes a key too long',
	async ({ input, options: overrides }) => {
		const warn = spyOnWarnings();
		const options = { parser: 'yaml', plugins: [pluginYAML], ...overrides };

		const output = await format(input, options);

		expect(output).toBe(input);
		expect(warn).toHaveBeenCalledTimes(1);
	}
);

test.each([
	{
		input: `{ foo: , ${'a'.repeat(1024)}: 1 }\n`,
		output: `foo: null\n${'a'.repeat(1024)}: 1\n`,
		removed: 'an empty value’s colon',
	},
	{
		input: `{ foo: { bar:\n\n},\n\n${'a'.repeat(1022)}: { baz: 1 } }\n`,
		output: `foo:\n  bar:\n\n${'a'.repeat(1022)}:\n  baz: 1\n`,
		removed: 'a blank line after a nested empty value',
	},
])(
	'uses block style once Prettier drops $removed',
	async ({ input, output }) => {
		const warn = spyOnWarnings();
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlCollectionStyle: 'block' as const,
		};
		const plain = await format(input, { parser: 'yaml' });

		const first = await format(input, options);
		const second = await format(first, options);

		expect(first).toBe(plain);
		expect(second).toBe(output);
		await expect(format(second, options)).resolves.toBe(second);
		expect(parseYAML(first)).toStrictEqual(parseYAML(input));
		expect(parseYAML(second)).toStrictEqual(parseYAML(input));
		expect(warn).toHaveBeenCalledTimes(1);
	}
);

test.each([
	{
		context: 'a blank line after a nested non-empty value',
		input: `foo:\n  bar: 1\n\n${'a'.repeat(1021)}:\n  baz: 1\n`,
		options: { yamlQuoteKeys: true },
		output: `"foo":\n  "bar": 1\n\n"${'a'.repeat(1021)}":\n  "baz": 1\n`,
	},
	{
		context: 'a key after a written null value',
		input: `{ foo, ${'a'.repeat(1022)}: 1 }\n`,
		options: { yamlCollectionStyle: 'block', yamlQuoteKeys: true },
		output: `"foo": null\n"${'a'.repeat(1022)}": 1\n`,
	},
	{
		context: 'an explicit key with a trailing comment and no value',
		input: `? "${'a'.repeat(1100)}" # Comment\nfoo: "bar"\n`,
		options: {},
		output: `? ${'a'.repeat(1100)} # Comment\nfoo: bar\n`,
	},
	{
		context: 'a long explicit key wrapped across lines',
		input: `{ '${'a'.repeat(600)} ${'b'.repeat(600)}' }\n`,
		options: {
			proseWrap: 'always',
			yamlCollectionStyle: 'block',
			yamlQuoteKeys: true,
		},
		output: `? "${'a'.repeat(600)}\n  ${'b'.repeat(600)}"\n`,
	},
	{
		context: 'a long explicit set member',
		input: `%YAML 1.1\n---\n!!set\n? ${'a'.repeat(1021)}\u2028\n? "foo"\n`,
		options: {},
		output: `%YAML 1.1\n---\n!!set\n? "${'a'.repeat(1021)}\\L"\n? foo\n`,
	},
] as const)(
	'respects the implicit key limit for $context',
	async ({ input, options: overrides, output: expectedOutput }) => {
		const warn = spyOnWarnings();
		const options = { parser: 'yaml', plugins: [pluginYAML], ...overrides };

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
		expect(warn).not.toHaveBeenCalled();
	}
);

test.each([
	{ kind: 'quotes', prefix: 'a'.repeat(1022) },
	{ kind: 'escapes', prefix: '\\'.repeat(512) },
])(
	'warns when required $kind would exceed the YAML 1.1 key limit',
	async ({ prefix }) => {
		const warn = spyOnWarnings();
		const input = `%YAML 1.1\n---\n? ${prefix}, # Comment\n`;
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlQuoteValuesMatching: '^null$',
		};

		await expect(format(input, options)).resolves.toBe(input);
		expect(warn).toHaveBeenCalledExactlyOnceWith(
			'[prettier-plugin-yaml] Skipped YAML formatting options because an implicit key would exceed the 1024-character limit'
		);
	}
);

test('formats YAML 1.1 without warning when the writer makes a long key explicit', async () => {
	const warn = spyOnWarnings();
	const input = `%YAML 1.1\n---\nfoo: "bar"\n? ${'a '.repeat(515)},a\n: baz\npairs: !!pairs [qux, quux]\n`;
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		proseWrap: 'always' as const,
	};
	const output = await format(input, options);

	expect(output).toContain('\nfoo: bar\n? ');
	expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	await expect(format(output, options)).resolves.toBe(output);
	expect(warn).not.toHaveBeenCalled();
});

test('warns and keeps the input for an overlong YAML 1.1 key in a tagged sequence', async () => {
	const warn = spyOnWarnings();
	const input = `%YAML 1.1\n---\n!!pairs\n- ? ${'a'.repeat(1022)}, # Comment\n`;
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlQuoteValuesMatching: '^null$',
	};

	await expect(format(input, options)).resolves.toBe(input);
	expect(warn).toHaveBeenCalledTimes(1);
});

test('quotes a YAML 1.1 key that fits when supplying an omitted value', async () => {
	const key = `${'a'.repeat(1021)},`;
	const input = `%YAML 1.1\n---\n? ${key} # Comment\n`;
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlQuoteValuesMatching: '^null$',
	};
	const output = await format(input, options);

	expect(output).toBe(`%YAML 1.1\n---\n"${key}": "null" # Comment\n`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('escapes a YAML 1.1 separator at the implicit key length limit', async () => {
	const warn = spyOnWarnings();
	const key = 'a'.repeat(1020);
	const input = `%YAML 1.1\n---\n{ "${key}\\L": bar }\n`;
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlCollectionStyle: 'block' as const,
	};

	const output = await format(input, options);

	expect(output).toBe(`%YAML 1.1\n---\n"${key}\\L": bar\n`);
	await expect(format(output, options)).resolves.toBe(output);
	expect(warn).not.toHaveBeenCalled();
	expect(parseYAML(output)).toStrictEqual(parseYAML(input));
});

test.each(['!!omap', '!!pairs'])(
	'quotes keys at the implicit key length limit in a `%s` flow sequence',
	async (tag) => {
		const warn = spyOnWarnings();
		const key = 'a'.repeat(1022);
		const input = `${tag} [ ${key}: foo ]\n`;
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlQuoteKeys: true,
		};

		const output = await format(input, options);

		expect(output).toBe(`${tag} [\n  "${key}": foo,\n]\n`);
		await expect(format(output, options)).resolves.toBe(output);
		expect(warn).not.toHaveBeenCalled();
	}
);

test.each([
	{
		entry: `${'a'.repeat(1023)}: foo`,
		variant: 'quoted keys',
		options: { yamlQuoteKeys: true },
	},
	{
		entry: `${'a'.repeat(1023)}: foo`,
		variant: 'matching keys',
		options: { yamlQuoteKeysMatching: '^a' },
	},
	{
		entry: 'a'.repeat(1025),
		variant: 'bare keys',
		options: { yamlQuoteValuesMatching: '^null$' },
	},
	{
		entry: `'${'"'.repeat(600)}'`,
		variant: 'escaped keys',
		options: { yamlQuoteValuesMatching: '^null$' },
	},
])(
	'leaves a flow sequence to Prettier when $variant exceed the implicit key limit',
	async ({ entry, options: settings }) => {
		const warn = spyOnWarnings();

		for (const tag of ['!!omap', '!!pairs']) {
			const input = `${tag} [ ${entry}, bar ]\n`;
			const options = {
				parser: 'yaml',
				plugins: [pluginYAML],
				...settings,
			};
			const plain = await format(input, { parser: 'yaml' });
			warn.mockClear();

			const output = await format(input, options);

			expect(output).toBe(plain);
			expect(warn).toHaveBeenCalledExactlyOnceWith(
				'[prettier-plugin-yaml] Skipped YAML formatting options because an implicit key would exceed the 1024-character limit'
			);
			await expect(format(output, options)).resolves.toBe(output);
		}
	}
);

test.each([
	{ key: 'a'.repeat(1023), context: 'a quoted key' },
	{ key: `&k ${'a'.repeat(1020)}`, context: 'an anchored key' },
	{ key: `!!str ${'a'.repeat(1018)}`, context: 'a tagged key' },
])(
	'counts the spelling of $context in a YAML 1.1 flow mapping',
	async ({ key }) => {
		const warn = spyOnWarnings();
		const input = `%YAML 1.1\n---\n${key}: foo\n`;
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlCollectionStyle: 'flow' as const,
			yamlQuoteKeys: true,
		};
		const plain = await format(input, { parser: 'yaml' });
		const output = await format(input, options);

		expect(output).toBe(plain);
		expect(warn).toHaveBeenCalledExactlyOnceWith(
			'[prettier-plugin-yaml] Skipped YAML formatting options because an implicit key would exceed the 1024-character limit'
		);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('counts Unicode characters in a YAML 1.1 flow key', async () => {
	const warn = spyOnWarnings();
	const key = '🌸'.repeat(1022);
	const input = `%YAML 1.1\n---\n{ ${key}: foo }\n`;
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		printWidth: 3000,
		yamlQuoteKeys: true,
	};
	const output = await format(input, options);

	expect(output).toBe(`%YAML 1.1\n---\n{ "${key}": foo }\n`);
	await expect(format(output, options)).resolves.toBe(output);
	expect(warn).not.toHaveBeenCalled();
});

test('warns once when several keys would exceed the limit in flow style', async () => {
	const warn = spyOnWarnings();
	const input = `!!pairs\n- ${'a'.repeat(1023)}: foo\n- ${'b'.repeat(1023)}: bar\n`;
	const options = {
		filepath: 'foo.yaml',
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlCollectionStyle: 'flow' as const,
		yamlQuoteKeys: true,
	};
	const plain = await format(input, { parser: 'yaml' });

	const output = await format(input, options);

	expect(output).toBe(plain);
	expect(warn).toHaveBeenCalledExactlyOnceWith(
		'[prettier-plugin-yaml] Skipped YAML formatting options in `foo.yaml` because an implicit key would exceed the 1024-character limit'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{ input: '? "foo\\n\\n"\n', output: '"foo\\n\\n":\n' },
	{ input: "? 'foo\n\n\n  '\n", output: '"foo\\n\\n":\n' },
	{ input: '? "bar"\n? "foo\\n\\n"\n', output: 'bar:\n"foo\\n\\n":\n' },
	{
		input: '? "foo\\n\\n"\n? "bar\\n\\n"\n',
		output: '"foo\\n\\n":\n"bar\\n\\n":\n',
	},
	{ input: '? "foo \\n"\n? bar\n', output: '"foo\\ \\n":\nbar:\n' },
	{ input: '? "foo\\nbar "\n? baz\n', output: '"foo\\nbar ":\nbaz:\n' },
	{ input: '? "foo\\nbar\\t"\n? baz\n', output: '"foo\\nbar\\t":\nbaz:\n' },
	{
		input: '? "...\\nfoo " # Comment 1\n  # Comment 2\n',
		output: '? "...\\nfoo " # Comment 1  Comment 2\n',
	},
	{
		input: '? "foo\\n\\n" # Comment 1\n# Comment 2\n',
		output: '? "foo\\n\\n" # Comment 1  Comment 2\n',
	},
	{
		input: '? "foo\\n\\n" # Comment 1\n# Comment 2\n? bar\n',
		output: '? "foo\\n\\n" # Comment 1  Comment 2\n\nbar:\n',
	},
	{
		input: '{ ? "foo\\nbar " }\n',
		singleQuote: true,
		output: "{\n  'foo\n\n  bar ',\n}\n",
	},
])(
	'preserves trailing whitespace in quoted multi-line keys',
	async ({ input, output: expectedOutput, ...settings }) => {
		const options = { parser: 'yaml', plugins: [pluginYAML], ...settings };

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each(['always', 'never'] as const)(
	'keeps comment lines separate after a multi-line key with `proseWrap` set to `%s`',
	async (proseWrap) => {
		const input =
			'- "foo\\n\\n":\n    # Comment 1\n    # Comment 2\n- "bar\\nbaz": qux\n';
		const options = { parser: 'yaml', plugins: [pluginYAML], proseWrap };

		const output = await format(input, options);

		expect(output).toBe(
			'- ? "foo\\n\\n"\n  # Comment 1\n  # Comment 2\n- "bar\\nbaz": qux\n'
		);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each(['!!omap', '!!pairs'])(
	'keeps comments outside the quoted value of a bare key in `%s`',
	async (tag) => {
		const input = `{ foo: ${tag} [ bar # First\n  # Second\n ] }\n`;
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlQuoteValuesMatching: '^null$',
		};
		const output = await format(input, options);

		expect(output).toBe(
			`foo: ${tag}\n  - bar:\n      "null"\n      # First\n      # Second\n`
		);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('fills in omitted values with `"null"` after unquoting a long key', async () => {
	const key = 'a'.repeat(1023);
	const input = `!!pairs ["${key}", bar]\n`;
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlQuoteValuesMatching: '^null$',
	};

	const output = await format(input, options);

	expect(output).toBe(`!!pairs [\n  ${key}: "null",\n  bar: "null",\n]\n`);
	await expect(format(output, options)).resolves.toBe(output);
});

test('keeps the anchor when quoting an alias key’s empty value', async () => {
	const input = 'foo: &bar baz\n*bar : &qux\n: 1\nquux: *qux\n';
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlQuoteValuesMatching: '^null$',
	};

	const output = await format(input, options);

	expect(output).toBe(
		'foo: &bar baz\n*bar : &qux "null"\nnull: 1\nquux: *qux\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test('uses `"null"` for the omitted value of an empty mapping entry', async () => {
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlQuoteValuesMatching: '^null$',
	};

	const output = await format('!!pairs [{}, bar]\n', options);

	expect(output).toBe('!!pairs [null: "null", bar: "null"]\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test('quotes long bare keys when the pair needs no colon', async () => {
	const key = 'a'.repeat(1025);
	const input = `!!pairs [ ${key} ]\n`;
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlQuoteKeys: true,
	};

	const output = await format(input, options);

	expect(output).toBe(`!!pairs [\n  ? "${key}",\n]\n`);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{ variant: 'all keys', options: { yamlQuoteKeys: true } },
	{ variant: 'matching keys', options: { yamlQuoteKeysMatching: '2001' } },
])(
	'keeps a timestamp in flow style when quoting $variant',
	async ({ options: settings }) => {
		const input = '%YAML 1.1\n---\n!!omap [ 2001-12-14\t21:59:43: foo ]\n';
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlCollectionStyle: 'flow' as const,
			...settings,
		};
		const output = await format(input, options);

		expect(output).toBe(
			'%YAML 1.1\n---\n!!omap ["2001-12-14\\t21:59:43": foo]\n'
		);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each([
	{ handle: '!', prefix: '%TAG !! tag:example.org,2002:\n' },
	{ handle: '!!', prefix: '' },
	{ handle: '!t!', prefix: '%TAG !! tag:example.org,2002:\n' },
])(
	'preserves a timestamp when `$handle` names its entire tag URI',
	async ({ handle, prefix }) => {
		const header = `%YAML 1.1\n${prefix}%TAG ${handle} tag:yaml.org,2002:timestamp\n---\n`;
		const input = `${header}foo: 2001-12-14\t21:59:43\nbar: !!suffix baz\n`;
		const options = { parser: 'yaml', plugins: [pluginYAML] };

		const output = await format(input, options);

		expect(output).toBe(
			`${header}foo: !<tag:yaml.org,2002:timestamp> "2001-12-14\\t21:59:43"\nbar: !!suffix baz\n`
		);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test('keeps explicit YAML 1.2 timestamps distinct from untagged dates', async () => {
	const input =
		'%TAG !! tag:yaml.org,2002:timestamp\n---\nfoo: !<tag:yaml.org,2002:timestamp> 2001-12-14\nbar: 2001-12-14\n';
	const options = { parser: 'yaml', plugins: [pluginYAML] };

	await expect(format(input, options)).resolves.toBe(input);
});

test('uses `!!timestamp` instead of a bare handle when the writer drops `%TAG !!`', async () => {
	const input =
		'%YAML 1.1\n%TAG !! tag:example.org,2002:\n%TAG ! tag:yaml.org,2002:timestamp\n---\n2001-12-14\t21:59:43\n';
	const options = { parser: 'yaml', plugins: [pluginYAML] };

	const output = await format(input, options);

	expect(output).toBe(
		'%YAML 1.1\n%TAG ! tag:yaml.org,2002:timestamp\n---\n!!timestamp "2001-12-14\\t21:59:43"\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test('preserves a YAML 1.1 timestamp key when quoting its omitted value', async () => {
	const input = '%YAML 1.1\n---\n!!pairs [ !!timestamp 2000-01-01 ]\n';
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlQuoteValuesMatching: '^null$',
	};

	const output = await format(input, options);

	expect(output).toBe(
		'%YAML 1.1\n---\n!!pairs\n- !!timestamp 2000-01-01: "null"\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test('keeps an ignore marker inline when quoting a bare pair’s value', async () => {
	const input =
		'%YAML 1.1\n---\n&root foo: !!pairs [ &key bar ] # prettier-ignore\nbaz: *key\n';
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlCollectionStyle: 'block' as const,
		yamlQuoteValuesMatching: '^null$',
	};
	const output = await format(input, options);

	expect(output).toBe(
		'%YAML 1.1\n---\n&root foo: !!pairs\n  - &key bar: "null" # prettier-ignore\nbaz: *key\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test('keeps an existing pair comment before a trailing ignore marker', async () => {
	const input =
		'%YAML 1.1\n---\n&root foo: !!pairs [ &key bar, baz: qux # Comment\n  ] # prettier-ignore\nquux: *key\n';
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		yamlCollectionStyle: 'block' as const,
		yamlQuoteValuesMatching: '^null$',
	};
	const output = await format(input, options);

	expect(output).toBe(
		'%YAML 1.1\n---\n&root foo: !!pairs\n  - &key bar: "null"\n  - baz: qux # Comment\n# prettier-ignore\nquux: *key\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test('applies YAML options to Markdown front matter', async () => {
	const input = '---\nfoo: [bar,baz]\n---\n\n# Heading\n';
	const options = {
		parser: 'markdown' as const,
		plugins: [pluginYAML],
		yamlCollectionStyle: 'block' as const,
		yamlQuoteValues: true,
	};

	const output = await format(input, options);

	expect(output).toBe('---\nfoo:\n  - "bar"\n  - "baz"\n---\n\n# Heading\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test('keeps the colon outside a quoted key’s comment in a Vue script', async () => {
	const opening = '<script lang="yaml">\n';
	const closing = '</script>\n';
	const input = '? "  foo\\nbar" # Comment 1\n  # Comment 2\n';
	const options = { parser: 'vue' as const, plugins: [pluginYAML] };

	const output = await format(opening + input + closing, options);

	expect(output).toBe(
		`${opening}? "  foo\\nbar" # Comment 1  Comment 2\n${closing}`
	);
	await expect(format(output, options)).resolves.toBe(output);
	expect(
		parseYAML(output.slice(opening.length, -closing.length))
	).toStrictEqual(parseYAML(input));
});

test.each([
	{ parser: 'html', vueIndentScriptAndStyle: false },
	{ parser: 'vue', vueIndentScriptAndStyle: true },
])(
	'quotes strings with leading spaces in indented YAML scripts in `$parser`',
	async ({ parser, vueIndentScriptAndStyle }) => {
		const opening = '<script lang="yaml">\n';
		const closing = '</script>\n';
		const input = 'foo: |2-\n    baz\n  qux\n';
		const options = {
			parser,
			plugins: [pluginYAML],
			vueIndentScriptAndStyle,
		};

		const output = await format(opening + input + closing, options);

		expect(output).toBe(`${opening}  foo: "  baz\\nqux"\n${closing}`);
		await expect(format(output, options)).resolves.toBe(output);
		expect(
			parseYAML(output.slice(opening.length, -closing.length))
		).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: 'foo:\n  bar: "  baz\\nqux"\n',
		output: 'foo:\n    bar: "  baz\\nqux"\n',
	},
	{
		input: 'foo: "  baz\\nqux"\n',
		output: 'foo: |2-\n    baz\n  qux\n',
	},
])(
	'preserves leading spaces in YAML front matter at wider indentation',
	async ({ input, output: expectedOutput }) => {
		const delimiter = '---\n';
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginYAML],
			tabWidth: 4,
		};

		const output = await format(delimiter + input + delimiter, options);

		expect(output).toBe(delimiter + expectedOutput + delimiter);
		await expect(format(output, options)).resolves.toBe(output);
		expect(
			parseYAML(output.slice(delimiter.length, -delimiter.length))
		).toStrictEqual(parseYAML(input));
	}
);

test('preserves final line breaks in YAML embedded in Vue', async () => {
	const opening = '<script lang="yaml">\n';
	const closing = '</script>\n';
	const input = 'foo: |+\n  bar\n\n';
	const options = {
		parser: 'vue' as const,
		plugins: [pluginYAML],
		yamlQuoteValues: true,
	};

	const output = await format(opening + input + closing, options);

	expect(output).toBe(`${opening}foo: "bar\\n\\n"\n${closing}`);
	await expect(format(output, options)).resolves.toBe(output);
	expect(
		parseYAML(output.slice(opening.length, -closing.length))
	).toStrictEqual(parseYAML(input));
});

test.each(['markdown', 'mdx', 'remark'])(
	'preserves final blank lines in fenced YAML with the `%s` parser',
	async (parser) => {
		const opening = '```yaml\n';
		const closing = '```\n';
		const input = 'foo: "bar"\nbaz: |+\n  qux\n\n';
		const options = { parser, plugins: [pluginYAML] };

		const output = await format(opening + input + closing, options);

		expect(output).toBe(`${opening}foo: bar\nbaz: |+\n  qux\n\n${closing}`);
		await expect(format(output, options)).resolves.toBe(output);
		expect(
			parseYAML(output.slice(opening.length, -closing.length))
		).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: 'foo: "bar\\n\\n"\n',
		options: { yamlBlockStyle: 'folded' as const },
		output: 'foo: >+\n  bar\n\n',
	},
	{
		input: '!!set\n? "foo"\n? |+\n  bar\n\n',
		options: {},
		output: '!!set\n? foo\n? |+\n  bar\n\n',
	},
	{
		input: '!!set\n? "foo"\n? "bar\\n\\n"\n',
		options: { yamlBlockStyle: 'literal' as const },
		output: '!!set\n? foo\n? "bar\\n\\n"\n',
	},
	{
		input: 'foo: "bar\\n\\n"\n---\nbaz: "qux\\n\\n"\n',
		options: {},
		output: 'foo: |+\n  bar\n\n---\nbaz: "qux\\n\\n"\n',
	},
	{
		input: 'foo: |+\n  bar\n\n',
		options: { singleQuote: true, yamlCollectionStyle: 'flow' as const },
		output: "{ foo: 'bar\n\n\n    ' }\n",
	},
])(
	'preserves final line breaks in a fenced YAML block',
	async ({ input, options: settings, output: expectedOutput }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginYAML],
			...settings,
		};
		const opening = '```yaml\n';
		const closing = '```\n';

		const output = await format(opening + input + closing, options);

		expect(output).toBe(opening + expectedOutput + closing);
		await expect(format(output, options)).resolves.toBe(output);
		expect(
			parseYAML(output.slice(opening.length, -closing.length))
		).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: 'foo: "bar\\n\\n"\nbaz: "qux\\n\\n"\n',
		output: 'foo: |+\n  bar\n\nbaz: "qux\\n\\n"\n',
	},
	{
		input: 'foo: "bar\\n\\n" # Comment 1\n  # Comment 2\n',
		output: 'foo:\n  "bar\\n\\n"\n  # Comment 1\n  # Comment 2\n',
	},
	{
		input: "foo: 'bar\n\n\n  '\n",
		output: 'foo: "bar\\n\\n"\n',
		singleQuote: true,
	},
	{
		input: "foo: 'bar'\nbaz: 'qux\n\n\n  '\n",
		output: 'foo: bar\nbaz: "qux\\n\\n"\n',
	},
	{
		input: 'foo: ["bar\\n \\n"]\n',
		output: 'foo:\n  - "bar\\n\\ \\n"\n',
	},
	{
		input: 'foo: "bar \\n"\n',
		output: 'foo: "bar\\ \\n"\n',
	},
	{
		input: 'foo: {bar: "baz\\n\\n"}\n',
		output: 'foo:\n  bar: "baz\\n\\n"\n',
	},
	{
		input: '!!set\n? "foo \\n"\n: null\n',
		output: '!!set\n? "foo\\ \\n"\n',
	},
])(
	'preserves trailing whitespace in quoted strings in Markdown front matter',
	async ({ input, output: expectedOutput, singleQuote }) => {
		const options = {
			parser: 'markdown' as const,
			plugins: [pluginYAML],
			singleQuote,
			yamlCollectionStyle: 'block' as const,
		};
		const delimiter = '---\n';

		const output = await format(delimiter + input + delimiter, options);

		expect(output).toBe(delimiter + expectedOutput + delimiter);
		await expect(format(output, options)).resolves.toBe(output);
		expect(
			parseYAML(output.slice(delimiter.length, -delimiter.length))
		).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{ input: 'foo: "bar"\n', output: 'foo: bar\n' },
	{ input: 'foo: "bar \\n\\nbaz"\n', output: 'foo: |-\n  bar \n\n  baz\n' },
])(
	'removes unnecessary quotes from the last value in Markdown front matter',
	async ({ input, output: expectedOutput }) => {
		const delimiter = '---\n';
		const options = { parser: 'markdown' as const, plugins: [pluginYAML] };

		const output = await format(delimiter + input + delimiter, options);

		expect(output).toBe(delimiter + expectedOutput + delimiter);
		await expect(format(output, options)).resolves.toBe(output);
		expect(
			parseYAML(output.slice(delimiter.length, -delimiter.length))
		).toStrictEqual(parseYAML(input));
	}
);

test('uses block style for a string with final blank lines in a YAML file', async () => {
	const input = 'foo: "bar\\n\\n"\n';
	const options = { parser: 'yaml' as const, plugins: [pluginYAML] };

	const output = await format(input, options);

	expect(output).toBe('foo: |+\n  bar\n\n');
	await expect(format(output, options)).resolves.toBe(output);
	expect(parseYAML(output)).toStrictEqual(parseYAML(input));
});

test('treats a cursor as inactive before a byte order mark and active after it', async () => {
	const input = '\uFEFFfoo: [bar,baz]\n';
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		yamlCollectionStyle: 'block' as const,
	};
	const expectedAfter = await formatWithCursor(input, {
		cursorOffset: 1,
		parser: 'yaml',
	});

	const before = await formatWithCursor(input, {
		...options,
		cursorOffset: 0,
	});
	const after = await formatWithCursor(input, {
		...options,
		cursorOffset: 1,
	});

	expect(before.cursorOffset).toBe(-1);
	expect(before.formatted).toBe('\uFEFFfoo:\n  - bar\n  - baz\n');
	expect(after.cursorOffset).toBe(expectedAfter.cursorOffset);
	expect(after.formatted).toBe(expectedAfter.formatted);
});

test.each([
	{
		context: 'after a byte order mark',
		input: '\uFEFFfoo: [bar, baz]\n',
		output: '\uFEFFfoo:\n  - bar\n  - baz\n',
		ranges: () => ({
			fullRange: { rangeStart: 1 },
			partialRange: { rangeStart: 2 },
		}),
	},
	{
		context: 'at a CRLF line ending',
		input: 'foo: [bar, baz]\r\n',
		output: 'foo:\n  - bar\n  - baz\n',
		ranges: (length: number) => ({
			fullRange: { rangeEnd: length - 1 },
			partialRange: { rangeEnd: length - 2 },
		}),
	},
])(
	'applies plugin formatting only to full ranges $context',
	async ({ input, output: expectedOutput, ranges }) => {
		const { fullRange, partialRange } = ranges(input.length);
		const options = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlCollectionStyle: 'block' as const,
		};
		const expectedPartialOutput = await format(input, {
			parser: 'yaml',
			...partialRange,
		});

		const full = await format(input, { ...options, ...fullRange });
		const partial = await format(input, { ...options, ...partialRange });

		expect(full).toBe(expectedOutput);
		expect(partial).toBe(expectedPartialOutput);
	}
);

test.each([
	{
		filepath: '.prettierrc',
		input: '{"foo:1"}\n',
		options: {},
		output: '{ foo:1 }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{"yamlQuoteKeysMatching": "^\\\\d+$"}\n',
		options: { yamlQuoteValues: true },
		output: '{ "yamlQuoteKeysMatching": "^\\\\d+$" }\n',
	},
	{
		filepath: '.prettierrc',
		input: '[.5]\n',
		options: {},
		output: '[.5]\n',
	},
	{
		filepath: '.prettierrc',
		input: '1e0\n',
		options: { yamlQuoteValuesMatching: '^1$' },
		output: '1e0\n',
	},
	{
		filepath: 'foo/.stylelintrc',
		input: '{1e0: foo}\n',
		options: { yamlQuoteValues: true },
		output: '{ 1e0: "foo" }\n',
	},
	{
		filepath: 'foo\\.lintstagedrc',
		input: '{foo: 1.2300}\n',
		options: {},
		output: '{ foo: 1.2300 }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{true: foo}\n',
		options: { yamlQuoteValues: true },
		output: '{ true: "foo" }\n',
	},
	{
		filepath: '.prettierrc',
		input: '- 1\n',
		options: {},
		output: '- 1\n',
	},
	{
		filepath: '.prettierrc',
		input: 'foo: 1e0\nbar: |+\n  baz\n\n',
		options: {},
		output: 'foo: 1e0\nbar: |+\n  baz\n\n',
	},
	{
		filepath: '.prettierrc',
		input: '{foo: + 1}\n',
		options: {},
		output: '{ foo: + 1 }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{foo: "true/**/"}\n',
		options: {},
		output: '{ foo: true/**/ }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{foo: "/* foo */ 1e0"}\n',
		options: {},
		output: '{ foo: /* foo */ 1e0 }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{foo: "// bar\\n1"}\n',
		options: {},
		output: '{ foo: // bar\n\n    1 }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{foo: "<!--bar\\n1"}\n',
		options: {},
		output: '{ foo: <!--bar\n\n    1 }\n',
	},
	{
		filepath: '.prettierrc',
		input: '"true\u2028-->"\n',
		options: {},
		output: 'true\u2028-->\n',
	},
	{
		filepath: '.prettierrc',
		input: '{"foo": "\u00A01"}\n',
		options: {},
		output: '{ foo: \u00A01 }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{"foo": "true\u00A0"}\n',
		options: {},
		output: '{ foo: true\u00A0 }\n',
	},
	{
		filepath: '.lintstagedrc',
		input: '["\u2028", 1]\n',
		options: {},
		output: '[\u2028, 1]\n',
	},
	{
		filepath: '.prettierrc',
		input: '{foo: "+ /**/ 1"}\n',
		options: {},
		output: '{ foo: + /**/ 1 }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{foo: "0X1F"}\n',
		options: {},
		output: '{ foo: 0X1F }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{foo: -0x1F}\n',
		options: {},
		output: '{ foo: -0x1F }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{"0X1F": 1}\n',
		options: {},
		output: '{ 0X1F: 1 }\n',
	},
	{
		filepath: '.prettierrc',
		input: '{"singleQuote": true, "yamlQuoteValuesMatching": "^[+-]?\\\\d+$"}\n',
		options: { singleQuote: true },
		output: "{ singleQuote: true, yamlQuoteValuesMatching: '^[+-]?\\d+$' }\n",
	},
	{
		filepath: '.prettierrc',
		input: '{foo\\u0041: 1}\n',
		options: {},
		output: '{ foo\\u0041: 1 }\n',
	},
])(
	'preserves YAML values and numeric spellings in configuration files',
	async ({ filepath, input, options, output: expectedOutput }) => {
		const formatOptions = {
			filepath,
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: '{foo: "true/**/"}\n',
		options: { yamlQuoteValues: true },
		output: '{ "foo": "true/**/" }\n',
	},
	{
		input: '{"foo": "bar: // baz"}\n',
		options: { singleQuote: true },
		output: '{ "foo": "bar: // baz" }\n',
	},
])(
	'keeps JSON formatting for comment markers in quoted strings',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			filepath: '.prettierrc',
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('keeps JSON formatting after quoting an omitted value as a string', async () => {
	const input = '{"foo"}\n';
	const options = {
		filepath: '.prettierrc',
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		yamlQuoteValuesMatching: '^null$',
	};

	const output = await format(input, options);

	expect(output).toBe('{ "foo": "null" }\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test('keeps JSON formatting for ordinary decimal values in configuration files', async () => {
	const input = '{foo: 0.5, bar: 2, baz: "123"}\n';
	const options = {
		filepath: '.prettierrc',
		parser: 'yaml' as const,
		plugins: [pluginYAML],
	};

	const output = await format(input, options);

	expect(output).toBe('{ "foo": 0.5, "bar": 2, "baz": "123" }\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test('preserves numeric spelling when the printer omits `embed`', async () => {
	const input = '1e0\n';
	const testPlugin: Plugin = {
		printers: {
			yaml: { ...prettierPluginYAML.printers.yaml, embed: undefined },
		},
	};
	const options = {
		filepath: '.prettierrc',
		parser: 'yaml' as const,
		plugins: [pluginYAML, testPlugin],
	};

	await expect(format(input, options)).resolves.toBe(input);
});

test.each(['1e0\n', '1e0'])(
	'preserves numeric spelling when a custom printer adds a final line break',
	async (source) => {
		const input = '1e0\n';
		const testPlugin: Plugin = {
			printers: {
				yaml: {
					...prettierPluginYAML.printers.yaml,
					embed(path) {
						if (!path.isRoot) {
							return null;
						}

						return async (textToDoc) => [
							await textToDoc(source, { parser: 'json' }),
							'\n',
						];
					},
				},
			},
		};

		const options = {
			filepath: '.prettierrc',
			parser: 'yaml' as const,
			plugins: [testPlugin, pluginYAML],
		};

		await expect(format(input, options)).resolves.toBe(input);
	}
);

test('lets a custom printer embed JSON in a non-root document node', async () => {
	const input = '1e0\n';
	const testPlugin: Plugin<{ type: string }> = {
		printers: {
			yaml: {
				...prettierPluginYAML.printers.yaml,
				embed(path, { originalText }) {
					if (
						path.node.type !== 'document' ||
						typeof originalText !== 'string'
					) {
						return null;
					}

					return async (textToDoc) =>
						textToDoc(originalText, { parser: 'json' });
				},
			},
		},
	};
	const options = {
		filepath: '.prettierrc',
		parser: 'yaml' as const,
		plugins: [testPlugin, pluginYAML],
	};

	await expect(format(input, options)).resolves.toBe('1\n');
});

test('leaves whole-file JSON5 formatting to a custom printer', async () => {
	const input = '{foo: 1e0}\n';
	const testPlugin: Plugin = {
		printers: {
			yaml: {
				...prettierPluginYAML.printers.yaml,
				embed(path, { originalText }) {
					if (!path.isRoot || typeof originalText !== 'string') {
						return null;
					}

					return async (textToDoc) => [
						await textToDoc(originalText, { parser: 'json5' }),
						'\n',
					];
				},
			},
		},
	};
	const options = {
		filepath: '.prettierrc',
		parser: 'yaml' as const,
		plugins: [testPlugin, pluginYAML],
	};

	const expectedOutput = await format(input, { parser: 'json5' });
	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
	expect(parseYAML(output)).toStrictEqual(parseYAML(input));
});

test.each([
	{ label: 'embeds only a fragment', wrap: undefined },
	{
		label: 'filters empty parts',
		wrap: (body: Doc) => [body].filter(Boolean),
	},
	{
		label: 'selects a conditional layout',
		wrap: (body: Doc) =>
			builders.conditionalGroup(['foo', body], { shouldBreak: true }),
	},
	{
		label: 'supplies a fallback',
		wrap: (body: Doc) => body || '1e0',
	},
])(
	'formats JSON fragments and preserves YAML when a custom printer $label',
	async ({ wrap }) => {
		const input = '1e0\n';
		const testPlugin: Plugin = {
			printers: {
				yaml: {
					...prettierPluginYAML.printers.yaml,
					embed(path, { originalText }) {
						if (!path.isRoot || typeof originalText !== 'string') {
							return null;
						}

						return async (textToDoc) => {
							const fragment = await textToDoc('[1,2]', {
								parser: 'json',
							});
							const body = wrap
								? wrap(
										await textToDoc(originalText, {
											parser: 'json',
										})
									)
								: '1e0';

							return ['# ', fragment, '\n', body, '\n'];
						};
					},
				},
			},
		};
		const options = {
			filepath: '.prettierrc',
			parser: 'yaml' as const,
			plugins: [testPlugin, pluginYAML],
		};

		const output = await format(input, options);

		expect(output).toBe('# [1, 2]\n1e0\n');
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('preserves numeric precision with YAML formatting options', async () => {
	const input = `foo:
  - 9007199254740993
  - 0.1234567890123456789
bar: baz
`;

	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		yamlCollectionStyle: 'flow' as const,
		yamlQuoteValues: true,
	};

	const expectedOutput =
		'{ foo: [9007199254740993, 0.1234567890123456789], bar: "baz" }\n';

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
});

test('preserves numeric precision in distinct mapping keys', async () => {
	const input = `9007199254740992: foo
9007199254740993: bar
0.1234567890123456788: baz
0.1234567890123456789: qux
1.001: quux
1.01: corge
`;
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		yamlQuoteValues: true,
	};

	const expectedOutput = `9007199254740992: "foo"
9007199254740993: "bar"
0.1234567890123456788: "baz"
0.1234567890123456789: "qux"
1.001: "quux"
1.01: "corge"
`;

	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
	await expect(format(output, options)).resolves.toBe(output);
});

test('rejects equivalent numeric mapping keys', async () => {
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		yamlCollectionStyle: 'flow' as const,
	};

	await expect(format('0: foo\n-0: bar\n', options)).rejects.toThrow(
		'Map keys must be unique'
	);
	await expect(format('1: foo\n0o1: bar\n', options)).rejects.toThrow(
		'Map keys must be unique'
	);
	await expect(format('1: foo\n0x1: bar\n', options)).rejects.toThrow(
		'Map keys must be unique'
	);
	await expect(format('1.0: foo\n1e0: bar\n', options)).rejects.toThrow(
		'Map keys must be unique'
	);
});

test('rejects equivalent numeric mapping keys in YAML 1.1 documents', async () => {
	const input = `%YAML 1.1
---
9007199254740993:00: foo
540431955284459580: bar
`;

	await expect(
		format(input, {
			parser: 'yaml',
			plugins: [pluginYAML],
		})
	).rejects.toThrow('Map keys must be unique');
});

test('reports YAML errors with source locations', async () => {
	const input = 'foo: [bar,baz\nqux: quux\n';

	const error = await getSyntaxError(
		format(input, {
			parser: 'yaml',
			plugins: [pluginYAML],
		})
	);

	expect(error.message).toMatchInlineSnapshot(`
		"Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:

		foo: [bar,baz
		qux: quux
		^
		"
	`);
	expect(error).toHaveProperty('loc', {
		end: { column: 2, line: 2 },
		start: { column: 1, line: 2 },
	});
	expect(error.cause).toBeInstanceOf(YAMLParseError);
	expect(error.cause).toHaveProperty('message', error.message);
});

test('reports YAML errors after `insertPragma` without source locations', async () => {
	const error = await getSyntaxError(
		format('foo: bar\nfoo: baz\n', {
			insertPragma: true,
			parser: 'yaml',
			plugins: [pluginYAML],
		})
	);

	expect(error.message).toMatchInlineSnapshot(`
		"[prettier-plugin-yaml] Failed to parse YAML:

		Map keys must be unique at line 4, column 1:

		foo: bar
		foo: baz
		^
		"
	`);
	expect(error).not.toHaveProperty('loc');
	expect(error.cause).toBeInstanceOf(YAMLParseError);
});

test.each([
	{ line: 3, pragma: '@prettier', prefix: '# @prettier\n' },
	{ line: 4, pragma: '@format', prefix: '# @format\n\n' },
])(
	'reports YAML error locations after an existing `$pragma` pragma',
	async ({ line, prefix }) => {
		const error = await getSyntaxError(
			format(`${prefix}foo: bar\nfoo: baz\n`, {
				insertPragma: true,
				parser: 'yaml',
				plugins: [pluginYAML],
			})
		);

		expect(error.cause).toHaveProperty('message', error.message);
		expect(error).toHaveProperty('loc', {
			end: { column: 2, line },
			start: { column: 1, line },
		});
	}
);

test('reports YAML errors without source locations after an ambiguous existing pragma', async () => {
	const pragma = '# @format\n\n';
	const input = `${pragma}foo: bar\nfoo: baz\n`;

	const error = await getSyntaxError(
		format(input, {
			insertPragma: true,
			parser: 'yaml',
			plugins: [pluginYAML],
			rangeEnd: input.length - pragma.length,
		})
	);

	expect(error.message).toMatchInlineSnapshot(`
		"[prettier-plugin-yaml] Failed to parse YAML:

		Map keys must be unique at line 4, column 1:

		foo: bar
		foo: baz
		^
		"
	`);
	expect(error).not.toHaveProperty('loc');
});

test('reports YAML errors without source locations after a custom `insertPragma`', async () => {
	const testPlugin: Plugin = {
		printers: {
			yaml: {
				...prettierPluginYAML.printers.yaml,
				insertPragma: (text) =>
					text.replace('# generator\n', '# @format\n#\n'),
			},
		},
	};

	const error = await getSyntaxError(
		format('# generator\nfoo: bar\nfoo: baz\n', {
			insertPragma: true,
			parser: 'yaml',
			plugins: [testPlugin, pluginYAML],
		})
	);

	expect(error.message).toMatchInlineSnapshot(`
		"[prettier-plugin-yaml] Failed to parse YAML:

		Map keys must be unique at line 4, column 1:

		foo: bar
		foo: baz
		^
		"
	`);
	expect(error).not.toHaveProperty('loc');
	expect(error.cause).toBeInstanceOf(YAMLParseError);
});

test.each([
	{
		input: '# @prettier\n\nfoo: bar\nfoo: baz\n',
		insertPragma: (text: string) =>
			text.replace('# generator\n', '# @format\n#\n'),
		line: 4,
		requirePragma: true,
	},
	{
		input: 'foo: bar\nfoo: baz\n',
		insertPragma: undefined,
		line: 2,
		requirePragma: false,
	},
])(
	'reports YAML errors with source locations when Prettier skips pragma insertion',
	async ({ input, insertPragma, line, requirePragma }) => {
		const testPlugin: Plugin = {
			printers: {
				yaml: {
					...prettierPluginYAML.printers.yaml,
					insertPragma,
				},
			},
		};

		const error = await getSyntaxError(
			format(input, {
				insertPragma: true,
				parser: 'yaml',
				plugins: [testPlugin, pluginYAML],
				requirePragma,
			})
		);

		expect(error.cause).toHaveProperty('message', error.message);
		expect(error).toHaveProperty('loc', {
			end: { column: 2, line },
			start: { column: 1, line },
		});
	}
);

test('formats YAML with parser warnings', async () => {
	const input = 'foo: !bar [baz,qux]\n';
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		yamlQuoteValues: true,
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"foo: !bar ["baz", "qux"]
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{ prefix: '', tag: '!!float' },
	{ prefix: '', tag: '!!int' },
	{ prefix: '%YAML 1.1\n---\n', tag: '!!timestamp' },
])('preserves strings with an explicit `$tag` tag', async ({ prefix, tag }) => {
	const input = `${prefix}foo: ${tag} "bar: baz"
qux: ${tag} "# Comment"
`;
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
	};

	const expectedOutput = await format(input, { parser: 'yaml' });
	const output = await format(input, options);

	expect(output).toBe(expectedOutput);
});

test.each([
	{ option: 'yamlQuoteValues', settings: { yamlQuoteValues: true } },
	{
		option: 'yamlQuoteValuesMatching',
		settings: { yamlQuoteValuesMatching: '^foo' },
	},
])(
	'gives `$option` precedence over literal block style',
	async ({ settings }) => {
		const input = 'foo: foo\n\n  bar\n';
		const baseline = {
			parser: 'yaml',
			plugins: [pluginYAML],
			yamlBlockStyle: 'literal' as const,
		};
		const options = { ...baseline, ...settings };

		const output = await format(input, options);

		await expect(format(input, baseline)).resolves.toBe(
			'foo: |-\n  foo\n  bar\n'
		);
		expect(output).toBe('foo: "foo\\nbar"\n');
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('quotes matching tagged strings and converts only untagged scalars to strings', async () => {
	const input = '!!int 12: !!bool true\n13: false\n!Ref foo: !!str bar\n';
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		yamlQuoteKeysMatching: '.*',
		yamlQuoteValuesMatching: '.*',
	};

	const output = await format(input, options);

	expect(output).toBe(
		'!!int 12: !!bool true\n"13": "false"\n!Ref "foo": !!str "bar"\n'
	);
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{
		context: 'a leading space',
		input: 'foo: !!int |2-\n   \t\n',
		output: 'foo: !!int " \\t"\n',
		settings: {},
	},
	{
		context: 'a leading space with single quotes enabled',
		input: 'foo: !!float |2-\n   \t\n',
		output: "foo: !!float ' \t'\n",
		settings: { singleQuote: true },
	},
	{
		context: 'an escaped tab in YAML 1.1 with single quotes enabled',
		input: '%YAML 1.1\n---\nfoo: !!int |2-\n   \t\n',
		output: '%YAML 1.1\n---\nfoo: !!int " \\t"\n',
		settings: { singleQuote: true },
	},
	{
		context: 'a tab after the block indentation',
		input: 'foo: !!int "- bar\\n\\tbaz\\nqux"\n',
		output: 'foo: !!int |-\n  - bar\n  \tbaz\n  qux\n',
		settings: {},
	},
	{
		context: 'a tab inside literal content',
		input: 'foo: !!int " bar\\tbaz\\nqux"\n',
		output: 'foo: !!int |2-\n   bar\tbaz\n  qux\n',
		settings: {},
	},
	{
		context: 'a tab in a header comment',
		input: 'foo: !!int "- bar\\nbaz" # foo\tbar\n',
		output: 'foo: !!int |- # foo\tbar\n  - bar\n  baz\n',
		settings: {},
	},
	{
		context: 'a tab inside plain text',
		input: 'foo: !!int "bar\\tbaz\\nqux"\n',
		output: 'foo: !!int bar\tbaz\n\n  qux\n',
		settings: {},
	},
	{
		context: 'a blank line before a tab',
		input: '%YAML 1.1\n---\nfoo: !!timestamp |2+\n   \n  \t\n',
		output: '%YAML 1.1\n---\nfoo: !!timestamp "\\ \\n\\t\\n"\n',
		settings: {},
	},
	{
		context: 'tabs in a folded block',
		input: 'foo: !!float >-\n  \t\n  \t\n  1\n',
		output: 'foo: !!float |-\n  \t\n  \t\n  1\n',
		settings: {},
	},
	{
		context: 'tabs in a set key',
		input: '!!set\n? !!int |-\n  \t\n  \t\n  foo\n',
		output: '!!set\n? !!int "\\t\\n\\t\\nfoo"\n',
		settings: { yamlBlockStyle: 'folded' as const },
	},
	{
		context: 'tabs in a bare mapping key',
		input: '? !!int |-\n  \t\n  \t\n  foo\n',
		output: '!!int "\\t\\n\\t\\nfoo":\n',
		settings: { yamlBlockStyle: 'folded' as const },
	},
	{
		context: 'tabs when folding a literal block',
		input: 'foo: !!float |-\n  \t\n  \t\n  1\n',
		output: 'foo: !!float "\\t\\n\\t\\n1"\n',
		settings: { yamlBlockStyle: 'folded' as const },
	},
])(
	'preserves $context in an unresolved tagged string',
	async ({ input, output: expectedOutput, settings }) => {
		const options = { parser: 'yaml', plugins: [pluginYAML], ...settings };
		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('keeps quotes stable for a YAML 1.1 block key with a leading space and comma', async () => {
	const input = '%YAML 1.1\n---\nfoo:\n  ? |2-\n     bar,baz\\c\n  : qux\n';
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		singleQuote: true,
		tabWidth: 4,
	};
	const output = await format(input, options);

	expect(output).toBe('%YAML 1.1\n---\nfoo:\n    " bar,baz\\\\c": qux\n');
	await expect(format(output, options)).resolves.toBe(output);
	expect(parseYAML(output)).toStrictEqual(parseYAML(input));
});

test('leaves an omitted YAML 1.2 flow value empty before a comma', async () => {
	const input = '{ foo: , bar: baz }\n';
	const options = { parser: 'yaml', plugins: [pluginYAML] };
	const output = await format(input, options);

	expect(output).toBe('{ foo, bar: baz }\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test('quotes long YAML 1.2 flow keys without applying the YAML 1.1 limit', async () => {
	const warn = spyOnWarnings();
	const key = 'a'.repeat(1030);
	const input = `{ ${key}: foo }\n`;
	const options = {
		parser: 'yaml',
		plugins: [pluginYAML],
		printWidth: 2000,
		yamlQuoteKeys: true,
	};
	const output = await format(input, options);

	expect(output).toBe(`{ "${key}": foo }\n`);
	await expect(format(output, options)).resolves.toBe(output);
	expect(warn).not.toHaveBeenCalled();
});

test('restyles strings with a custom or unresolved built-in tag', async () => {
	const input = '- !foo "bar\\nbaz"\n- !!int "bar\\nbaz"\n';
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		yamlBlockStyle: 'literal' as const,
	};

	const output = await format(input, options);

	expect(output).toMatchInlineSnapshot(`
		"- !foo |-
		  bar
		  baz
		- !!int |-
		  bar
		  baz
		"
	`);
	await expect(format(output, options)).resolves.toBe(output);
	expect(parseYAML(output)).toStrictEqual(parseYAML(input));
});

test.each([
	{
		input: '{ foo: bar\n\n    baz }\n',
		options: { yamlBlockStyle: 'folded' },
		output: '{ foo: bar\n\n    baz }\n',
	},
	{
		input: '{ foo: "bar\\nbaz" }\n',
		options: { yamlBlockStyle: 'literal' },
		output: '{ foo: bar\n\n    baz }\n',
	},
	{
		input: 'foo:\n  bar: { baz: qux\n\n      quux }\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo:\n  bar: { baz: qux\n\n        quux }\n',
	},
	{
		input: 'foo: [\n  bar\n\n  baz,\n]\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: [\n    bar\n\n    baz,\n  ]\n',
	},
	{
		input: 'foo:\n  - { bar: baz\n\n      qux }\n  - quux: baz\n\n      qux\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo:\n  - { bar: baz\n\n        qux }\n  - quux: |-\n      baz\n      qux\n',
	},
	{
		input: '{ foo: bar\n\n    baz }\n',
		options: { yamlBlockStyle: 'literal', yamlQuoteValues: true },
		output: '{ foo: "bar\\nbaz" }\n',
	},
	{
		input: '{ foo: bar\n\n    baz }\n',
		options: { yamlBlockStyle: 'literal', yamlCollectionStyle: 'block' },
		output: 'foo: |-\n  bar\n  baz\n',
	},
] as const)(
	'applies `yamlBlockStyle` only outside flow collections in the output',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('keeps quotes when a line in a multi-line string ends with a colon', async () => {
	const input = 'message: "Error:\\nsomething failed"\n';

	const expectedOutput = await format(input, { parser: 'yaml' });
	const output = await format(input, {
		parser: 'yaml',
		plugins: [pluginYAML],
	});

	expect(output).toBe(expectedOutput);
});

test.each([
	{
		context:
			'a root key starting with a document marker when Prettier adds `?`',
		input: '"--- foo":\n',
		options: { proseWrap: 'always' },
		output: '? "--- foo"\n',
	},
	{
		context:
			'a root key starting with a document marker when Prettier drops `?`',
		input: '? "--- foo"\n',
		options: {},
		output: '"--- foo":\n',
	},
	{
		context: 'a document end marker in a key when switching to block style',
		input: '{ "... foo" }\n',
		options: { yamlCollectionStyle: 'block' },
		output: '"... foo":\n',
	},
	{
		context: 'a multi-line marker key with an omitted value and a comment',
		input: '? "---\\nfoo" # Comment 1\n  # Comment 2\n',
		options: {},
		output: '? ---\n\n  foo\n  # Comment 1\n  # Comment 2\n',
	},
	{
		context: '`---` inside a root key without unnecessary quotes',
		input: '"foo---bar": 1\n',
		options: {},
		output: 'foo---bar: 1\n',
	},
	{
		context: '`...` inside a root key without unnecessary quotes',
		input: '"foo...bar": 1\n',
		options: {},
		output: 'foo...bar: 1\n',
	},
	{
		context: 'a marker in a nested mapping key without unnecessary quotes',
		input: 'foo:\n  "--- bar": baz\n',
		options: {},
		output: 'foo:\n  --- bar: baz\n',
	},
	{
		context:
			'a marker in an ordered mapping key without unnecessary quotes',
		input: '!!omap\n- "--- foo": bar\n',
		options: {},
		output: '!!omap\n- --- foo: bar\n',
	},
	{
		context: 'a marker in a set member without unnecessary quotes',
		input: '!!set\n? "--- foo"\n',
		options: {},
		output: '!!set\n? --- foo\n',
	},
	{
		context: 'a marker in a flow mapping key without unnecessary quotes',
		input: '{ "--- foo": bar }\n',
		options: {},
		output: '{ --- foo: bar }\n',
	},
	{
		context: 'a key’s leading `U+FEFF` when all values are omitted',
		input: '{ \uFEFFfoo, foo }\n',
		options: { yamlCollectionStyle: 'block' },
		output: '"\uFEFFfoo":\nfoo:\n',
	},
	{
		context: 'distinct keys after a flow mapping becomes a block mapping',
		input: '{ \uFEFFfoo: bar, foo: baz }\n',
		options: { yamlCollectionStyle: 'block' },
		output: '"\uFEFFfoo": bar\nfoo: baz\n',
	},
	{
		context: 'a key’s leading `U+FEFF` when a comment forces block style',
		input: '{ \uFEFFfoo: bar, # Comment\n  baz: qux }\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '"\uFEFFfoo": bar # Comment\nbaz: qux\n',
	},
	{
		context: 'a leading line feed in a double-quoted value with a comment',
		input: 'foo: "\\nbar" # Comment\n',
		options: {},
		output: 'foo: "\\nbar" # Comment\n',
	},
	{
		context: 'a leading line feed in a single-quoted value with a comment',
		input: "foo: '\n\n  bar' # Comment\n",
		options: { singleQuote: true },
		output: 'foo: "\\nbar" # Comment\n',
	},
	{
		context: 'a space and tab on the first blank line of a quoted value',
		input: 'foo: " \\t\\nbar" # Comment\n',
		options: {},
		output: 'foo: " \\t\\nbar" # Comment\n',
	},
	{
		context: 'a leading line feed in a `!!set` key with a comment',
		input: '!!set\n? "\\nbar" # Comment\n',
		options: {},
		output: '!!set\n? "\\nbar" # Comment\n',
	},
	{
		context:
			'a leading line feed in a flow mapping with `singleQuote` enabled',
		input: '{foo: "\\nbar" # Comment\n}\n',
		options: { singleQuote: true },
		output: "{ foo: '\n\n    bar' } # Comment\n",
	},
	{
		context:
			'a leading line feed when a value without a comment becomes a block scalar',
		input: 'foo: "\\nbar"\n',
		options: {},
		output: 'foo: |-\n\n  bar\n',
	},
	{
		context: 'a multi-line comment after a line feed with an anchored key',
		input: 'foo:\n  &key bar: "\\n" # Comment 1\n\n    # Comment 2\n',
		options: {},
		output: 'foo:\n  &key bar: "\\n" # Comment 1 # Comment 2\n',
	},
	{
		context:
			'a multi-line comment after a leading line feed with a tagged key',
		input: 'foo:\n  !!str bar: "\\nbar" # Comment 1\n    # Comment 2\n',
		options: {},
		output: 'foo:\n  !!str bar: "\\nbar" # Comment 1 # Comment 2\n',
	},
	{
		context: 'line breaks in a value comment after an ordinary key',
		input: 'foo:\n  bar: "\\n" # Comment 1\n    # Comment 2\n',
		options: {},
		output: 'foo:\n  bar:\n    "\\n"\n    # Comment 1\n    # Comment 2\n',
	},
	{
		context:
			'an omitted value after a commented block key with flow style requested',
		input: '? |- # Comment\n  foo\n:\nbar: 1\n',
		options: { yamlCollectionStyle: 'flow' },
		output: 'foo: # Comment\nbar: 1\n',
	},
	{
		context: 'both comments when adding `null` after a multi-line key',
		input: '? "foo\\nbar" # Comment 1\n  # Comment 2\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '"foo\\nbar":\n  null\n  # Comment 1\n  # Comment 2\n',
	},
	{
		context: 'an empty block value after a commented block key',
		input: '? |- # Comment\n  foo\n: |\nbar: 1\n',
		options: {},
		output: 'foo:\n  # Comment\n  |\n\nbar: 1\n',
	},
	{
		context: 'an empty `!!binary` block after a commented block key',
		input: '? |- # Comment\n  foo\n: !!binary |\nbar: 1\n',
		options: {},
		output: 'foo:\n  # Comment\n  !!binary |\n\nbar: 1\n',
	},
	{
		context: 'a leading line feed after a commented folded key',
		input: '? >- # Comment\n  foo\n: "\\nbar"\n',
		options: {},
		output: 'foo:\n  # Comment\n  |-\n\n  bar\n',
	},
	{
		context: 'a commented empty block key in flow style',
		input: '? |- # Comment\n: "\\nbar"\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '{ "":\n    # Comment\n    "\\nbar" }\n',
	},
	{
		context: 'a value’s leading comment when the block key has none',
		input: '? |-\n  foo\n:\n  # Comment\n  bar\n',
		options: {},
		output: 'foo:\n  # Comment\n  bar\n',
	},
	{
		context: 'the order of comments on a block key and its value',
		input: '? |- # Comment 1\n  foo\n: # Comment 2\n  |\n  bar\n',
		options: {},
		output: 'foo:\n  # Comment 1\n  # Comment 2\n  |\n  bar\n',
	},
	{
		context:
			'an inline `prettier-ignore` on a block key without activating it',
		input: '? |- # prettier-ignore\n  foo\n: |\nbar: 1\n',
		options: { yamlQuoteKeys: true },
		output: '"foo": "" # prettier-ignore\n"bar": 1\n',
	},
	{
		context: 'an inline ignore marker on a nested YAML 1.1 flow collection',
		input: '%YAML 1.1\n---\nfoo:\n  &key bar: [{baz: , qux: quux}] # prettier-ignore\n',
		options: { yamlCollectionStyle: 'block' },
		output: '%YAML 1.1\n---\nfoo:\n  &key bar: [{ baz: null, qux: quux }] # prettier-ignore\n',
	},
	{
		context: 'an inline ignore marker after an anchored key’s sequence',
		input: 'foo:\n  &key bar: [baz] # prettier-ignore\n  qux:\n    quux: 1\n',
		options: { yamlCollectionStyle: 'block', tabWidth: 4 },
		output: 'foo:\n    &key bar: [baz] # prettier-ignore\n    qux:\n        quux: 1\n',
	},
	{
		context: 'an inline ignore marker after a tagged key’s empty map',
		input: 'foo:\n  !!str bar: {} # prettier-ignore\n  baz:\n    qux: 1\n',
		options: { yamlCollectionStyle: 'flow', tabWidth: 4 },
		output: 'foo:\n    !!str bar: {} # prettier-ignore\n    baz: { qux: 1 }\n',
	},
	{
		context: 'an inline ignore comment when the value has its own comment',
		input: '? |- # prettier-ignore\n  foo\n: bar # Comment\nbaz: "qux"\n',
		options: {},
		output: 'foo: bar # prettier-ignore # Comment\nbaz: qux\n',
	},
	{
		context: 'an inline ignore comment when a pattern quotes a block value',
		input: '? |- # prettier-ignore\n  foo\n: |-\n  bar\n  baz\nqux: "quux"\n',
		options: { yamlQuoteValuesMatching: '^bar' },
		output: 'foo: "bar\\nbaz" # prettier-ignore\nqux: quux\n',
	},
	{
		context: 'an inline ignore comment with a multi-line value comment',
		input: 'foo:\n  ? &key |- # prettier-ignore\n    bar\n  : "\\n" # Comment 1\n\n    # Comment 2\n',
		options: {},
		output: 'foo:\n  &key bar: "\\n" # prettier-ignore # Comment 1 # Comment 2\n',
	},
	{
		context:
			'a leading blank line after an inline ignore comment with an explicit block style',
		input: '? |- # prettier-ignore\n  foo\n: |-\n\n  bar\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: "\\nbar" # prettier-ignore\n',
	},
	{
		context:
			'a multi-line comment when an inline ignore marker moves to the value',
		input: '? |- # prettier-ignore\n  foo\n: bar # Comment 1\n    # Comment 2\n',
		options: {},
		output: 'foo: bar # prettier-ignore # Comment 1 # Comment 2\n',
	},
	{
		context:
			'a leading blank line when an inline ignore marker shares a comment line',
		input: 'foo: "\\nbar" # prettier-ignore # Comment\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: "\\nbar" # prettier-ignore # Comment\n',
	},
	{
		context:
			'a leading blank line when another comment follows an inline ignore marker',
		input: 'foo: "\\nbar" # prettier-ignore\u00A0\n  # Comment\n',
		options: { yamlBlockStyle: 'folded' },
		output: 'foo:\n  "\\nbar"\n  # prettier-ignore\u00A0\n  # Comment\n',
	},
	{
		context: 'an inline ignore comment before a quoted leading line feed',
		input: '? |- # prettier-ignore\n  foo\n: "\\nbar"\n',
		options: {},
		output: 'foo: "\\nbar" # prettier-ignore\n',
	},
	{
		context: 'the header of a folded value after an inline ignore comment',
		input: '? |- # prettier-ignore\n  foo\n: >-\n  bar\n\n  baz\n',
		options: {},
		output: 'foo: >- # prettier-ignore\n  bar\n\n  baz\n',
	},
	{
		context: 'header comments on empty and non-empty block values',
		input: 'foo: !!int > # Comment 1\nbar: | # Comment 2\n  baz\n',
		options: {},
		output: 'foo: !!int "" # Comment 1\nbar: | # Comment 2\n  baz\n',
	},
	{
		context: 'unbroken Base64 in a plain `!!binary` value',
		input: 'foo: !!binary YWJjZGVmZ2hpamtsbW5vcA==\n',
		options: {},
		output: 'foo: !!binary YWJjZGVmZ2hpamtsbW5vcA==\n',
	},
	{
		context: 'unbroken Base64 when switching to double quotes',
		input: "foo: !!binary 'YWJjZGVmZ2hpamtsbW5vcA=='\n",
		options: {},
		output: 'foo: !!binary "YWJjZGVmZ2hpamtsbW5vcA=="\n',
	},
	{
		context: 'unbroken Base64 when switching to single quotes',
		input: 'foo: !!binary "YWJjZGVmZ2hpamtsbW5vcA=="\n',
		options: { singleQuote: true },
		output: "foo: !!binary 'YWJjZGVmZ2hpamtsbW5vcA=='\n",
	},
	{
		context: 'literal style when joining wrapped `!!binary` content',
		input: 'foo: !!binary |\n  YWJjZGVmZ2hp\n  amtsbW5vcA==\n',
		options: {},
		output: 'foo: !!binary |-\n  YWJjZGVmZ2hpamtsbW5vcA==\n',
	},
	{
		context: 'header comments on empty and non-empty `!!binary` blocks',
		input: 'foo: !!binary |+ # Comment 1\n\nbar: !!binary > # Comment 2\n  Zm9v\n',
		options: {},
		output: 'foo: !!binary "" # Comment 1\nbar: !!binary >- # Comment 2\n  Zm9v\n',
	},
	{
		context: 'a header comment on an empty `!!binary` key',
		input: '? !!binary | # Comment\n',
		options: {},
		output: '? !!binary "" # Comment\n',
	},
	{
		context: 'empty block strings with and without header comments',
		input: '- !!float | # Comment 1\n- > # Comment 2\n- >\n',
		options: {},
		output: '- !!float "" # Comment 1\n- "" # Comment 2\n- >\n',
	},
	{
		context: 'a header comment on an empty YAML 1.1 `!!timestamp` block',
		input: '%YAML 1.1\n---\n!!timestamp | # Comment\n',
		options: { yamlBlockStyle: 'folded' },
		output: '%YAML 1.1\n---\n!!timestamp "" # Comment\n',
	},
	{
		context: 'a root string followed by a comment',
		input: '"\\n"\n# Comment\n',
		options: {},
		output: '"\\n"\n# Comment\n',
	},
	{
		context: 'a root string with both inline and document comments',
		input: '"foo\\n\\n" # Comment 1\n# Comment 2\n',
		options: {},
		output: '"foo\\n\\n" # Comment 1\n\n# Comment 2\n',
	},
	{
		context: 'a comment before the next document',
		input: '"foo: bar\\nbaz"\n\n# Comment\n\n---\nqux: 1\n',
		options: {},
		output: '|-\n  foo: bar\n  baz\n...\n# Comment\n---\nqux: 1\n',
	},
	{
		context: 'a root string starting with a document marker',
		input: '"---"\n\n# Comment\n\n---\nbar: 1\n',
		options: {},
		output: '|-\n  ---\n...\n# Comment\n---\nbar: 1\n',
	},
	{
		context:
			'a separate comment after a nested block with one final line break',
		input: 'foo: |\n  bar\n# Comment\n---\nbaz: 1\n',
		options: {},
		output: 'foo: |\n  bar\n\n\n# Comment\n---\nbaz: 1\n',
	},
	{
		context: 'YAML 1.1 pair properties without a style request',
		input: '%YAML 1.1\n---\n!!pairs [ { &key foo: bar } ]\n',
		options: {},
		output: '%YAML 1.1\n---\n!!pairs\n- &key foo: bar\n',
	},
	{
		context: 'flow style with a comment on a written null',
		input: '{ foo: null # Comment\n, bar: 1 }\n',
		options: {},
		output: '{\n  foo: null, # Comment\n  bar: 1,\n}\n',
	},
	{
		context: 'flow style with a comment on an anchored empty value',
		input: '{ foo: &value # Comment\n, bar: 1 }\n',
		options: {},
		output: '{\n  foo: &value , # Comment\n  bar: 1,\n}\n',
	},
	{
		context: 'flow style with a comment on a tagged empty value',
		input: '{ foo: !!null # Comment\n, bar: 1 }\n',
		options: {},
		output: '{\n  foo: !!null , # Comment\n  bar: 1,\n}\n',
	},
	{
		context: 'a YAML 1.1 pair with no value or colon',
		input: '%YAML 1.1\n---\n!!pairs [ &key foo ]\n',
		options: {},
		output: '%YAML 1.1\n---\n!!pairs [? &key foo]\n',
	},
	{
		context: 'a bare flow key with two comment lines',
		input: '{ foo # Comment 1\n # Comment 2\n, bar: 1 }\n',
		options: {},
		output: '{\n  foo,\n  # Comment 1\n  # Comment 2\n  bar: 1,\n}\n',
	},
	{
		context:
			'an ignore marker after a mapping with a commented empty value',
		input: '&key foo: { bar: # Comment\n  , baz: 1 } # prettier-ignore\nqux: 1\n',
		options: {},
		output: '&key foo:\n  bar: # Comment\n  baz: 1\n# prettier-ignore\nqux: 1\n',
	},
	{
		context: 'a standalone ignore marker after a pair in block style',
		input: '%YAML 1.1\n---\nfoo: !!pairs\n  - &key bar: 1\n  # prettier-ignore\nbaz: 1\n',
		options: {},
		output: '%YAML 1.1\n---\nfoo: !!pairs\n  - &key bar: 1\n  # prettier-ignore\nbaz: 1\n',
	},
	{
		context: 'an inline ignore marker on a nested sequence item',
		input: '%YAML 1.1\n---\n&root foo: !!pairs [ { &key bar: [baz] } ] # prettier-ignore\nqux: 1\n',
		options: { yamlCollectionStyle: 'block' },
		output: '%YAML 1.1\n---\n&root foo: !!pairs\n  - &key bar:\n      - baz # prettier-ignore\nqux: 1\n',
	},
	{
		context: 'an inline ignore marker on the last set member',
		input: '%YAML 1.1\n---\n&root foo: !!pairs [ { &key bar: !!set {baz: null} } ] # prettier-ignore\nqux:\n  quux: 1\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '%YAML 1.1\n---\n&root foo: !!pairs\n  - &key bar: !!set\n      ? baz # prettier-ignore\nqux: { quux: 1 }\n',
	},
	{
		context: 'empty tagged strings in block, plain and quoted styles',
		input: '- !!str |\n- !!str >\n- !!seq\n- !!seq ""\n',
		options: {},
		output: '- !!str |\n\n- !!str >\n\n- !!seq ""\n- !!seq ""\n',
	},
	{
		context: 'an omitted string key with a sequence tag in block output',
		input: 'foo: { !!seq : 1 }\n',
		options: { yamlCollectionStyle: 'block' },
		output: 'foo:\n  !!seq "": 1\n',
	},
	{
		context: 'an empty string key with a sequence tag',
		input: 'foo:\n  !!seq "" : 1\n',
		options: {},
		output: 'foo:\n  !!seq "": 1\n',
	},
	{
		context: 'a comment on an empty flow value',
		input: '{ foo: 1, bar:\n  # Comment\n}\n',
		options: {},
		output: 'foo: 1\nbar: # Comment\n',
	},
	{
		context: 'comments on the last empty value in a flow pair',
		input: '!!pairs [ foo: 1, bar:\n  # Comment 1\n  # Comment 2\n]\n',
		options: {},
		output: '!!pairs\n- foo: 1\n- bar:\n    # Comment 1\n    # Comment 2\n',
	},
	{
		context: 'a bare key with a comment before a blank line',
		input: 'foo:\n  ? bar # Comment\n\nbaz: 1\n',
		options: {},
		output: 'foo:\n  bar: null # Comment\nbaz: 1\n',
	},
	{
		context: 'an ignore marker after a pair with a nested flow sequence',
		input: '%YAML 1.1\n---\n&root foo: !!pairs [ { &key bar: 1 }, baz: [1, !!null ""] ] # prettier-ignore\nqux: 1\n',
		options: {},
		output: '%YAML 1.1\n---\n&root foo: !!pairs\n  - &key bar: 1\n  - baz: [1, !!null ] # prettier-ignore\nqux: 1\n',
	},
	{
		context: 'a comment on a sequence of pairs after a final block scalar',
		input: '%YAML 1.1\n---\n!!str foo: !!pairs [ { &key bar: "baz\\n\\n" } ] # Comment\n---\nqux\n',
		options: {},
		output: '%YAML 1.1\n---\n!!str foo: !!pairs\n  - &key bar: |+\n      baz\n\n... # Comment\n%YAML 1.1\n---\nqux\n',
	},
	{
		context:
			'flow style after moving a comment past the document end marker',
		input: 'foo: [ "bar\\n\\n" ] # Comment\n---\nbaz\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '{ foo: ["bar\\n\\n"] }\n... # Comment\n---\nbaz\n',
	},
	{
		context: 'an inline ignore marker after nested collection comments',
		input: 'foo: [[ "bar\\n\\n" ] # Comment\n] # prettier-ignore\n---\nbaz:\n  qux: quux\n',
		options: { tabWidth: 4, yamlCollectionStyle: 'block' },
		output: 'foo:\n    - - |+\n          bar\n\n... # Comment # prettier-ignore\n---\nbaz:\n    qux: quux\n',
	},
	{
		context: 'the order of nested comments before a document boundary',
		input: 'foo: [ [ "bar\\n\\n" ] # Comment 1\n ] # Comment 2\n# Comment 3\n---\nbaz\n',
		options: { yamlCollectionStyle: 'block' },
		output: 'foo:\n  - - |+\n      bar\n\n...\n# Comment 1\n# Comment 2\n# Comment 3\n---\nbaz\n',
	},
	{
		context:
			'a comment protected by a closing brace before an empty document',
		input: '{ foo: "bar\\nbaz" # Comment 1\n}\n---\n# Comment 2\n',
		options: {},
		output: '{ foo: bar\n\n    baz } # Comment 1\n...\n---\n# Comment 2\n',
	},
	{
		context: 'a comment protected by a nested flow sequence',
		input: 'foo: [ [ "bar\\n\\n" ] ] # Comment\n---\nbaz\n',
		options: { yamlCollectionStyle: 'flow' },
		output: 'foo:\n  - ["bar\\n\\n"]\n  # Comment\n---\nbaz\n',
	},
	{
		context: 'a trailing collection comment before a document boundary',
		input: '[ "foo\\n\\n" ] # Comment\n---\nbar\n',
		options: { yamlCollectionStyle: 'block' },
		output: '- |+\n  foo\n\n... # Comment\n---\nbar\n',
	},
	{
		context: 'both collection and document comments after a block scalar',
		input: '[ "foo\\n\\n" ] # Comment 1\n# Comment 2\n---\nbar\n',
		options: { yamlCollectionStyle: 'block' },
		output: '- |+\n  foo\n\n...\n# Comment 1\n# Comment 2\n---\nbar\n',
	},
	{
		context: 'two final line breaks in a map before a document comment',
		input: 'foo: "bar\\n\\n"\n# Comment\n---\nbaz: 1\n',
		options: {},
		output: 'foo: |+\n  bar\n\n... # Comment\n---\nbaz: 1\n',
	},
	{
		context:
			'a space on the last line of a block before a document comment',
		input: 'foo: "bar\\n \\n"\n# Comment\n---\nbaz: 1\n',
		options: {},
		output: 'foo: |+\n  bar\n   \n... # Comment\n---\nbaz: 1\n',
	},
	{
		context: 'a trailing tab before a line break and a document comment',
		input: '- "foo\\t\\n"\n# Comment\n---\nbar: 1\n',
		options: {},
		output: '- |\n  foo\t\n... # Comment\n---\nbar: 1\n',
	},
	{
		context: 'a trailing space in a block without a final line break',
		input: 'foo: |-\n  bar \n# Comment\n---\nbaz: 1\n',
		options: {},
		output: 'foo: |-\n  bar \n... # Comment\n---\nbaz: 1\n',
	},
	{
		context: 'a binary block before a document comment',
		input: '!!binary |\n  Zm9v\n\n# Comment\n\n---\nbar: 1\n',
		options: {},
		output: '!!binary |-\n  Zm9v\n...\n# Comment\n---\nbar: 1\n',
	},
	{
		context:
			'a quoted value converted to a block before a comment-only document',
		input: '- "foo\\nbar"\n---\n# Comment\n',
		options: { yamlBlockStyle: 'literal' },
		output: '- |-\n  foo\n  bar\n...\n---\n# Comment\n',
	},
	{
		context:
			'a root string starting with a document marker before a comment-only document',
		input: '"---foo"\n---\n# Comment\n',
		options: {},
		output: '|-\n  ---foo\n...\n---\n# Comment\n',
	},
	{
		context:
			'a block’s trailing blank line before an empty sequence and a comment-only document',
		input: '- |+\n  foo\n\n- []\n---\n# Comment\n',
		options: {},
		output: '- |+\n  foo\n\n- []\n---\n# Comment\n',
	},
	{
		context: 'a sequence’s final block before a comment-only document',
		input: '- |-\n  foo\n  bar\n---\n# Comment\n',
		options: {},
		output: '- |-\n  foo\n  bar\n...\n---\n# Comment\n',
	},
	{
		context: 'a block before a tagged empty document with a comment',
		input: '- |-\n  foo\n  bar\n---\n!!null "" # Comment\n',
		options: {},
		output: '- |-\n  foo\n  bar\n...\n---\n!!null\n# Comment\n',
	},
	{
		context: 'a comment above a quoted empty root in the next document',
		input: '- |-\n  foo\n---\n# Comment\n!!null ""\n',
		options: {},
		output: '- |-\n  foo\n...\n---\n!!null\n# Comment\n',
	},
	{
		context: 'a comment below a quoted empty root in the next document',
		input: '|\n  foo\n---\n!!null ""\n# Comment\n',
		options: {},
		output: '|\n  foo\n...\n---\n!!null\n# Comment\n',
	},
	{
		context: 'a comment between a quoted empty root and a third document',
		input: '|\n  foo\n---\n!!null ""\n\n# Comment\n---\nbar: 1\n',
		options: {},
		output: '|\n  foo\n...\n---\n!!null\n# Comment\n---\nbar: 1\n',
	},
	{
		context: 'a single-line block before a document comment',
		input: '|-\n  foo\n\n# Comment\n\n---\nbar: 1\n',
		options: {},
		output: '|-\n  foo\n...\n# Comment\n---\nbar: 1\n',
	},
	{
		context: 'a line break in a map before a document comment',
		input: 'foo: "\\n"\n# Comment\n---\nbar: 1\n',
		options: {},
		output: 'foo: |+\n\n... # Comment\n---\nbar: 1\n',
	},
	{
		context: 'a line break in a sequence before a document comment',
		input: '- "\\n"\n# Comment\n---\nbar: 1\n',
		options: {},
		output: '- |+\n\n... # Comment\n---\nbar: 1\n',
	},
	{
		context: 'a folded string before a comment',
		input: '"foo: bar\\nbaz"\n\n# Comment\n\n---\nqux: 1\n',
		options: { yamlBlockStyle: 'folded' },
		output: '>-\n  foo: bar\n\n  baz\n...\n# Comment\n---\nqux: 1\n',
	},
	{
		context: 'a blank line before a trailing document comment',
		input: '"\\n"\n# Comment\n---\nbar: 1\n',
		options: {},
		output: '|+\n\n... # Comment\n---\nbar: 1\n',
	},
	{
		context:
			'a comment after an empty sequence following a multi-line document',
		input: '"foo\\nbar"\n---\n[]\n# Comment\n---\nbaz: 1\n',
		options: {},
		output: 'foo\n\nbar\n---\n[]\n...\n# Comment\n---\nbaz: 1\n',
	},
	{
		context: 'escaped `U+0085` in YAML 1.1 keys and values',
		input: '%YAML 1.1\n---\n"foo\\Nbar": "baz\\N#qux"\n',
		options: {},
		output: '%YAML 1.1\n---\n"foo\\Nbar": "baz\\N#qux"\n',
	},
	{
		context: 'a sequence tag on a string starting with a dash',
		input: 'foo: !!seq "-\\nbar"\n',
		options: {},
		output: 'foo: !!seq "-\\nbar"\n',
	},
	{
		context: 'a colon before a line break in a tagged string in flow style',
		input: '- !!seq "foo:\\nbar"\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '[!!seq "foo:\\nbar"]\n',
	},
	{
		context: 'a space before a line break in a string tagged as a mapping',
		input: 'foo: !!map " \\n"\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: !!map "\\ \\n"\n',
	},
	{
		context: 'literal style for a string that carries a sequence tag',
		input: 'foo: !!seq "bar\\n"\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: !!seq |\n  bar\n',
	},
	{
		context: 'a tagged multi-line key with an omitted value',
		input: '!!seq "foo:\\nbar":\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '{ !!seq "foo:\\nbar" }\n',
	},
	{
		context: 'tabs on separate lines when folding a tagged string',
		input: 'foo: !!seq "\\t\\n\\t\\n1"\n',
		options: { yamlBlockStyle: 'folded' },
		output: 'foo: !!seq "\\t\\n\\t\\n1"\n',
	},
	{
		context: 'tabs on separate lines when folding a tagged literal block',
		input: 'foo: !!seq |\n  \t\n  \t\n  1\n',
		options: { yamlBlockStyle: 'folded' },
		output: 'foo: !!seq "\\t\\n\\t\\n1\\n"\n',
	},
	{
		context: 'a comment after a percent sign following a line separator',
		input: '"\\L%"\n--- # Comment\n',
		options: {},
		output: '|-\n  \u2028%\n...\n---\n# Comment\n',
	},
	{
		context:
			'a comment after a percent sign following a paragraph separator',
		input: '"\\P%"\n--- # Comment\n',
		options: {},
		output: '|-\n  \u2029%\n...\n---\n# Comment\n',
	},
	{
		context:
			'a comment after a document start marker following a line separator',
		input: '"\\L---"\n--- # Comment\n',
		options: {},
		output: '|-\n  \u2028---\n...\n---\n# Comment\n',
	},
	{
		context:
			'a comment after a document end marker following a line separator',
		input: '"\\L..."\n--- # Comment\n',
		options: {},
		output: '|-\n  \u2028...\n...\n---\n# Comment\n',
	},
	{
		context: 'an inline ignore marker when a timestamp key needs a tag',
		input: '%YAML 1.1\n---\nfoo:\n  2020-01-01\t12:00:00: { bar: 1 } # prettier-ignore\n  baz:\n    qux: 2\n',
		options: { yamlCollectionStyle: 'block', tabWidth: 4 },
		output: '%YAML 1.1\n---\nfoo:\n    !!timestamp "2020-01-01\\t12:00:00": { bar: 1 } # prettier-ignore\n    baz:\n        qux: 2\n',
	},
	{
		context: 'a flow value under a timestamp key that needs a tag',
		input: '%YAML 1.1\n---\nfoo:\n  2020-01-01\t12:00:00: { bar: 1 } # prettier-ignore\n  baz:\n    qux: 2\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '%YAML 1.1\n---\nfoo:\n  !!timestamp "2020-01-01\\t12:00:00": { bar: 1 } # prettier-ignore\n  baz: { qux: 2 }\n',
	},
	{
		context: 'a mapping and a multi-line string with the same custom tag',
		input: 'foo: !bar {baz: 1}\nqux: !bar |\n  quux\n  corge\n',
		options: {},
		output: 'foo: !bar { baz: 1 }\nqux: !bar |\n  quux\n  corge\n',
	},
	{
		context:
			'tagged strings beside an ordered mapping that registers their tag',
		input: 'foo: !!omap "-\\nbar"\nbaz: !!omap "?\\nqux"\nquux: !!omap [ corge: 1 ]\n',
		options: {},
		output: 'foo: !!omap "-\\nbar"\nbaz: !!omap "?\\nqux"\nquux: !!omap [corge: 1]\n',
	},
	{
		context:
			'plain YAML 1.1 values with a hash after an internal dash or question mark',
		input: '%YAML 1.1\n---\n["foo-#bar", "foo?#bar"]\n',
		options: {},
		output: '%YAML 1.1\n---\n[foo-#bar, foo?#bar]\n',
	},
	{
		context: 'a plain YAML 1.2 value containing `:#`',
		input: 'foo: "bar:#baz"\n',
		options: {},
		output: 'foo: bar:#baz\n',
	},
	{
		context: 'block style under a plain key with an inline ignore marker',
		input: 'foo:\n  bar: { baz: 1 } # prettier-ignore\n  qux:\n    quux: 2\n',
		options: { yamlCollectionStyle: 'block', tabWidth: 4 },
		output: 'foo:\n    bar:\n        baz: 1\n        # prettier-ignore\n    qux:\n        quux: 2\n',
	},
	{
		context:
			'a percent sign at the end of a word before a document with a comment',
		input: '"foo%"\n--- # Comment\n',
		options: {},
		output: 'foo%\n---\n# Comment\n',
	},
	{
		context: 'a line separator before text that starts with a letter',
		input: '"foo\\Lbar"\n--- # Comment\n',
		options: {},
		output: 'foo\u2028bar\n---\n# Comment\n',
	},
	{
		context: 'escaped `U+007F` in YAML 1.1',
		input: '%YAML 1.1\n---\nfoo: "\\x7f"\n',
		options: {},
		output: '%YAML 1.1\n---\nfoo: "\\x7f"\n',
	},
	{
		context: 'escaped `U+009F` in YAML 1.1',
		input: '%YAML 1.1\n---\nfoo: "\\x9f"\n',
		options: {},
		output: '%YAML 1.1\n---\nfoo: "\\x9f"\n',
	},
	{
		context:
			'a multi-line YAML 1.1 key when removing quotes in block style',
		input: '%YAML 1.1\n---\n? "foo\\nbar" # Comment\n',
		options: {},
		output: '%YAML 1.1\n---\n? foo\n\n  bar # Comment\n',
	},
	{
		context: 'quotes around a multi-line YAML 1.1 key containing `:#`',
		input: '%YAML 1.1\n---\n? "foo:#bar\\nbaz"\n: 1\n',
		options: {},
		output: '%YAML 1.1\n---\n"foo:#bar\\nbaz": 1\n',
	},
	{
		context: 'quotes around a single-line YAML 1.1 value containing `:#`',
		input: '%YAML 1.1\n---\nfoo: "bar:#baz"\n',
		options: {},
		output: '%YAML 1.1\n---\nfoo: "bar:#baz"\n',
	},
	{
		context: 'escaped YAML 1.1 controls in a string with a numeric tag',
		input: '%YAML 1.1\n---\nfoo: !!int "\\x7f\\x80\\x84\\x85\\x86\\x9f"\n',
		options: {},
		output: '%YAML 1.1\n---\nfoo: !!int "\\x7f\\x80\\x84\\N\\x86\\x9f"\n',
	},
	{
		context:
			'quotes around a hash after a colon or leading indicator in YAML 1.1',
		input: '%YAML 1.1\n---\n["foo:#bar", "-#bar", "?#bar", ":#bar", "foo#bar", "foo:bar#baz"]\n',
		options: {},
		output: '%YAML 1.1\n---\n["foo:#bar", "-#bar", "?#bar", ":#bar", foo#bar, foo:bar#baz]\n',
	},
	{
		context:
			'literal style for a YAML 1.1 value containing a colon followed by a hash',
		input: '%YAML 1.1\n---\nfoo: "bar:#baz\\nqux"\n',
		options: {},
		output: '%YAML 1.1\n---\nfoo: |-\n  bar:#baz\n  qux\n',
	},
	{
		context:
			'whitespace before a line feed when a hash rules out plain style in YAML 1.1',
		input: '%YAML 1.1\n---\nfoo: "\u3000\\nbar:#baz" # Comment\n',
		options: {},
		output: '%YAML 1.1\n---\nfoo: "\u3000\\nbar:#baz" # Comment\n',
	},
	{
		context: 'a literal `U+0085` in YAML 1.2',
		input: '%YAML 1.2\n---\nfoo: "bar\u0085baz"\n',
		options: {},
		output: '%YAML 1.2\n---\nfoo: "bar\u0085baz"\n',
	},
	{
		context: 'quotes around YAML 1.1 keys ending in a bracket or brace',
		input: '%YAML 1.1\n---\n"foo[":  1\n"foo]":  2\n"bar{":  3\n"bar}":  4\n',
		options: {},
		output: '%YAML 1.1\n---\n"foo[": 1\n"foo]": 2\n"bar{": 3\n"bar}": 4\n',
	},
	{
		context: 'plain style for a YAML 1.1 value with an accented letter',
		input: '%YAML 1.1\n---\nfoo:  café\n',
		options: {},
		output: '%YAML 1.1\n---\nfoo: café\n',
	},
	{
		context: 'YAML 1.1 line and paragraph separators in keys and values',
		input: '%YAML 1.1\n---\n"foo\\u2028bar": "baz\\u2029#qux"\n',
		options: {},
		output: '%YAML 1.1\n---\n"foo\\Lbar": "baz\\P#qux"\n',
	},
	{
		context: 'line separators as the YAML version changes',
		input: '%YAML 1.1\n---\nfoo: "bar\\Lbaz"\n---\nbar: "baz\\Pqux"\n...\n%YAML 1.2\n---\nfoo: "bar\\Lbaz"\n',
		options: { singleQuote: true },
		output: '%YAML 1.1\n---\nfoo: "bar\\Lbaz"\n...\n%YAML 1.1\n---\nbar: "baz\\Pqux"\n...\n%YAML 1.2\n---\nfoo: bar\u2028baz\n',
	},
	{
		context: 'YAML 1.1 line separators with literal block style',
		input: '%YAML 1.1\n---\nfoo: "bar\\u2028baz\\nqux"\n',
		options: { yamlBlockStyle: 'literal' },
		output: '%YAML 1.1\n---\nfoo: "bar\\Lbaz\\nqux"\n',
	},
	{
		context: 'a YAML 1.1 string that looks like a YAML 1.2 octal number',
		input: '%YAML 1.1\n---\nfoo: "0o17"\n',
		options: {},
		output: '%YAML 1.1\n---\nfoo: 0o17\n',
	},
	{
		context: 'the YAML 1.2 schema after an unused tag directive',
		input: '%YAML 1.1\n---\nfoo: 1\n...\n%TAG !e! tag:e,2000:\n---\nbar: "yes"\nbaz: 010\n',
		options: {},
		output: '%YAML 1.1\n---\nfoo: 1\n...\n%YAML 1.2\n---\nbar: yes\nbaz: 010\n',
	},
] as const)(
	'preserves $context',
	async ({ input, options: overrides, output: expectedOutput }) => {
		const options = {
			parser: 'yaml',
			plugins: [pluginYAML],
			...overrides,
		};
		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{ input: 'foo: " \\n"\n', options: {}, output: 'foo: "\\ \\n"\n' },
	{
		input: 'foo: " \\n\\t\\n" # Comment\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: "\\ \\n\\t\\n" # Comment\n',
	},
] as const)(
	'keeps quotes on strings of whitespace and line breaks',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: 'foo: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \\nbar"\n',
		output: 'foo: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\ \\nbar"\n',
	},
	{
		input: 'foo: "Prettier keeps this sentence on one line \\nbar"\n',
		output: 'foo: "Prettier keeps this sentence on one line\\ \\nbar"\n',
	},
])(
	'preserves a space before `\\n` in a long double-quoted string',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteValues: true,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{ input: '"\\uFEFFfoo": bar\n', options: {}, output: '"\uFEFFfoo": bar\n' },
	{ input: '"\\uFEFF"\n', options: {}, output: '"\uFEFF"\n' },
	{
		input: 'foo: bar\n"\\uFEFFbaz": qux\n',
		options: {},
		output: 'foo: bar\n"\uFEFFbaz": qux\n',
	},
	{
		input: '---\n"\\uFEFFfoo": bar\n',
		options: {},
		output: '---\n"\uFEFFfoo": bar\n',
	},
	{
		input: 'foo: "bar\\n\\uFEFFbaz"\n',
		options: {},
		output: 'foo: "bar\\n\uFEFFbaz"\n',
	},
	{
		input: 'foo: ["bar\\n\\uFEFFbaz"]\n',
		options: {},
		output: 'foo: ["bar\\n\uFEFFbaz"]\n',
	},
	{
		input: 'foo: "bar\\n\\uFEFFbaz"\n',
		options: { singleQuote: true },
		output: 'foo: "bar\\n\uFEFFbaz"\n',
	},
	{
		input: 'foo: "bar\\n\\uFEFFbaz"\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: "bar\\n\uFEFFbaz"\n',
	},
	{
		input: 'foo: "bar\\uFFFEbaz"\n',
		options: {},
		output: 'foo: "bar\uFFFEbaz"\n',
	},
	{
		input: '"foo\\uFFFFbar": baz\n',
		options: {},
		output: '"foo\uFFFFbar": baz\n',
	},
] as const)(
	'keeps quotes on strings containing `U+FEFF`, `U+FFFE`, or `U+FFFF`',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: 'foo: |-\n  bar\n  \uFEFFbaz\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '{ foo: "bar\\n\uFEFFbaz" }\n',
	},
	{
		input: 'foo: |-\n  bar\n  \uFEFFbaz\n',
		options: { singleQuote: true, yamlCollectionStyle: 'flow' },
		output: '{ foo: "bar\\n\uFEFFbaz" }\n',
	},
	{
		input: '? |-\n  foo\n  \uFEFFbar\n: baz\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '{ "foo\\n\uFEFFbar": baz }\n',
	},
	{
		input: '? |-\n  foo\n  \uFEFFbar\n: baz\n',
		options: { singleQuote: true, yamlCollectionStyle: 'flow' },
		output: '{ "foo\\n\uFEFFbar": baz }\n',
	},
] as const)(
	'double-quotes block scalars with `U+FEFF` when switching to flow style',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{ options: {} },
	{ options: { singleQuote: true } },
	{ options: { yamlBlockStyle: 'literal' } },
] as const)(
	'double-quotes plain scalars whose parsed value has a line break and `U+FEFF`',
	async ({ options }) => {
		const input = 'foo: bar\n\n  \uFEFFbaz\n';
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe('foo: "bar\\n\uFEFFbaz"\n');
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: "foo: 'bar\n\n  \uFEFFbaz'\n",
		options: {},
		output: 'foo: "bar\\n\uFEFFbaz"\n',
	},
	{
		input: "foo: 'bar\n\n  \uFEFFbaz'\n",
		options: { singleQuote: true },
		output: 'foo: "bar\\n\uFEFFbaz"\n',
	},
	{
		input: "? 'foo\n\n  \uFEFFbar'\n: baz\n",
		options: {},
		output: '"foo\\n\uFEFFbar": baz\n',
	},
	{
		input: "? 'foo\n\n  \uFEFFbar'\n: baz\n",
		options: { singleQuote: true },
		output: '"foo\\n\uFEFFbar": baz\n',
	},
] as const)(
	'switches from single to double quotes for a line break followed by `U+FEFF`',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('leaves `U+FEFF` unquoted in sets, flow keys, values, and the middle of keys', async () => {
	const options = { parser: 'yaml', plugins: [pluginYAML] };
	const set = '!!set\n? \uFEFFfoo\n? bar\n';
	const flow = '{ \uFEFFfoo: bar }\n';
	const value = 'foo: \uFEFFbar\n';
	const key = 'foo\uFEFFbar: baz\n';

	await expect(format(set, options)).resolves.toBe(set);
	await expect(format(flow, options)).resolves.toBe(flow);
	await expect(format(value, options)).resolves.toBe(value);
	await expect(format(key, options)).resolves.toBe(key);
});

test('leaves single-line plain values and literal blocks with `U+FEFF` unchanged', async () => {
	const options = { parser: 'yaml' as const, plugins: [pluginYAML] };
	const plainInput = 'foo: bar\uFEFFbaz\n';
	const blockInput = 'foo: |-\n  bar\n  \uFEFFbaz\n';

	await expect(format(plainInput, options)).resolves.toBe(plainInput);
	await expect(format(blockInput, options)).resolves.toBe(blockInput);
});

test.each([
	{
		input: 'foo: "bar\\n\u00A0baz"\n',
		options: {},
		output: 'foo: "bar\\n\u00A0baz"\n',
	},
	{
		input: 'foo: "bar\\n\u00A0baz"\n',
		options: { singleQuote: true },
		output: 'foo: "bar\\n\u00A0baz"\n',
	},
	{
		input: 'foo: ["bar\\n\u00A0baz"]\n',
		options: {},
		output: 'foo: ["bar\\n\u00A0baz"]\n',
	},
	{
		input: 'foo: ["bar\\n\u00A0baz"]\n',
		options: { singleQuote: true },
		output: 'foo: ["bar\\n\u00A0baz"]\n',
	},
	{
		input: 'foo: ["bar\\n\u00A0baz"]\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: ["bar\\n\u00A0baz"]\n',
	},
	{
		input: 'foo: "bar\u00A0\\nbaz"\n',
		options: {},
		output: 'foo: "bar\u00A0\\nbaz"\n',
	},
	{
		input: 'foo: "bar\u00A0\\nbaz"\n',
		options: { singleQuote: true },
		output: 'foo: "bar\u00A0\\nbaz"\n',
	},
	{
		input: 'foo: ["bar\u00A0\\nbaz"]\n',
		options: {},
		output: 'foo: ["bar\u00A0\\nbaz"]\n',
	},
	{
		input: 'foo: ["bar\u00A0\\nbaz"]\n',
		options: { singleQuote: true },
		output: 'foo: ["bar\u00A0\\nbaz"]\n',
	},
	{
		input: 'foo: ["bar\u00A0\\nbaz"]\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: ["bar\u00A0\\nbaz"]\n',
	},
	{
		input: 'foo: "bar\\n\u2028baz"\n',
		options: {},
		output: 'foo: "bar\\n\u2028baz"\n',
	},
	{
		input: 'foo: "bar\\n\u3000baz"\n',
		options: {},
		output: 'foo: "bar\\n\u3000baz"\n',
	},
] as const)(
	'keeps double quotes for non-ASCII whitespace beside a line break',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: 'foo: "bar\\n\u00A0baz"\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: |-\n  bar\n  \u00A0baz\n',
	},
	{
		input: 'foo: "bar\u00A0\\nbaz"\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: |-\n  bar\u00A0\n  baz\n',
	},
	{
		input: 'foo: "bar\\n\u2028baz"\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: |-\n  bar\n  \u2028baz\n',
	},
	{
		input: 'foo: "bar\\n\u3000baz"\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: |-\n  bar\n  \u3000baz\n',
	},
] as const)(
	'honors `yamlBlockStyle` for non-ASCII whitespace beside a line break',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: 'foo: bar\n\n  \u00A0baz\n',
		options: {},
		output: 'foo: "bar\\n\u00A0baz"\n',
	},
	{
		input: 'foo: bar\n\n  \u00A0baz\n',
		options: { singleQuote: true },
		output: 'foo: "bar\\n\u00A0baz"\n',
	},
	{
		input: 'foo: [bar\n\n  \u00A0baz]\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: ["bar\\n\u00A0baz"]\n',
	},
	{
		input: '? bar\n\n  \u00A0baz\n: qux\n',
		options: {},
		output: '"bar\\n\u00A0baz": qux\n',
	},
	{
		input: '? bar\n\n  \u00A0baz\n: qux\n',
		options: { singleQuote: true },
		output: '"bar\\n\u00A0baz": qux\n',
	},
	{
		input: '? bar\n\n  \u00A0baz\n: qux\n',
		options: { yamlBlockStyle: 'literal' },
		output: '"bar\\n\u00A0baz": qux\n',
	},
	{
		input: 'foo: bar\u00A0\n\n  baz\n',
		options: {},
		output: 'foo: "bar\u00A0\\nbaz"\n',
	},
	{
		input: 'foo: bar\u00A0\n\n  baz\n',
		options: { singleQuote: true },
		output: 'foo: "bar\u00A0\\nbaz"\n',
	},
	{
		input: 'foo: [bar\u00A0\n\n  baz]\n',
		options: { yamlBlockStyle: 'literal' },
		output: 'foo: ["bar\u00A0\\nbaz"]\n',
	},
	{
		input: '? bar\u00A0\n\n  baz\n: qux\n',
		options: {},
		output: '"bar\u00A0\\nbaz": qux\n',
	},
	{
		input: '? bar\u00A0\n\n  baz\n: qux\n',
		options: { singleQuote: true },
		output: '"bar\u00A0\\nbaz": qux\n',
	},
	{
		input: '? bar\u00A0\n\n  baz\n: qux\n',
		options: { yamlBlockStyle: 'literal' },
		output: '"bar\u00A0\\nbaz": qux\n',
	},
	{
		input: 'foo: bar\n\n  \u2028baz\n',
		options: {},
		output: 'foo: "bar\\n\u2028baz"\n',
	},
	{
		input: 'foo: bar\n\n  \u3000baz\n',
		options: {},
		output: 'foo: "bar\\n\u3000baz"\n',
	},
	{
		input: "foo: 'bar\n\n  \u3000baz'\n",
		options: {},
		output: 'foo: "bar\\n\u3000baz"\n',
	},
	{
		input: "foo: 'bar\n\n  \u3000baz'\n",
		options: { singleQuote: true },
		output: 'foo: "bar\\n\u3000baz"\n',
	},
] as const)(
	'switches to double quotes for non-ASCII whitespace beside a line break',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: '? |-\n  bar\n  \u3000baz\n: qux\n',
		options: {},
		output: '? |-\n  bar\n  \u3000baz\n: qux\n',
	},
	{
		input: '? |-\n  bar\n  \u3000baz\n: qux\n',
		options: { singleQuote: true },
		output: '? |-\n  bar\n  \u3000baz\n: qux\n',
	},
	{
		input: '? |-\n  bar\n  \u3000baz\n: qux\n',
		options: { yamlBlockStyle: 'literal' },
		output: '? |-\n  bar\n  \u3000baz\n: qux\n',
	},
	{
		input: '? |-\n  bar\n  \u3000baz\n: qux\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '{ "bar\\n\u3000baz": qux }\n',
	},
	{
		input: 'foo: |-\n  bar\n  \u3000baz\n',
		options: { yamlCollectionStyle: 'flow' },
		output: '{ foo: "bar\\n\u3000baz" }\n',
	},
] as const)(
	'double-quotes block scalars with `U+3000` after a line feed only in flow style',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: 'foo: "bar\u00A0baz"\n',
		options: {},
		output: 'foo: bar\u00A0baz\n',
	},
	{
		input: '"bar\u00A0baz": foo\n',
		options: {},
		output: 'bar\u00A0baz: foo\n',
	},
	{
		input: 'foo: "bar\u00A0baz"\n',
		options: { singleQuote: true },
		output: 'foo: bar\u00A0baz\n',
	},
	{
		input: '"bar\u00A0baz": foo\n',
		options: { singleQuote: true },
		output: 'bar\u00A0baz: foo\n',
	},
	{
		input: 'foo: "bar\u2028baz"\n',
		options: {},
		output: 'foo: bar\u2028baz\n',
	},
	{
		input: 'foo: "bar\u3000baz"\n',
		options: {},
		output: 'foo: bar\u3000baz\n',
	},
] as const)(
	'removes quotes from single-line keys and values with non-ASCII whitespace',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('removes quotes from a string with a tab after a line feed', async () => {
	const input = 'foo: "bar\\n\\tbaz"\n';
	const options = { parser: 'yaml' as const, plugins: [pluginYAML] };

	const output = await format(input, options);

	expect(output).toBe('foo: |-\n  bar\n  \tbaz\n');
	await expect(format(output, options)).resolves.toBe(output);
	expect(parseYAML(output)).toStrictEqual(parseYAML(input));
});

test.each([
	{ input: 'foo: "bar\\r\\nbaz"\n', output: 'foo: "bar\\r\\nbaz"\n' },
	{ input: 'foo: "bar\\n\\vbaz"\n', output: 'foo: "bar\\n\\vbaz"\n' },
	{ input: 'foo: "bar\\f\\nbaz"\n', output: 'foo: "bar\\f\\nbaz"\n' },
] as const)(
	'keeps double quotes for control characters beside a line break',
	async ({ input, output: expectedOutput }) => {
		const options = { parser: 'yaml' as const, plugins: [pluginYAML] };

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: '|2-\n   foo\\bar\n',
		options: { singleQuote: true },
		output: "' foo\\bar'\n",
	},
	{
		input: '|2-\n   foo\uFEFF\\bar\n',
		options: { singleQuote: true },
		output: '" foo\uFEFF\\\\bar"\n',
	},
	{
		input: '|2\n   foo\n',
		options: {},
		output: '" foo\\n"\n',
	},
	{
		input: '|2\n   foo\n  bar\n',
		options: { yamlBlockStyle: 'folded' },
		output: '" foo\\nbar\\n"\n',
	},
	{
		input: 'foo:\n  bar: "  baz\\nqux"\n',
		options: { tabWidth: 1 },
		output: 'foo:\n bar: "  baz\\nqux"\n',
	},
	{
		input: 'foo:\n  bar: |2-\n      baz\n',
		options: { tabWidth: 4 },
		output: 'foo:\n    bar: "  baz"\n',
	},
	{
		input: 'foo:\n  bar: |2-\n      baz\n    qux\n',
		options: { tabWidth: 4, yamlBlockStyle: 'folded' },
		output: 'foo:\n    bar: "  baz\\nqux"\n',
	},
	{
		input: 'foo:\n  - "\\n baz\\nqux"\n',
		options: { tabWidth: 4, yamlBlockStyle: 'literal' },
		output: 'foo:\n    - "\\n baz\\nqux"\n',
	},
] as const)(
	'quotes strings when block indentation would change their leading spaces',
	async ({ input, options, output: expectedOutput }) => {
		const formatOptions = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			...options,
		};

		const output = await format(input, formatOptions);

		expect(output).toBe(expectedOutput);
		await expect(format(output, formatOptions)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: 'foo: "  baz\\nqux"\n',
		output: 'foo: |2-\n    baz\n  qux\n',
	},
	{
		input: '- "  baz\\nqux"\n',
		output: '- |2-\n    baz\n  qux\n',
	},
	{
		input: 'foo:\n  bar: "baz\\n  qux"\n',
		output: 'foo:\n    bar: |-\n        baz\n          qux\n',
	},
])(
	'uses block style when wider indentation preserves leading spaces',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			tabWidth: 4,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test.each([
	{
		input: 'foo:\n  bar: ["  baz\\nqux"]\n',
		output: "foo:\n    bar: [\n            '  baz\n\n            qux',\n        ]\n",
	},
	{
		input: 'foo:\n  bar: "  baz\\\\qux"\n',
		output: "foo:\n    bar: '  baz\\qux'\n",
	},
])(
	'honors `singleQuote` for leading spaces in flow and single-line strings',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			singleQuote: true,
			tabWidth: 4,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('quotes block scalars that can’t use plain style in a flow collection', async () => {
	const input = 'foo: |-\n  bar:\n  baz\n';
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
		yamlCollectionStyle: 'flow' as const,
	};

	const output = await format(input, options);

	expect(output).toBe('{ foo: "bar:\\nbaz" }\n');
	await expect(format(output, options)).resolves.toBe(output);
});

test.each([
	{
		input: '"foo\\n\\n" # Comment\n',
		output: '|+ # Comment\n  foo\n\n',
	},
	{
		input: '"foo\\n\\n"\n# Comment\n',
		output: '|+\n  foo\n\n# Comment',
	},
	{
		input: 'foo:\n  bar: "  baz\\nqux"\n',
		output: 'foo:\n  bar: |2-\n      baz\n    qux\n',
	},
	{
		input: 'foo: "bar\\nbaz" # Comment\n',
		output: 'foo: |- # Comment\n  bar\n  baz\n',
	},
	{
		input: 'foo: "bar\\nbaz" # Comment 1\n   # Comment 2\n',
		output: 'foo: |- # Comment 1  Comment 2\n  bar\n  baz\n',
	},
	{
		input: 'foo: "bar\\n\\n"\n\nbaz: qux\n',
		output: 'foo: |+\n  bar\n\nbaz: qux\n',
	},
])(
	'preserves comments and whitespace when converting strings to literal blocks',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlBlockStyle: 'literal' as const,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
		expect(parseYAML(output)).toStrictEqual(parseYAML(input));
	}
);

test('applies `yamlQuoteKeys` to block scalar keys even when `yamlBlockStyle` is set', async () => {
	const input = `? >-
  foo
  bar
: |-
  baz
  qux
? |-
  foo
  bar
: baz
`;
	const options = {
		default: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlBlockStyle: 'folded' as const,
		},
		yamlQuoteKeys: {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlBlockStyle: 'folded' as const,
			yamlQuoteKeys: true,
		},
	};

	const outputs = {
		default: await format(input, options.default),
		yamlQuoteKeys: await format(input, options.yamlQuoteKeys),
	};

	expect(outputs).toMatchInlineSnapshot(`
		{
		  "default": "foo bar: >-
		  baz

		  qux
		"foo\\nbar": baz
		",
		  "yamlQuoteKeys": ""foo bar": >-
		  baz

		  qux
		"foo\\nbar": baz
		",
		}
	`);
	await expect(format(outputs.default, options.default)).resolves.toBe(
		outputs.default
	);
	await expect(
		format(outputs.yamlQuoteKeys, options.yamlQuoteKeys)
	).resolves.toBe(outputs.yamlQuoteKeys);
	expect(parseYAML(outputs.default)).toStrictEqual(parseYAML(input));
	expect(parseYAML(outputs.yamlQuoteKeys)).toStrictEqual(parseYAML(input));
});

test('uses the empty string returned by an earlier preprocessor', async () => {
	const priorPlugin: Plugin = {
		parsers: {
			yaml: {
				...prettierPluginYAML.parsers.yaml,
				preprocess: () => '',
			},
		},
	};
	const input = '# Comment\n';
	const parser = 'yaml';

	await expect(
		format(input, { parser, plugins: [priorPlugin] })
	).resolves.toBe('\n');
	await expect(
		format(input, { parser, plugins: [priorPlugin, pluginYAML] })
	).resolves.toBe('\n');
});

test('formats output from other plugins’ parser hooks', async () => {
	const testPlugin: Plugin = {
		parsers: {
			yaml: {
				astFormat: prettierPluginYAML.parsers.yaml.astFormat,
				locEnd: prettierPluginYAML.parsers.yaml.locEnd,
				locStart: prettierPluginYAML.parsers.yaml.locStart,
				preprocess: async () => {
					await Promise.resolve();
					return 'foo: ["bar", "baz"]';
				},
			} as unknown as Parser,
		},
	};

	const emptyPlugin: Plugin = {};

	const options = {
		parser: 'yaml' as const,
		plugins: [testPlugin, emptyPlugin, pluginYAML],
	};

	const output = await format(TEST_YAML, options);

	expect(output).toMatchInlineSnapshot(`
		"foo: [bar, baz]
		"
	`);
});

test('reports YAML errors without source locations after other `preprocess` hooks', async () => {
	const testPlugin: Plugin = {
		parsers: {
			yaml: {
				...prettierPluginYAML.parsers.yaml,
				preprocess: (text) => `${text}foo: baz\n`,
			},
		},
	};

	const error = await getSyntaxError(
		format('foo: bar\n', {
			parser: 'yaml',
			plugins: [testPlugin, pluginYAML],
		})
	);

	expect(error.message).toMatchInlineSnapshot(`
		"[prettier-plugin-yaml] Failed to parse YAML:

		Map keys must be unique at line 2, column 1:

		foo: bar
		foo: baz
		^
		"
	`);
	expect(error).not.toHaveProperty('loc');
	expect(error.cause).toBeInstanceOf(YAMLParseError);
});

test('formats newline-only files as empty', async () => {
	const options = {
		parser: 'yaml' as const,
		plugins: [pluginYAML],
	};

	const output = await format('\n', options);

	expect(output).toBe('');
	await expect(format(output, options)).resolves.toBe(output);
});

test('preserves comment-only files', async () => {
	const input = '# Comment\n';

	const output = await format(input, {
		parser: 'yaml',
		plugins: [pluginYAML],
	});

	expect(output).toBe(input);
});

test('formats in standalone mode with native plugins', async () => {
	const options = {
		parser: 'yaml' as const,
		plugins: [prettierPluginYAML, pluginYAML],
	};

	const expectedOutput = await format(TEST_YAML, options);
	const output = await standaloneFormat(TEST_YAML, options);

	expect(output).toBe(expectedOutput);
});

test.each([
	['document', '# prettier-ignore\n---\n"foo": "bar"\n'],
	[
		'node',
		'foo:\n  # prettier-ignore\n  ignored: [foo,bar]\nformatted: [baz,qux]\n',
	],
])(
	'skips YAML options when `prettier-ignore` applies to a %s',
	async (_, input) => {
		const options = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteValues: true,
		};

		const expectedOutput = await format(input, { parser: 'yaml' });
		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each([
	'---\n# prettier-ignore\n\nfoo: [bar,baz]\n',
	'foo:\n  # prettier-ignore\n\n  bar: [baz,qux]\nquux: corge\n',
	'foo:\n  # prettier-ignore\n\n\n  [bar,baz]\nqux: quux\n',
	'- foo\n# prettier-ignore\n\n- [foo,bar]\n',
	'[\n  # prettier-ignore\n\n  [foo,bar],\n  baz,\n]\n',
])(
	'skips YAML options when blank lines follow a `prettier-ignore` comment',
	async (input) => {
		const options = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteValues: true,
		};

		const expectedOutput = await format(input, { parser: 'yaml' });
		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);

test.each([
	{
		input: 'foo:\n  # prettier-ignore\n  #\n  bar: [baz,qux]\n',
		output: 'foo:\n  # prettier-ignore\n  #\n  bar: ["baz", "qux"]\n',
	},
	{
		input: 'foo:\n  # prettier-ignore\n\n  # Comment\n  bar: [baz,qux]\n',
		output: 'foo:\n  # prettier-ignore\n\n  # Comment\n  bar: ["baz", "qux"]\n',
	},
])(
	'applies YAML options when a comment line follows `prettier-ignore`',
	async ({ input, output: expectedOutput }) => {
		const options = {
			parser: 'yaml' as const,
			plugins: [pluginYAML],
			yamlQuoteValues: true,
		};

		const output = await format(input, options);

		expect(output).toBe(expectedOutput);
		await expect(format(output, options)).resolves.toBe(output);
	}
);
