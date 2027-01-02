import { isMap, parseDocument, stringify as yamlStringify } from 'yaml'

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
// eslint-disable-next-line ts/require-await -- Callers expect a promise.
export async function setNoteIdInFrontmatter(
	markdown: string,
	noteId: number | undefined,
): Promise<string> {
	const { byteOrderMark, lines } = splitLines(markdown)
	const frontmatter = findFrontmatter(lines)

	if (frontmatter === undefined) {
		// No frontmatter if no noteId is provided
		if (noteId === undefined) {
			return markdown
		}

		// Add frontmatter with noteID
		const newFrontmatter = yamlStringify({ noteId }).trim()

		return `${byteOrderMark}${['---', newFrontmatter, '---\n', ...lines].join('\n')}`
	}

	const { end, values } = frontmatter

	if (noteId === undefined) {
		delete values.noteId

		// Remove the frontmatter if it's empty after removing the noteId
		if (Object.keys(values).length === 0) {
			// Return markdown without frontmatter, trimming a single empty leading line if present
			const markdownWithoutFrontmatter = lines.slice(end + 1)

			// Strip leading empty line if present
			// (This is a common artifact of formatting Markdown files with frontmatter)
			const remainingLines =
				markdownWithoutFrontmatter[0]?.trim() === ''
					? markdownWithoutFrontmatter.slice(1)
					: markdownWithoutFrontmatter

			return `${byteOrderMark}${remainingLines.join('\n')}`
		}
	} else {
		values.noteId = noteId
	}

	const newFrontmatter = yamlStringify(values, {
		lineWidth: 0,
	}).trim()

	const newLines = [...lines.slice(0, 1), newFrontmatter, ...lines.slice(end)]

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
 * Finds the frontmatter at the start of a note, so that a note ID is only ever
 * written where it will be read back.
 *
 * The fences follow the Markdown parser's rules. The opening `---` has to be
 * the first line, and both fences may only be followed by spaces or tabs.
 *
 * The YAML between them has to be a mapping, or blank. Anything else, such as
 * text or a list, can't hold a note ID, and is the content of a note that
 * starts with a thematic break because its front is empty. Markdown is often
 * invalid YAML, so that's only an error in a mapping.
 *
 * @returns The index of the closing fence's line and the parsed YAML, or
 *   undefined if the lines don't start with frontmatter.
 * @throws {Error} If the YAML between the fences is an invalid mapping.
 */
function findFrontmatter(
	lines: string[],
): undefined | { end: number; values: Record<string, unknown> } {
	const [firstLine] = lines

	if (firstLine === undefined || !FRONTMATTER_FENCE_REGEX.test(firstLine)) {
		return undefined
	}

	const end = lines.findIndex((line, index) => index > 0 && FRONTMATTER_FENCE_REGEX.test(line))

	if (end === -1) {
		return undefined
	}

	const yaml = lines.slice(1, end).join('\n')

	// Checked before parsing, since a Markdown heading is a comment in YAML, and
	// also parses as an empty document
	if (yaml.trim() === '') {
		return { end, values: {} }
	}

	const document = parseDocument(yaml)

	if (!isMap(document.contents)) {
		return undefined
	}

	const [error] = document.errors

	if (error !== undefined) {
		throw error
	}

	return { end, values: document.toJS() as Record<string, unknown> }
}

/**
 * Whether a note starts with frontmatter, as opposed to content that starts
 * with a thematic break.
 *
 * @throws {Error} If the YAML between the fences is an invalid mapping.
 */
export function hasFrontmatter(markdown: string): boolean {
	return findFrontmatter(splitLines(markdown).lines) !== undefined
}

/**
 * Currently used in testing only.
 *
 * @returns All frontmatter in the markdown as an object, or an empty object if
 *   no frontmatter is found.
 */
// eslint-disable-next-line ts/require-await -- Callers expect a promise.
export async function getAllFrontmatter(markdown: string): Promise<Record<string, unknown>> {
	return findFrontmatter(splitLines(markdown).lines)?.values ?? {}
}
