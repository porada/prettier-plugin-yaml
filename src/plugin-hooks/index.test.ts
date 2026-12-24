import type { Parser, ParserOptions, Plugin } from 'prettier';
import type { ParserHookName } from '../types/index.d.ts';
import { format, formatWithCursor } from 'prettier';
import { parsers as prettierParsers } from 'prettier/plugins/yaml';
import prettierPluginYAMLJS from 'prettier/plugins/yaml.js';
import { assert, expect, test, vi } from 'vite-plus/test';
import * as pluginYAML from '../index.ts';
import { callPriorParser, createPriorParserResolver } from './index.ts';

const TEST_YAML = 'foo: [bar]\n';

async function createDelegationFixture() {
	const currentParser = pluginYAML.parsers.yaml;
	const priorParser: Parser = {
		...prettierParsers.yaml,
		locEnd: (node) => prettierParsers.yaml.locEnd(node),
		locStart: (node) => prettierParsers.yaml.locStart(node),
		preprocess: (text) => text,
	};
	const priorPlugin: Plugin = { parsers: { yaml: priorParser } };
	const plugins = [priorPlugin, pluginYAML];
	const options = {
		locEnd: currentParser.locEnd,
		locStart: currentParser.locStart,
		parser: 'yaml',
		plugins,
	} as unknown as ParserOptions;
	const resolvePriorParser = createPriorParserResolver(currentParser);
	const resolvedPriorParser = await resolvePriorParser(options);

	assert.isDefined(resolvedPriorParser);

	const callHook = async (hook: ParserHookName) =>
		callPriorParser(
			hook,
			TEST_YAML,
			options,
			resolvedPriorParser,
			prettierParsers.yaml
		);

	return {
		callHook,
		currentParser,
		options,
		plugins,
		priorParser,
		priorPlugin,
	};
}

test('returns `undefined` without a prior parser', async () => {
	const resolvePriorParser = createPriorParserResolver(
		pluginYAML.parsers.yaml
	);

	const options = {
		parser: 'yaml',
		plugins: [
			null,
			'missing-plugin',
			{ parsers: undefined },
			{ parsers: { yaml: undefined } },
		],
	} as unknown as ParserOptions;

	await expect(resolvePriorParser(options)).resolves.toBeUndefined();
	await expect(resolvePriorParser(options)).resolves.toBeUndefined();
});

test('runs prior hooks from a callable parser map', async () => {
	const preprocess = vi.fn((text: string) => text.replace('bar', 'baz'));
	const parsers: Record<string, Parser> = {
		yaml: { ...prettierParsers.yaml, preprocess },
	};
	const prior: Plugin = { parsers: Object.assign(() => undefined, parsers) };

	const output = await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [prior, pluginYAML],
	});

	expect(output).toBe('foo: [baz]\n');
	expect(preprocess).toHaveBeenCalledTimes(1);
});

test('ignores parser names a callable parser map inherits', async () => {
	const preprocess = vi.fn((text: string) => text.replace('bar', 'baz'));
	const prior: Plugin = {
		parsers: Object.setPrototypeOf(() => undefined, {
			yaml: { ...prettierParsers.yaml, preprocess },
		}) as Plugin['parsers'],
	};

	const output = await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [prior, pluginYAML],
	});

	expect(output).toBe(TEST_YAML);
	expect(preprocess).not.toHaveBeenCalled();
});

test('doesn’t resolve canonical parsers for aliased exports', async () => {
	const currentParser = pluginYAML.parsers.yaml;
	const initializeCanonicalParser = vi.fn(async (): Promise<Parser> => {
		await Promise.resolve();
		return prettierParsers.yaml;
	});

	const canonicalPlugin = {
		parsers: { yaml: initializeCanonicalParser },
	} as unknown as Plugin;

	const aliasPlugin: Plugin = {
		parsers: { 'yaml-alias': currentParser },
	};

	const output = await format(TEST_YAML, {
		parser: 'yaml-alias',
		plugins: [canonicalPlugin, aliasPlugin],
	});

	expect(output).toBe(TEST_YAML);
	expect(initializeCanonicalParser).not.toHaveBeenCalled();
});

