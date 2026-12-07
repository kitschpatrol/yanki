import { parse as yamlParse, stringify as yamlStringify } from 'yaml'

const BYTE_ORDER_MARK = '\u{FEFF}'
const FRONTMATTER_FENCE_REGEX = /^---[\t ]*$/u
const NEWLINE_REGEX = /\r?\n/u

export type Frontmatter = {
	deckName?: string
	noteId?: number
	tags?: string | string[]
}

/**
 * Update the noteId in the frontmatter of a markdown string.
 *
 * Used when a noteId is received from Anki after creating a note.
 *
 * String manipulation is ugly, but it ensures that the markdown format is
 * preserved verbatim. Running it through the unified AST and then
 * remarkStringify would possibly change the format.
 *
 * @param markdown Raw markdown string with frontmatter.
 * @param noteId The value to set the noteId to. If undefined, the noteId will
 *   be removed from the frontmatter. (Useful for testing.)
 *
 * @returns Raw markdown string with updated frontmatter.
 */
export async function setNoteIdInFrontmatter(
	markdown: string,
	noteId: number | undefined,
): Promise<string> {
	const { byteOrderMark, lines } = splitLines(markdown)
	const frontmatterEnd = getFrontmatterEnd(lines)

	if (frontmatterEnd === undefined) {
		// No frontmatter if no noteId is provided
		if (noteId === undefined) {
			return markdown
		}

		// Add frontmatter with noteID
		const newFrontmatter = yamlStringify({ noteId }).trim()

		return `${byteOrderMark}${['---', newFrontmatter, '---\n', ...lines].join('\n')}`
	}

	const frontmatter = lines.slice(1, frontmatterEnd).join('\n')
	const parsedFrontmatter = ((await yamlParse(frontmatter)) ?? {}) as Record<string, unknown>

	if (noteId === undefined) {
		delete parsedFrontmatter.noteId

		// Remove the frontmatter if it's empty after removing the noteId
		if (Object.keys(parsedFrontmatter).length === 0) {
			// Return markdown without frontmatter, trimming a single empty leading line if present
			const markdownWithoutFrontmatter = lines.slice(frontmatterEnd + 1)

			// Strip leading empty line if present
			// (This is a common artifact of formatting Markdown files with frontmatter)
			const remainingLines =
				markdownWithoutFrontmatter[0]?.trim() === ''
					? markdownWithoutFrontmatter.slice(1)
					: markdownWithoutFrontmatter

			return `${byteOrderMark}${remainingLines.join('\n')}`
		}
	} else {
		parsedFrontmatter.noteId = noteId
	}

	const newFrontmatter = yamlStringify(parsedFrontmatter, {
		lineWidth: 0,
	}).trim()

	const newLines = [...lines.slice(0, 1), newFrontmatter, ...lines.slice(frontmatterEnd)]

	return `${byteOrderMark}${newLines.join('\n')}`
}

/**
 * Splits Markdown into its lines, setting aside a leading byte order mark. The
 * Markdown parser skips the mark, so frontmatter starts right after it.
 */
function splitLines(markdown: string): { byteOrderMark: string; lines: string[] } {
	const byteOrderMark = markdown.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK : ''

	return { byteOrderMark, lines: markdown.slice(byteOrderMark.length).split(NEWLINE_REGEX) }
}

/**
 * Finds the end of the frontmatter by the Markdown parser's rules, so that a
 * note ID is only ever written where it will be read back. The opening `---`
 * fence has to be the first line, and both fences may only be followed by
 * spaces or tabs.
 *
 * @returns The index of the closing fence's line, or undefined if the lines
 *   don't start with frontmatter.
 */
function getFrontmatterEnd(lines: string[]): number | undefined {
	const [firstLine] = lines

	if (firstLine === undefined || !FRONTMATTER_FENCE_REGEX.test(firstLine)) {
		return undefined
	}

	const frontmatterEnd = lines.findIndex(
		(line, index) => index > 0 && FRONTMATTER_FENCE_REGEX.test(line),
	)

	return frontmatterEnd === -1 ? undefined : frontmatterEnd
}

/**
 * Currently used in testing only.
 *
 * @returns All frontmatter in the markdown as an object, or an empty object if
 *   no frontmatter is found.
 */
export async function getAllFrontmatter(markdown: string): Promise<Record<string, unknown>> {
	const { lines } = splitLines(markdown)
	const frontmatterEnd = getFrontmatterEnd(lines)

	if (frontmatterEnd === undefined) {
		return {}
	}

	// TODO rejoin with same ending...
	const frontmatter = lines.slice(1, frontmatterEnd).join('\n')

	return ((await yamlParse(frontmatter)) ?? {}) as Record<string, unknown>
}
