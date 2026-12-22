import type { Node, Scalar } from 'yaml';
import { isScalar } from 'yaml';

/**
 * Creates a comparator for detecting duplicate keys. It caches exact numeric
 * values for one parse because each new key is compared with all earlier keys
 * in the mapping.
 */
export default function createYAMLKeyComparator() {
	const numbers = new Map<Node, string>();

	function normalized(node: Scalar, source: string): string {
		let value = numbers.get(node);

		if (value === undefined) {
			value = normalizeNumericSource(source, node.format);
			numbers.set(node, value);
		}

		return value;
	}

	return function compareYAMLKeys(
		left: Node | null,
		right: Node | null
	): boolean {
		if (left === right) {
			return true;
		}

		if (!isScalar(left) || !isScalar(right)) {
			return false;
		}

		if (
			typeof left.value === 'number' &&
			typeof right.value === 'number' &&
			!Number.isNaN(left.value) &&
			!Number.isNaN(right.value) &&
			left.source !== undefined &&
			right.source !== undefined
		) {
			return (
				normalized(left, left.source) ===
				normalized(right, right.source)
			);
		}

		return left.value === right.value;
	};
}

/**
 * Normalizes the source of a YAML number other than `NaN` for exact comparison
 * without expanding exponents.
 */
function normalizeNumericSource(source: string, format?: string): string {
	const sign = source.startsWith('-') ? '-' : '';
	let unsigned = source
		.replace(/^[-+]/, '')
		.replaceAll('_', '')
		.toLowerCase();

	if (unsigned === '.inf') {
		return `${sign}inf`;
	}

	let coefficient: string;
	let exponent = 0n;

	if (format === 'BIN' || format === 'HEX' || format === 'OCT') {
		// `BigInt` reads YAML 1.1 octal literals such as `010` as decimal.
		const literal =
			format === 'OCT' ? unsigned.replace(/^0o?/, '0o') : unsigned;
		coefficient = BigInt(literal).toString();
	} else {
		const separator = unsigned.indexOf('e');

		if (separator !== -1) {
			exponent = BigInt(unsigned.slice(separator + 1));
			unsigned = unsigned.slice(0, separator);
		}

		const [whole, fraction = ''] = unsigned.split('.');
		const integer =
			format === 'TIME'
				? whole!
						.split(':')
						.reduce((total, part) => total * 60n + BigInt(part), 0n)
				: whole;

		coefficient = `${integer}${fraction}`;
		exponent -= BigInt(fraction.length);
	}

	coefficient = coefficient.replace(/^0+/, '');

	if (coefficient === '') {
		return '0';
	}

	const digits = coefficient.replace(/0+$/, '');

	// Keep the exponent separate so large powers of ten need no extra digits.
	exponent += BigInt(coefficient.length - digits.length);

	return `${sign}${digits}e${exponent}`;
}