test.each([
	['keeps the prior parser’s', 'parse'],
	['restores the original', 'preprocess'],
] as const)('%s location functions after `%s` succeeds', async (_, hook) => {
	const {
		callHook,
		currentParser,
		options,
		plugins,
		priorParser,
		priorPlugin,
	} = await createDelegationFixture();

	const priorHook = vi.fn(async (_text: string, settings: ParserOptions) => {
		await Promise.resolve();

		expect(settings.locEnd).toBe(priorParser.locEnd);
		expect(settings.locStart).toBe(priorParser.locStart);
		expect(settings.plugins).toStrictEqual([priorPlugin]);

		return TEST_YAML;
	});

	priorParser[hook] = priorHook;

	await expect(callHook(hook)).resolves.toBe(TEST_YAML);

	const expectedParser = hook === 'parse' ? priorParser : currentParser;

	expect(priorHook).toHaveBeenCalledTimes(1);
	expect(options.locEnd).toBe(expectedParser.locEnd);
	expect(options.locStart).toBe(expectedParser.locStart);
	expect(options.plugins).toBe(plugins);
});

test('matches its own output after Prettier’s CommonJS YAML parser', async () => {
	const expectedOutput = await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [pluginYAML],
	});

	const output = await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [prettierPluginYAMLJS, pluginYAML],
	});

	expect(output).toBe(expectedOutput);
});

test('rejects prior parsers with incompatible AST formats', async () => {
	const customPlugin: Plugin = {
		parsers: {
			yaml: {
				...prettierParsers.yaml,
				astFormat: 'custom-yaml',
			},
		},
	};

	await expect(
		format(TEST_YAML, {
			parser: 'yaml',
			plugins: [customPlugin, pluginYAML],
		})
	).rejects.toThrowErrorMatchingInlineSnapshot(
		`[TypeError: [prettier-plugin-yaml] Unsupported AST format for the \`yaml\` parser. Expected \`yaml\`, received \`custom-yaml\`]`
	);
});

test('passes compatible options to prior parsers', async () => {
	let observedAstFormat: unknown;
	let observedPlugins: ParserOptions['plugins'] | undefined;
	let observedPrintWidth: number | undefined;

	const observingPlugin: Plugin = {
		parsers: {
			yaml: {
				...prettierParsers.yaml,
				parse: (text, options) => {
					observedAstFormat = options.astFormat;
					observedPlugins = options.plugins;
					observedPrintWidth = options.printWidth;
					return prettierParsers.yaml.parse(text, options);
				},
			},
		},
	};

	await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [observingPlugin, pluginYAML],
		printWidth: 80,
	});

	expect(observedAstFormat).toBe('yaml');
	expect(observedPlugins).toContain(observingPlugin);
	expect(observedPrintWidth).toBe(80);
});

test('binds `this` to the prior parser even when its hooks shadow `call`', async () => {
	const parser = {
		...prettierParsers.yaml,
		parse: vi.fn(prettierParsers.yaml.parse),
		preprocess: vi.fn((text: string) => text),
	};
	Object.defineProperty(parser.parse, 'call', { value: undefined });
	Object.defineProperty(parser.preprocess, 'call', { value: undefined });

	await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [{ parsers: { yaml: parser } }, pluginYAML],
	});

	expect(parser.preprocess.mock.contexts[0]).toBe(parser);
	expect(parser.parse.mock.contexts[0]).toBe(parser);
});

