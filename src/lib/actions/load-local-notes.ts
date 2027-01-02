/* eslint-disable jsdoc/require-jsdoc */

import { deepmerge } from 'deepmerge-ts'
import path from 'path-browserify-esm'
import type { YankiNote } from '../model/note'
import type { GlobalOptions } from '../shared/types'
import { getNoteFromMarkdown } from '../parse/parse'
import {
	defaultGlobalOptions,
	getDefaultFetchAdapter,
	getDefaultFileAdapter,
} from '../shared/types'
import { validateAndSanitizeNamespace } from '../utilities/namespace'

export type LoadOptions = Pick<
	GlobalOptions,
	| 'allFilePaths'
	| 'basePath'
	| 'fetchAdapter'
	| 'fileAdapter'
	| 'namespace'
	| 'obsidianVault'
	| 'strictLineBreaks'
	| 'syncMediaAssets'
>

const defaultLoadOptions: LoadOptions = {
	...defaultGlobalOptions,
}

export type LocalNote = {
	filePath: string
	filePathOriginal: string
	markdown: string
	note: YankiNote
}

export async function loadLocalNotes(
	allLocalFilePaths: string[],
	// eslint-disable-next-line unicorn/prefer-default-parameters -- Keeps the `null`-tolerant fallback; a default parameter does not replace `null` from untyped callers.
	options: Partial<LoadOptions>,
): Promise<LocalNote[]> {
	const {
		allFilePaths,
		basePath,
		fetchAdapter = getDefaultFetchAdapter(),
		fileAdapter = await getDefaultFileAdapter(),
		namespace,
		obsidianVault,
		strictLineBreaks,
		syncMediaAssets,
		// eslint-disable-next-line ts/no-unnecessary-condition
	} = deepmerge(defaultLoadOptions, options ?? {})

	const sanitizedNamespace = validateAndSanitizeNamespace(namespace)

	allLocalFilePaths.sort((a, b) => a.localeCompare(b))

	// Use file paths as deck names, can do this before rename since names only
	// affect note names not directory names
	const deckNamesFromFilePaths = getDeckNamesFromFilePaths(allLocalFilePaths)

	// Parallelize file reading and parsing for better performance
	const localNotes: LocalNote[] = await Promise.all(
		allLocalFilePaths.map(async (filePath, index) => {
			// TODO normalization?
			const markdown = await fileAdapter.readFile(filePath)

			const note = await getNoteFromMarkdown(markdown, {
				allFilePaths,
				basePath,
				fetchAdapter,
				fileAdapter,
				namespace: sanitizedNamespace,
				namespaceValidationAndSanitization: false, // Optimization
				obsidianVault,
				sourcePath: filePath,
				strictLineBreaks,
				syncMediaAssets,
			})

			if (note.deckName === '') {
				// TODO normalization?
				note.deckName = deckNamesFromFilePaths[index] ?? ''
			}

			return {
				filePath,
				filePathOriginal: filePath,
				markdown,
				note,
			}
		}),
	)

	return localNotes
}

type DeckNamesFromFilePathsOptions = {
	mode: 'common-parent' | 'common-root'
}

const defaultDeckNamesFromFilePathsOptions: DeckNamesFromFilePathsOptions = {
	mode: 'common-root',
}

/**
 * Helper function to infer deck names from file paths if `deckName` not defined
 * in the note's frontmatter.
 *
 * `deckName` will always override the inferred deck name.
 *
 * Depends on the context of _all_ file paths passed to `syncNoteFiles`.
 *
 * Example of paths -> deck names with `common-root`: /base/foo/note.md -> foo
 * /base/foo/baz/note.md -> foo::baz
 *
 * Example of paths -> deck names with `common-root`: /base/foo/note.md -> foo
 * /base/foo/note.md -> foo
 *
 * Example of paths -> deck names with `common-parent`: /base/foo/note.md ->
 * base::foo /base/foo/baz/note.md -> base::foo::baz
 *
 * Example of paths -> deck names with `common-parent`: /base/foo/note.md -> foo
 * /base/foo/note.md -> foo
 *
 * @param absoluteFilePaths Absolute paths to all markdown Anki note files.
 *   (Ensures proper resolution if path module is polyfilled.)
 *
 * @returns Array of ::-delimited deck paths
 */
function getDeckNamesFromFilePaths(
	absoluteFilePaths: string[],
	options: Partial<DeckNamesFromFilePathsOptions> = {},
): string[] {
	const { mode } = deepmerge(defaultDeckNamesFromFilePathsOptions, options)

	if (absoluteFilePaths.length === 0) {
		return []
	}

	const filePathSegments = absoluteFilePaths.map((filePath) =>
		path.dirname(filePath).split(path.sep),
	)

	// Trim to the shortest common path
	// eslint-disable-next-line unicorn/no-array-reduce
	const commonPathSegments = filePathSegments.reduce((acc, pathSegments) => {
		const commonPath = acc.filter((segment, index) => segment === pathSegments[index])
		return commonPath
	})

	// Does the root segment have a file in it?
	const lastSegmentHasFile = filePathSegments.some(
		(pathSegments) => pathSegments.at(-1) === commonPathSegments.at(-1),
	)

	// Kinda tricky
	const offset =
		mode === 'common-parent' ? (lastSegmentHasFile ? 1 : 1) : lastSegmentHasFile ? 1 : 0

	const deckNamesWithShortestCommonPath = filePathSegments.map((pathSegments) =>
		pathSegments.slice(commonPathSegments.length - offset).join('::'),
	)

	return deckNamesWithShortestCommonPath
}
