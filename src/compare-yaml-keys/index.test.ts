import { expect, test } from 'vite-plus/test';
import { parseDocument, Scalar, YAMLMap, YAMLSeq } from 'yaml';
import createYAMLKeyComparator from './index.ts';

const compareYAMLKeys = createYAMLKeyComparator();

test('matches identical nodes', () => {
	const nanScalar = new Scalar(Number.NaN);
	const map = new YAMLMap();
	const seq = new YAMLSeq();

	expect(compareYAMLKeys(nanScalar, nanScalar)).toBe(true);
	expect(compareYAMLKeys(map, map)).toBe(true);
	expect(compareYAMLKeys(seq, seq)).toBe(true);
});

test('preserves distinct non-scalar keys', () => {
	const scalar = new Scalar('foo');

	expect(compareYAMLKeys(new YAMLMap(), scalar)).toBe(false);
	expect(compareYAMLKeys(scalar, new YAMLMap())).toBe(false);
	expect(compareYAMLKeys(new YAMLSeq(), scalar)).toBe(false);
	expect(compareYAMLKeys(scalar, new YAMLSeq())).toBe(false);
	expect(compareYAMLKeys(new YAMLMap(), new YAMLMap())).toBe(false);
	expect(compareYAMLKeys(new YAMLSeq(), new YAMLSeq())).toBe(false);
});

test('compares non-numeric scalar values', () => {
	expect(
		compareYAMLKeys(
			parseDocument('false').contents,
			parseDocument('false').contents
		)
	).toBe(true);
	expect(
		compareYAMLKeys(
			parseDocument('false').contents,
			parseDocument('true').contents
		)
	).toBe(false);
	expect(
		compareYAMLKeys(
			parseDocument('foo').contents,
			parseDocument('bar').contents
		)
	).toBe(false);
	expect(
		compareYAMLKeys(
			parseDocument('foo').contents,
			parseDocument('foo').contents
		)
	).toBe(true);
	expect(
		compareYAMLKeys(
			parseDocument('null').contents,
			parseDocument('null').contents
		)
	).toBe(true);
});

test('compares numeric mapping keys without source text', () => {
	expect(compareYAMLKeys(new Scalar(-0), new Scalar(0))).toBe(true);
	expect(compareYAMLKeys(new Scalar(1), new Scalar(1))).toBe(true);
	expect(compareYAMLKeys(new Scalar(1), new Scalar(2))).toBe(false);
	expect(compareYAMLKeys(new Scalar(1), new Scalar(Number.NaN))).toBe(false);
	expect(
		compareYAMLKeys(new Scalar(Number.NaN), new Scalar(Number.NaN))
	).toBe(false);
	expect(
		compareYAMLKeys(
			new Scalar(Number.POSITIVE_INFINITY),
			new Scalar(Number.POSITIVE_INFINITY)
		)
	).toBe(true);
});

test.each([
	['0', -0],
	['1.0', 1],
	['1e400', Number.POSITIVE_INFINITY],
] as const)(
	'compares `%s` with numeric mapping keys without source text',
	(source, value) => {
		const sourced = parseDocument(source).contents;
		const unsourced = new Scalar(value);

		expect(compareYAMLKeys(sourced, unsourced)).toBe(true);
		expect(compareYAMLKeys(unsourced, sourced)).toBe(true);
		expect(compareYAMLKeys(sourced, new Scalar(2))).toBe(false);
		expect(compareYAMLKeys(new Scalar(2), sourced)).toBe(false);
	}
);

test.each([
	['!!float "1.0"', '!!int "1"'],
	['+1', '1'],
	['-.INF', '-.inf'],
	['-0', '0'],
	['-0.0', '0e999999999999999999999999'],
	['-1.0', '-10e-1'],
	['.1234567890123456789', '0.1234567890123456789'],
	['.INF', '+.inf'],
	['0.1', '1e-1'],
	['0010', '1e1'],
	['01', '1'],
	['1', '0o1'],
	['1', '0x1'],
	['1.', '1e0'],
	['1.0', '1e0'],
	['1E+2', '100'],
	['1e-400', '10e-401'],
	['1e400', '10e399'],
	['1e9007199254740993', '10e9007199254740992'],
	['9007199254740993', '0x20000000000001'],
] as const)(
	'matches equivalent numeric mapping keys `%s` and `%s`',
	(left, right) => {
		const leftNode = parseDocument(left).contents;
		const rightNode = parseDocument(right).contents;

		expect(compareYAMLKeys(leftNode, rightNode)).toBe(true);
		expect(compareYAMLKeys(rightNode, leftNode)).toBe(true);
	}
);