test.each(['parse', 'preprocess'] as const)(
	'restores the caller’s options when the prior `%s` getter throws',
	async (hook) => {
		const {
			callHook,
			currentParser,
			options,
			plugins,
			priorParser,
			priorPlugin,
		} = await createDelegationFixture();
		const error = new Error();
		const readHook = vi.fn(() => {
			expect(options.locStart).toBe(priorParser.locStart);
			expect(options.locEnd).toBe(priorParser.locEnd);
			expect(options.plugins).toStrictEqual([priorPlugin]);

			throw error;
		});
		Object.defineProperty(priorParser, hook, { get: readHook });

		await expect(callHook(hook)).rejects.toBe(error);

		expect(readHook).toHaveBeenCalledTimes(1);
		expect(options.locStart).toBe(currentParser.locStart);
		expect(options.locEnd).toBe(currentParser.locEnd);
		expect(options.plugins).toBe(plugins);
	}
);

test('reads `parse` once with the prior parser’s `locStart` in effect', async () => {
	let sharedOptions: ParserOptions | undefined;
	const locStart: Parser['locStart'] = (node) =>
		prettierParsers.yaml.locStart(node);
	const readParse = vi.fn(() => sharedOptions?.locStart);
	const parse = vi.fn(prettierParsers.yaml.parse);
	const parser: Parser = {
		...prettierParsers.yaml,
		locStart,
		get parse() {
			readParse();
			return parse;
		},
		preprocess(text, options) {
			sharedOptions = options;
			return text;
		},
	};

	await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [{ parsers: { yaml: parser } }, pluginYAML],
	});

	expect(readParse).toHaveBeenCalledTimes(1);
	expect(readParse).toHaveReturnedWith(locStart);
	expect(parse).toHaveBeenCalledTimes(1);
	expect(parse.mock.contexts[0]).toBe(parser);
});

test('shares options between prior `preprocess` and `parse` hooks', async () => {
	let observedLocEnd: Parser['locEnd'] | undefined;
	let observedLocStart: Parser['locStart'] | undefined;
	let observedState: unknown;

	const locEnd: Parser['locEnd'] = (node) =>
		prettierParsers.yaml.locEnd(node);
	const locStart: Parser['locStart'] = (node) =>
		prettierParsers.yaml.locStart(node);

	const statefulPlugin: Plugin = {
		parsers: {
			yaml: {
				...prettierParsers.yaml,
				parse: (text, options) => {
					observedLocEnd = options.locEnd;
					observedLocStart = options.locStart;
					observedState = options.yamlState;
					return prettierParsers.yaml.parse(text, options);
				},
				preprocess: async (text, options) => {
					await Promise.resolve();
					options.locEnd = locEnd;
					options.locStart = locStart;
					options.yamlState = true;
					return text;
				},
			},
		},
	};

	await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [statefulPlugin, pluginYAML],
	});

	expect(observedLocEnd).toBe(locEnd);
	expect(observedLocStart).toBe(locStart);
	expect(observedState).toBe(true);
});

test('applies YAML options after an expanding prior `preprocess` hook', async () => {
	const expandingPlugin: Plugin = {
		parsers: {
			yaml: {
				...prettierParsers.yaml,
				preprocess: () => `foo: [bar, baz]
qux: quux
`,
			},
		},
	};

	const output = await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [expandingPlugin, pluginYAML],
		yamlQuoteValues: true,
	});

	expect(output).toMatchInlineSnapshot(`
		"foo: ["bar", "baz"]
		qux: "quux"
		"
	`);
});

test('ignores plugins with an `undefined` parser map', async () => {
	const expectedOutput = await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [pluginYAML],
	});

	const output = await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [
			/* prettier-ignore */
			{ parsers: undefined },
			pluginYAML,
		],
	});

	expect(output).toBe(expectedOutput);
});

test('doesn’t initialize shadowed lazy parsers', async () => {
	const initializeParser = vi.fn(async () => {
		await Promise.resolve();
		return prettierParsers.yaml;
	});

	const lazyPlugin = {
		parsers: {
			yaml: initializeParser,
		},
	} as unknown as Plugin;

	const priorPlugin: Plugin = {
		parsers: {
			yaml: { ...prettierParsers.yaml },
		},
	};

	await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [lazyPlugin, priorPlugin, pluginYAML],
	});

	expect(initializeParser).not.toHaveBeenCalled();
});

