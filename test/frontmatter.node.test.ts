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
})