test.each([
	['+0b1', '0x1'],
	['-010', '-8'],
	['-0b10', '-2'],
	['-0x1', '-1'],
	['-1:00', '-60'],
	['.1_0', '0.10'],
	['0', '-00'],
	['010', '8'],
	['0b1__0_', '2'],
	['0xA', '10'],
	['1:00', '60'],
	['1:00.1_0', '60.10'],
	['1:00._', '60'],
	['1:02:03.', '3723'],
	['1_0', '10'],
	['9007199254740993:00', '540431955284459580'],
	['9_007_199_254_740_993', '9007199254740993'],
] as const)(
	'matches equivalent numeric mapping keys `%s` and `%s` in YAML 1.1 documents',
	(left, right) => {
		const leftNode = parseDocument(left, { version: '1.1' }).contents;
		const rightNode = parseDocument(right, { version: '1.1' }).contents;

		expect(compareYAMLKeys(leftNode, rightNode)).toBe(true);
		expect(compareYAMLKeys(rightNode, leftNode)).toBe(true);
	}
);

test.each([
	['"1"', '1'],
	['-.inf', '.inf'],
	['-1e400', '-.inf'],
	['.inf', '1e400'],
	['0', '1e-400'],
	['0.1234567890123456788', '0.1234567890123456789'],
	['1', '"1"'],
	['1e-400', '2e-400'],
	['1e400', '2e400'],
	['1e9007199254740992', '1e9007199254740993'],
	['9007199254740992', '9007199254740993'],
] as const)('preserves distinct mapping keys `%s` and `%s`', (left, right) => {
	const leftNode = parseDocument(left).contents;
	const rightNode = parseDocument(right).contents;

	expect(compareYAMLKeys(leftNode, rightNode)).toBe(false);
	expect(compareYAMLKeys(rightNode, leftNode)).toBe(false);
});

test.each([
	['010', '10'],
	['0400000000000000000', '0400000000000000001'],
	['0:00.1234567890123456788', '0:00.1234567890123456789'],
	['9007199254740992:00', '9007199254740993:00'],
] as const)(
	'preserves distinct numeric mapping keys `%s` and `%s` in YAML 1.1 documents',
	(left, right) => {
		const leftNode = parseDocument(left, { version: '1.1' }).contents;
		const rightNode = parseDocument(right, { version: '1.1' }).contents;

		expect(compareYAMLKeys(leftNode, rightNode)).toBe(false);
		expect(compareYAMLKeys(rightNode, leftNode)).toBe(false);
	}
);

test.each([
	['.NAN', '.nan', '1.1'],
	['.NAN', '.nan', '1.2'],
	['.NaN', '.nan', '1.1'],
	['.NaN', '.nan', '1.2'],
	['.nan', '.nan', '1.1'],
	['.nan', '.nan', '1.2'],
	['.nan', '0', '1.1'],
	['.nan', '0', '1.2'],
	['0', '.nan', '1.1'],
	['0', '.nan', '1.2'],
] as const)(
	'preserves NaN mapping keys when comparing `%s` with `%s` in YAML %s documents',
	(left, right, version) => {
		const leftNode = parseDocument(left, { version }).contents;
		const rightNode = parseDocument(right, { version }).contents;

		expect(compareYAMLKeys(leftNode, rightNode)).toBe(false);
		expect(compareYAMLKeys(rightNode, leftNode)).toBe(false);
	}
);

test.each(['.', '0_', '0b_', '0x_', 'e1'])(
	'preserves YAML 1.1 numeric key `%s` that resolves to NaN',
	(key) => {
		const leftNode = parseDocument(key, { version: '1.1' }).contents;
		const rightNode = parseDocument('.nan', { version: '1.1' }).contents;

		expect(compareYAMLKeys(leftNode, rightNode)).toBe(false);
		expect(compareYAMLKeys(rightNode, leftNode)).toBe(false);
	}
);