test('passes the same options as arguments two and three to the prior `parse` hook', async () => {
	const parse = vi.fn(
		(
			text: string,
			options: ParserOptions,
			compatibilityOptions?: ParserOptions
		) => prettierParsers.yaml.parse(text, compatibilityOptions ?? options)
	);

	const customPlugin: Plugin = {
		parsers: {
			yaml: {
				...prettierParsers.yaml,
				parse,
			},
		},
	};

	await format(TEST_YAML, {
		parser: 'yaml',
		plugins: [customPlugin, pluginYAML],
	});

	expect(parse).toHaveBeenCalledTimes(1);

	const [, options, compatibilityOptions] = parse.mock.calls[0]!;

	expect(options).toHaveProperty('parser', 'yaml');
	expect(compatibilityOptions).toBe(options);
});

test.each(['parser', '`parse` hook'])(
	'respects `cursorOffset` with locations from the prior %s',
	async (source) => {
		const locEnd = vi.fn(prettierParsers.yaml.locEnd);
		const locStart = vi.fn(prettierParsers.yaml.locStart);
		const prior: Parser = { ...prettierParsers.yaml };

		if (source === 'parser') {
			prior.locEnd = locEnd;
			prior.locStart = locStart;
		} else {
			prior.parse = (text, options) => {
				options.locEnd = locEnd;
				options.locStart = locStart;
				return prettierParsers.yaml.parse(text, options);
			};
		}

		const priorPlugin: Plugin = { parsers: { yaml: prior } };
		const expectedResult = await formatWithCursor(TEST_YAML, {
			cursorOffset: TEST_YAML.indexOf('bar'),
			parser: 'yaml',
			plugins: [priorPlugin],
		});

		locEnd.mockClear();
		locStart.mockClear();

		const result = await formatWithCursor(TEST_YAML, {
			cursorOffset: TEST_YAML.indexOf('bar'),
			parser: 'yaml',
			plugins: [priorPlugin, pluginYAML],
		});

		expect(result).toStrictEqual(expectedResult);
		expect(locEnd).toHaveBeenCalled();
		expect(locStart).toHaveBeenCalled();
	}
);

test('shares the nearest lazy parser across both hooks', async () => {
	const preprocess = vi.fn((text: string) => text);
	const parse = vi.fn(prettierParsers.yaml.parse);
	const initialize = vi.fn(async () => {
		await Promise.resolve();
		return { ...prettierParsers.yaml, parse, preprocess };
	});
	const lazyPlugin = { parsers: { yaml: initialize } } as unknown as Plugin;
	const options = { parser: 'yaml', plugins: [lazyPlugin, pluginYAML] };

	const expectedOutput = await format(TEST_YAML, {
		...options,
		plugins: [pluginYAML],
	});
	const output = await format(TEST_YAML, options);

	expect(output).toBe(expectedOutput);
	expect(initialize).toHaveBeenCalledTimes(1);
	expect(preprocess).toHaveBeenCalledTimes(1);
	expect(parse).toHaveBeenCalledTimes(1);
});

test('initializes separate lazy parsers for front matter and a YAML fence', async () => {
	const input =
		'---\nfoo: [bar,baz]\n---\n\n```yaml\nqux: [quux,corge]\n```\n';
	const initialize = vi.fn(() => ({
		...prettierParsers.yaml,
		parse: vi.fn(prettierParsers.yaml.parse),
		preprocess: vi.fn((text: string) => text),
	}));
	const prior = { parsers: { yaml: initialize } } as unknown as Plugin;
	const options = {
		parser: 'markdown',
		yamlCollectionStyle: 'block' as const,
	};
	const expectedOutput = await format(input, {
		...options,
		plugins: [pluginYAML],
	});

	const output = await format(input, {
		...options,
		plugins: [prior, pluginYAML],
	});

	expect(output).toBe(expectedOutput);
	expect(initialize).toHaveBeenCalledTimes(2);

	for (const result of initialize.mock.results) {
		assert(result.type === 'return');

		expect(result.value.preprocess).toHaveBeenCalledTimes(1);
		expect(result.value.parse).toHaveBeenCalledTimes(1);
	}
});

