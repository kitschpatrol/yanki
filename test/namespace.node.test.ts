import { expect, it } from 'vitest'
import { NOTE_NAMESPACE_MAX_LENGTH } from '../src/lib/shared/constants'
import { sanitizeNamespace, validateNamespace } from '../src/lib/utilities/namespace'

const ZERO_WIDTH_SPACE = '\u{200B}'
const ZERO_WIDTH_NON_JOINER = '\u{200C}'
const ZERO_WIDTH_JOINER = '\u{200D}'
const PRECOMPOSED_E_ACUTE = '\u{E9}'
const COMBINING_ACUTE_ACCENT = '\u{301}'

it('allows valid namespaces', () => {
	expect(() => {
		validateNamespace('Yanki')
	}).not.toThrow()

	expect(() => {
		validateNamespace('   Yanki ')
	}).not.toThrow()

	expect(() => {
		validateNamespace('ヤンキー')
	}).not.toThrow()

	expect(() => {
		validateNamespace('Yanki 💯')
	}).not.toThrow()

	expect(() => {
		validateNamespace('A'.repeat(NOTE_NAMESPACE_MAX_LENGTH))
	}).not.toThrow()

	expect(() => {
		validateNamespace(`   ${'A'.repeat(NOTE_NAMESPACE_MAX_LENGTH)}   `)
	}).not.toThrow()
})

it('catches invalid namespaces', () => {
	expect(() => {
		validateNamespace('')
	}).toThrowErrorMatchingInlineSnapshot(`
		[Error: Invalid namespace "":
			- Cannot be empty]
	`)
	expect(() => {
		validateNamespace(' ')
	}).toThrowErrorMatchingInlineSnapshot(`
		[Error: Invalid namespace " ":
			- Cannot be empty]
	`)
	expect(() => {
		validateNamespace(' '.repeat(4))
	}).toThrowErrorMatchingInlineSnapshot(`
		[Error: Invalid namespace "    ":
			- Cannot be empty]
	`)
	expect(() => {
		validateNamespace('Wow *')
	}).toThrowErrorMatchingInlineSnapshot(`
		[Error: Invalid namespace "Wow *":
			- Forbidden character: Asterisk: "*"]
	`)
	expect(() => {
		validateNamespace('A'.repeat(NOTE_NAMESPACE_MAX_LENGTH + 1))
	}).toThrowErrorMatchingInlineSnapshot(`
		[Error: Invalid namespace "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA":
			- Cannot be longer than 60 characters]
	`)
	expect(() => {
		validateNamespace('a\nb')
	}).toThrowErrorMatchingInlineSnapshot(`
		[Error: Invalid namespace "a
		b":
			- Forbidden character: Line Feed: "\\n"]
	`)
	expect(() => {
		validateNamespace('a\tb')
	}).toThrowErrorMatchingInlineSnapshot(`
		[Error: Invalid namespace "a	b":
			- Forbidden character: Horizontal Tab: "\\t"]
	`)
	/* eslint-disable unicorn/no-magic-escape-sequences -- Vitest writes this inline snapshot and escapes the zero-width space itself. */
	expect(() => {
		validateNamespace(
			`t${ZERO_WIDTH_SPACE}h${ZERO_WIDTH_NON_JOINER}i${ZERO_WIDTH_JOINER}s contains hidden spaces.`,
		)
	}).toThrowErrorMatchingInlineSnapshot(`
		[Error: Invalid namespace "t\u{200B}h‌i‍s contains hidden spaces.":
			- Forbidden character: Zero-width Space: "\u{200B}"
			- Forbidden character: Zero-width Non-joiner: "‌"
			- Forbidden character: Zero-width Joiner: "‍"]
	`)
	/* eslint-enable unicorn/no-magic-escape-sequences */
})

it('allows asterisks when asked', () => {
	expect(() => {
		validateNamespace('*', true)
	}).not.toThrow()
})

it('sanitizes inconsistent unicode', () => {
	// Different unicode representations of the same character
	const basicNamespace = `A basic namespac${PRECOMPOSED_E_ACUTE}` // Encodes é
	const weirdNamespace = `a bASic namespace${COMBINING_ACUTE_ACCENT}` // Encodes é

	expect(basicNamespace.length).not.toEqual(weirdNamespace.length)

	const basicNamespaceSanitized = sanitizeNamespace(basicNamespace)
	const weirdNamespaceSanitized = sanitizeNamespace(weirdNamespace)

	expect(basicNamespaceSanitized.length).toEqual(weirdNamespaceSanitized.length)
	expect(basicNamespaceSanitized.toLowerCase()).toEqual(weirdNamespaceSanitized.toLowerCase())
})

it('sanitizes leading and trailing white space', () => {
	expect(sanitizeNamespace(' bla bla bla  ')).toMatchInlineSnapshot(`"bla bla bla"`)
})
