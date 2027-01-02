import { describe, expect, it } from 'vitest'
import { getNoteFromMarkdown } from '../src/lib'
import { setNoteIdInFrontmatter } from '../src/lib/model/frontmatter'

const BYTE_ORDER_MARK = '\u{FEFF}'
const FRONTMATTER = '---\nnoteId: 111\n---\n\n'
const CONTENT = 'Front content\n\n---\n\nBack content\n'

describe('setNoteIdInFrontmatter', () => {
	/**
	 * A note ID written to a file has to be the ID read from it on the next sync,
	 * and writing it must not change the note's content. The Markdown parser only
	 * treats a `---` fence on the very first line as the start of frontmatter,
	 * apart from a byte order mark, which it skips.
	 */
	it.each([
		{ markdown: `${FRONTMATTER}${CONTENT}`, name: 'frontmatter' },
		{ markdown: CONTENT, name: 'no frontmatter' },
		{
			markdown: `--- \nnoteId: 111\n---\t\n\n${CONTENT}`,
			name: 'spaces and tabs after its frontmatter fences',
		},
		{
			markdown: `${BYTE_ORDER_MARK}${FRONTMATTER}${CONTENT}`,
			name: 'a byte order mark before its frontmatter',
		},
		{
			markdown: `${BYTE_ORDER_MARK}${CONTENT}`,
			name: 'a byte order mark and no frontmatter',
		},
		{
			markdown: `\n${FRONTMATTER}${CONTENT}`,
			name: 'a blank line before its frontmatter',
		},
		{
			markdown: ` ${FRONTMATTER}${CONTENT}`,
			name: 'a space before its frontmatter',
		},
		{ markdown: `---\n---\n\n${CONTENT}`, name: 'empty frontmatter' },
		{ markdown: `---\n\n\n---\n\n${CONTENT}`, name: 'only blank lines in its frontmatter' },
		{ markdown: '---\nBack content\n---\n', name: 'text between its first two fences' },
		{
			markdown: '---\r\n\r\nBack content\r\n\r\n---\r\n',
			name: 'text between its first two fences and Windows line endings',
		},
		{
			markdown: `${BYTE_ORDER_MARK}---\n\nBack content\n\n---\n`,
			name: 'a byte order mark and text between its first two fences',
		},
		{
			markdown: '---\n\n- One\n- Two\n\n---\n\nMore content\n',
			name: 'a list between its first two fences',
		},
		{
			markdown: `---\n42\n---\n\n${CONTENT}`,
			name: 'a number between its first two fences',
		},
		{
			markdown: '---\n\n# Heading\n\n---\n\nMore content\n',
			name: 'a heading between its first two fences',
		},
		{
			markdown: '---\n\n**Bold** `code` [link](https://example.com)\n\n---\n\nMore content\n',
			name: 'formatted text between its first two fences',
		},
	])('writes a note ID that is read back from a note with $name', async ({ markdown }) => {
		const noteBefore = await getNoteFromMarkdown(markdown)
		const noteAfter = await getNoteFromMarkdown(await setNoteIdInFrontmatter(markdown, 222))

		expect(noteAfter).toEqual({ ...noteBefore, noteId: 222 })
	})

	it.each([
		{
			expected: `${BYTE_ORDER_MARK}---\nnoteId: 222\n---\n\n${CONTENT}`,
			markdown: `${BYTE_ORDER_MARK}${FRONTMATTER}${CONTENT}`,
			name: 'changing a note ID',
			noteId: 222,
		},
		{
			expected: `${BYTE_ORDER_MARK}---\nnoteId: 222\n---\n\n${CONTENT}`,
			markdown: `${BYTE_ORDER_MARK}${CONTENT}`,
			name: 'adding a note ID',
			noteId: 222,
		},
		{
			expected: `${BYTE_ORDER_MARK}${CONTENT}`,
			markdown: `${BYTE_ORDER_MARK}${FRONTMATTER}${CONTENT}`,
			name: 'removing a note ID',
			noteId: undefined,
		},
	])(
		'keeps a byte order mark at the start of the file when $name',
		async ({ expected, markdown, noteId }) => {
			expect(await setNoteIdInFrontmatter(markdown, noteId)).toBe(expected)
		},
	)

	it.each([
		{ content: 'Back content', name: 'text' },
		{ content: '- One\n- Two', name: 'a list' },
		{ content: '# Heading', name: 'a heading' },
		{ content: '**Bold** text', name: 'formatted text' },
	])('leaves $name between the first two fences untouched', async ({ content }) => {
		const markdown = `---\n\n${content}\n\n---\n`
		const markdownWithNoteId = await setNoteIdInFrontmatter(markdown, 222)

		expect(markdownWithNoteId).toBe(`---\nnoteId: 222\n---\n\n${markdown}`)
		expect(await setNoteIdInFrontmatter(markdownWithNoteId, undefined)).toBe(markdown)
		expect(await setNoteIdInFrontmatter(markdown, undefined)).toBe(markdown)
	})

	/**
	 * Frontmatter with a typo might hold a note ID. Treating it as content would
	 * add a second ID and recreate the note in Anki.
	 */
	it('throws on an invalid YAML mapping instead of treating it as content', async () => {
		await expect(
			setNoteIdInFrontmatter(`---\nnoteId: 111\ntitle: a: b\n---\n\n${CONTENT}`, 222),
		).rejects.toThrow('Nested mappings')
	})
})
