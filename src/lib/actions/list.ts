/* eslint-disable jsdoc/require-jsdoc */

import type { PartialDeep } from 'type-fest'
import { deepmerge } from 'deepmerge-ts'
import { YankiConnect } from 'yanki-connect'
import type { YankiNote } from '../model/note'
import type { GlobalOptions } from '../shared/types'
import { getFirstLineOfHtmlAsPlainText } from '../parse/rehype-utilities'
import { defaultGlobalOptions } from '../shared/types'
import { getRemoteNotes, requirePermission } from '../utilities/anki-connect'
import { validateAndSanitizeNamespace } from '../utilities/namespace'
import { truncateOnWordBoundary } from '../utilities/string'

export type ListOptions = Pick<GlobalOptions, 'ankiConnectOptions' | 'namespace'>

export const defaultListOptions: ListOptions = {
	...defaultGlobalOptions,
}

type ListResult = {
	duration: number
	namespace: string
	notes: YankiNote[]
}

/**
 * Description List notes currently in Anki...
 */
// eslint-disable-next-line unicorn/prefer-default-parameters -- Keeps the `null`-tolerant fallback; a default parameter does not replace `null` from untyped callers.
export async function listNotes(options?: PartialDeep<ListOptions>): Promise<ListResult> {
	const startTime = performance.now()

	const { ankiConnectOptions, namespace } = deepmerge(defaultListOptions, options ?? {})

	const sanitizedNamespace = validateAndSanitizeNamespace(namespace, true)

	const client = new YankiConnect(ankiConnectOptions)

	await requirePermission(client)

	const notes = await getRemoteNotes(client, sanitizedNamespace)

	return {
		duration: performance.now() - startTime,
		namespace: sanitizedNamespace,
		notes,
	}
}

export function formatListResult(result: ListResult): string {
	if (result.notes.length === 0) {
		return 'No notes found.'
	}

	const lines: string[] = []

	for (const note of result.notes) {
		const noteFrontText = truncateOnWordBoundary(
			getFirstLineOfHtmlAsPlainText(note.fields.Front),
			50,
		)
		lines.push(`Note ID ${note.noteId} ${noteFrontText}`)
	}

	return lines.join('\n')
}