test('shares a lazy initialization error across both hooks', async () => {
	const error = new Error();
	const initialize = vi.fn().mockRejectedValue(error);
	const parser = pluginYAML.parsers.yaml;
	const options = {
		parser: 'yaml',
		plugins: [{ parsers: { yaml: initialize } }, pluginYAML],
	} as unknown as ParserOptions;

	await expect(parser.preprocess!(TEST_YAML, options)).rejects.toBe(error);
	await expect(parser.parse(TEST_YAML, options)).rejects.toBe(error);
	expect(initialize).toHaveBeenCalledTimes(1);
});

test('stops at the nearest parser even when it omits `preprocess`', async () => {
	const preprocess = vi.fn((text: string) => text);
	const first = {
		parsers: { yaml: { ...prettierParsers.yaml, preprocess } },
	};
	const parse = vi.fn(prettierParsers.yaml.parse);
	const nearest = {
		parsers: {
			yaml: { ...prettierParsers.yaml, parse, preprocess: undefined },
		},
	};
	const options = { parser: 'yaml', plugins: [first, nearest, pluginYAML] };

	const expectedOutput = await format(TEST_YAML, {
		...options,
		plugins: [pluginYAML],
	});
	const output = await format(TEST_YAML, options);

	expect(output).toBe(expectedOutput);
	expect(preprocess).not.toHaveBeenCalled();
	expect(parse).toHaveBeenCalledTimes(1);
});

test('stops recursive parser delegation', async () => {
	const { callHook, priorParser } = await createDelegationFixture();
	priorParser.parse = async () => callHook('parse');

	await expect(callHook('parse')).rejects.toThrowErrorMatchingInlineSnapshot(
		`[TypeError: [prettier-plugin-yaml] Recursive parser delegation]`
	);
});

test('uses location functions the earlier parser changes during preprocessing', async () => {
	const locEnd = vi.fn(prettierParsers.yaml.locEnd);
	const locStart = vi.fn(prettierParsers.yaml.locStart);
	const parse = vi.fn((text: string, options: ParserOptions) => {
		expect(options.locEnd).toBe(locEnd);
		expect(options.locStart).toBe(locStart);

		return prettierParsers.yaml.parse(text, options);
	});
	const prior: Parser = {
		...prettierParsers.yaml,
		preprocess(text) {
			this.locEnd = locEnd;
			this.locStart = locStart;
			return text;
		},
		parse,
	};

	const options = {
		parser: 'yaml',
		plugins: [{ parsers: { yaml: prior } }, pluginYAML],
	};
	const expectedOutput = await format(TEST_YAML, {
		...options,
		plugins: [pluginYAML],
	});
	const output = await format(TEST_YAML, options);

	expect(output).toBe(expectedOutput);
	expect(parse).toHaveBeenCalledTimes(1);
});

test('keeps location overrides when a caller copies parser options', async () => {
	const { currentParser, options, priorParser } =
		await createDelegationFixture();
	const copied = {
		...options,
		locEnd: prettierParsers.yaml.locEnd,
		locStart: prettierParsers.yaml.locStart,
	};
	const { locEnd, locStart } = copied;
	const resolvePriorParser = createPriorParserResolver(currentParser);
	const prior = await resolvePriorParser(copied);
	const priorHook = vi.fn((_text: string, settings: ParserOptions) => {
		expect(settings.locEnd).toBe(locEnd);
		expect(settings.locStart).toBe(locStart);
	});

	priorParser.parse = priorHook;

	await callPriorParser(
		'parse',
		TEST_YAML,
		copied,
		prior,
		prettierParsers.yaml
	);

	expect(priorHook).toHaveBeenCalledTimes(1);
	expect(copied.locEnd).toBe(locEnd);
	expect(copied.locStart).toBe(locStart);
});
