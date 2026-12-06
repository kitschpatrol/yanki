/* eslint-disable max-depth */
/* eslint-disable ts/no-unnecessary-condition */
/* eslint-disable jsdoc/require-jsdoc */

import type { YankiConnect } from 'yanki-connect'
import { uint8ArrayToBase64 } from 'uint8array-extras'
import { AnkiConnectUnreachableError } from 'yanki-connect'
import type { YankiModelName } from '../model/model'
import type { YankiNote } from '../model/note'
import type { Media } from '../parse/rehype-utilities'
import type { FileAdapter } from '../shared/types'
import { legacyYankiModelNames, yankiModelNames, yankiModels } from '../model/model'
import { extractMediaFromHtml } from '../parse/rehype-utilities'
import { defaultGlobalOptions } from '../shared/types'
import { getSlugifiedNamespace } from './namespace'
import { isUrl } from './url'

async function ensureModelExists(
	client: YankiConnect,
	model: (typeof yankiModels)[number],
): Promise<void> {
	try {
		await client.model.createModel(model)
	} catch (error) {
		if (error instanceof Error && error.message === 'Model name already exists') {
			return
		}

		throw error
	}
}

export async function deleteNotes(client: YankiConnect, notes: YankiNote[], dryRun = false) {
	if (dryRun) {
		return
	}

	const noteIds = notes.map((note) => note.noteId).filter((noteId) => noteId !== undefined)
	await client.note.deleteNotes({ notes: noteIds })
}

// export async function deleteNote(client: YankiConnect, note: YankiNote, dryRun = false) {
// 	if (note.noteId === undefined) {
// 		throw new Error('Note ID is undefined')
// 	}

// 	if (dryRun) {
// 		return
// 	}

// 	await client.note.deleteNotes({ notes: [note.noteId] })
// }

/**
 * Add a note to Anki.
 *
 * Does "just in time" creation of requisite models and decks.
 *
 * Duplicates will be created if present in the source. It's up to the user to
 * manage their Markdown files as they like.
 *
 * @param client An instance of YankiConnect
 * @param note The note to add
 * @param dryRun If true, the note will not be created and an ID of 0 will be
 *   returned
 *
 * @returns The ID of the newly created note in Anki
 * @throws {Error}
 */
export async function addNote(
	client: YankiConnect,
	note: YankiNote,
	dryRun: boolean,
	fileAdapter?: FileAdapter,
): Promise<number> {
	if (note.noteId !== undefined) {
		throw new Error('Note already has an ID')
	}

	if (dryRun) {
		return 0
	}

	let newNote: number | undefined
	try {
		// The client returns null on failure, but the project convention is undefined
		newNote =
			(await client.note.addNote({
				note: {
					...note,
					options: {
						allowDuplicate: true,
					},
				},
			})) ?? undefined
	} catch (error) {
		if (error instanceof Error) {
			if (error.message === `model was not found: ${note.modelName}`) {
				// Create the model and try again
				const model = yankiModels.find((model) => model.modelName === note.modelName)
				if (model === undefined) {
					throw new Error(`Model not found: ${note.modelName}`, { cause: error })
				}

				await ensureModelExists(client, model)

				newNote = await addNote(client, note, dryRun, fileAdapter)
			} else if (error.message === `deck was not found: ${note.deckName}`) {
				// Create the deck and try again

				if (note.deckName === '') {
					throw new Error('Deck name is empty', { cause: error })
				}

				await client.deck.createDeck({ deck: note.deckName })
				newNote = await addNote(client, note, dryRun, fileAdapter)
			} else {
				// Do this in parse.ts instead to simplify future local / remote diffs
				// Anki won't create notes if the front field is blank, but we want
				// parity between markdown files and notes at all costs, so we'll put
				// in a placeholder if the front is empty.
				// if (error.message === 'cannot create note because it is empty') {
				// 	return addNote(
				// 		client,
				// 		// eslint-disable-next-line ts/naming-convention
				// 		{ ...note, fields: { ...note.fields, Front: '<p><em>(Empty)</em></p>' } },
				// 		dryRun,
				// 	)
				// }

				throw error
			}
		} else {
			throw new TypeError('Unknown error', { cause: error })
		}
	}

	if (newNote === undefined) {
		throw new Error('Note creation failed')
	}

	await uploadMediaForNote(client, note, dryRun, fileAdapter)

	return newNote
}

/**
 * Changes a note's type, fields, and tags in Anki, creating the note type first
 * if it's missing.
 *
 * @param client An instance of YankiConnect
 * @param note A note read from a markdown file, with its new note type
 * @param noteId The ID of the note in Anki
 * @param tags Every tag the note should have in Anki, replacing its current
 *   tags
 * @throws {Error} If AnkiConnect rejects the update for any reason other than a
 *   missing Yanki note type
 */
async function changeNoteModel(
	client: YankiConnect,
	note: YankiNote,
	noteId: number,
	tags: string[],
): Promise<void> {
	// The updateNoteModel command will update:
	// - fields
	// - tags
	// - assigned model
	const params = { note: { ...note, id: noteId, tags } }

	try {
		await client.note.updateNoteModel(params)
	} catch (error) {
		if (!(error instanceof Error)) {
			throw new TypeError('Unknown error', { cause: error })
		}

		if (error.message !== `Model '${note.modelName}' not found`) {
			// TODO What about missing decks?
			// updateNoteModel does not throw deck exceptions...
			throw error
		}

		// Create the model and try again
		const model = yankiModels.find((model) => model.modelName === note.modelName)
		if (model === undefined) {
			throw new Error(`Model not found: ${note.modelName}`, { cause: error })
		}

		await ensureModelExists(client, model)
		await client.note.updateNoteModel(params)
	}
}

/**
 * Updates a note in Anki.
 *
 * @param client An instance of YankiConnect
 * @param localNote A note read from a markdown file
 * @param remoteNote A note loaded from Anki
 *
 * @returns True if the note was updated, false otherwise.
 * @throws {Error} If the local note ID or remote note cards are undefined, or
 *   if model/deck errors occur.
 */
export async function updateNote(
	client: YankiConnect,
	localNote: YankiNote,
	remoteNote: YankiNote,
	dryRun: boolean,
	fileAdapter?: FileAdapter,
): Promise<boolean> {
	// Check if tags are different
	if (localNote.noteId === undefined) {
		throw new Error('Local note ID is undefined')
	}

	if (remoteNote.cards === undefined) {
		throw new Error('Remote note cards are undefined')
	}

	let updated = false

	// Check if decks are different
	// Doing this first fixes https://github.com/kitschpatrol/yanki-obsidian/issues/34
	if (localNote.deckName !== remoteNote.deckName) {
		if (localNote.deckName === '') {
			throw new Error('Local deck name is empty')
		}

		if (!dryRun) {
			// Remember that the local remoteNote object's deck name is not updated...
			await client.deck.changeDeck({ cards: remoteNote.cards, deck: localNote.deckName })
		}

		updated = true
	}

	const fieldsChanged = !areFieldsEqual(localNote.fields, remoteNote.fields)
	const tagsChanged = !areTagsEqual(localNote.tags ?? [], remoteNote.tags ?? [])
	const modelChanged = localNote.modelName !== remoteNote.modelName

	if (fieldsChanged || tagsChanged || modelChanged) {
		if (!dryRun) {
			const tags = getTagsToWrite(localNote.tags ?? [], remoteNote.tags ?? [])

			if (modelChanged) {
				await changeNoteModel(client, localNote, localNote.noteId, tags)
			} else {
				// Fields the local note leaves out are cleared, as updateNoteModel does
				const fields = {
					...Object.fromEntries(Object.keys(remoteNote.fields).map((name) => [name, ''])),
					...localNote.fields,
				}

				// AnkiConnect 26.x runs updateNoteModel as a note type conversion even
				// when the note type stays the same, which marks the collection's
				// schema as modified and makes Anki require a full sync with AnkiWeb.
				// Unchanged parts are left out because AnkiConnect 25.x rewrites tags
				// one at a time, resetting Anki's main window for each.
				await client.note.updateNote({
					note: fieldsChanged
						? { fields, id: localNote.noteId, ...(tagsChanged && { tags }) }
						: { id: localNote.noteId, tags },
				})
			}

			// Always try to update media, in case media assets are missing from Anki
			// Check happens in uploadMediaForNote
			await uploadMediaForNote(client, localNote, dryRun, fileAdapter)
		}

		updated = true
	}

	return updated
}

/**
 * Helper to compare local and remote field contents.
 *
 * @returns True if the fields are equal, false otherwise.
 */
function areFieldsEqual(
	localFields: Record<string, string>,
	remoteFields: Record<string, string>,
): boolean {
	// Limit to front and back keys at the moment
	const keys = ['Front', 'Back', 'Extra']

	for (const key of keys) {
		const localValue = Object.hasOwn(localFields, key) ? localFields[key] : undefined
		const remoteValue = Object.hasOwn(remoteFields, key) ? remoteFields[key] : undefined

		// Both fields have the key (e.g. Extra)
		if (localValue !== undefined && remoteValue !== undefined) {
			if (localValue.normalize('NFC') !== remoteValue.normalize('NFC')) {
				return false
			}
		}
		// Only one fields has the key
		else if (localValue !== undefined || remoteValue !== undefined) {
			return false
		}
	}

	return true
}

/**
 * Compares a note read from a markdown file with a note loaded from Anki. The
 * order of the two notes matters for their tags, see `areTagsEqual`.
 *
 * @returns True if the notes are equal, false otherwise.
 */
export function areNotesEqual(
	localNote: YankiNote,
	remoteNote: YankiNote,
	includeId = true,
): boolean {
	// Early exit on simple comparisons before expensive field/tag checks
	if (includeId && localNote.noteId !== remoteNote.noteId) {
		return false
	}

	if (
		localNote.deckName !== remoteNote.deckName ||
		localNote.modelName !== remoteNote.modelName ||
		!areFieldsEqual(localNote.fields, remoteNote.fields) ||
		!areTagsEqual(localNote.tags ?? [], remoteNote.tags ?? [])
	) {
		return false
	}

	return true
}

/**
 * Tags Anki uses to record study state: its scheduler adds `leech` to notes
 * with a card that keeps lapsing, and the reviewer's Mark Note command toggles
 * `marked`. Yanki leaves them alone like the rest of a note's review history,
 * so they are never removed from a note in Anki.
 */
const STUDY_STATE_TAGS = new Set(['leech', 'marked'])

/**
 * Anki treats tags that differ only by case as the same tag.
 */
function normalizeTag(tag: string): string {
	return tag.normalize('NFC').toLowerCase()
}

/**
 * Helper function to compare a local note's tags with its remote note's tags.
 * Note some nuances around case insensitivity as discussed here:
 * https://github.com/kitschpatrol/yanki-obsidian/issues/44 Duplicate tags are
 * ignored in Anki, so we ignore them here: ['yes', 'yes'] is considered equal
 * to ['yes']. Tags in different orders are considered equal: ['yes', 'no'] is
 * considered equal to ['no', 'yes'].
 *
 * Study state tags found only on the remote note are not a difference: ['yes']
 * is considered equal to a remote ['yes', 'leech'].
 *
 * @returns True if the tags are equal, false otherwise.
 */
function areTagsEqual(localTags: string[], remoteTags: string[]): boolean {
	const localTagsSet = new Set(localTags.map((tag) => normalizeTag(tag)))
	const remoteTagsSet = new Set(remoteTags.map((tag) => normalizeTag(tag)))

	return (
		localTagsSet.isSubsetOf(remoteTagsSet) &&
		remoteTagsSet.difference(localTagsSet).isSubsetOf(STUDY_STATE_TAGS)
	)
}

/**
 * Builds the tag list to send to Anki when a note's tags are replaced.
 *
 * @returns The local note's tags, followed by any study state tags found only
 *   on the remote note.
 */
function getTagsToWrite(localTags: string[], remoteTags: string[]): string[] {
	const localTagsSet = new Set(localTags.map((tag) => normalizeTag(tag)))
	const remoteStudyStateTags = remoteTags.filter((tag) => {
		const normalizedTag = normalizeTag(tag)
		return STUDY_STATE_TAGS.has(normalizedTag) && !localTagsSet.has(normalizedTag)
	})

	return [...localTags, ...remoteStudyStateTags]
}

/**
 * Get all notes from Anki that match the model prefix.
 *
 * @param client An instance of YankiConnect
 * @param namespace The value of the YankiNamespace field, or search with '*' to
 *   get all notes. Defaults to the global default namespace.
 *
 * @returns An array of YankiNote objects
 * @throws {Error}
 */
export async function getRemoteNotes(
	client: YankiConnect,
	namespace = defaultGlobalOptions.namespace,
): Promise<YankiNote[]> {
	const noteIds = await client.note.findNotes({ query: `"YankiNamespace:${namespace}"` })

	// The findNotes function can return IDs for notes that notesInfo no longer
	// resolves — e.g. transient phantoms left behind when addNote retried after a
	// missing model/deck error. Drop those undefined entries so callers can rely
	// on every returned note being fully populated.
	const notes = await getRemoteNotesById(client, noteIds)
	return notes.filter((note): note is YankiNote => note !== undefined)
}

function getFieldValue(field: undefined | { value: string }): string {
	return field?.value ?? ''
}

/**
 * Get all data from Anki required to populate the YankiNote type.
 *
 * Handles some extra footwork to identify the deck name and validate the model
 * name. There's no way to get everything we need in one shot from AnkiConnect.
 *
 * @param client An instance of YankiConnect
 * @param noteIds An array of note IDs (from `findNotes`) to fetch
 *
 * @returns Array positionally aligned with `noteIds`. Entries are `undefined`
 *   when `notesInfo` does not resolve the corresponding ID — `findNotes` can
 *   return phantom IDs (e.g. left behind by `addNote` retries) that no longer
 *   exist as notes.
 * @throws {Error} If an unknown model name or multiple decks are found for a
 *   note, or if no deck is found.
 */
async function getRemoteNotesById(
	client: YankiConnect,
	noteIds: number[],
): Promise<Array<undefined | YankiNote>> {
	const ankiNotes = await client.note.notesInfo({ notes: noteIds })

	if (ankiNotes.every((ankiNote) => ankiNote.noteId === undefined)) {
		// All undefined, return early

		// Array.from({ length }) creates an array of `undefined` elements
		return Array.from<undefined>({ length: ankiNotes.length })
	}

	const yankiNotes: Array<undefined | YankiNote> = []

	// Have to fish decks out of the card IDs
	const allCardIds = ankiNotes.flatMap((note) => note.cards ?? [])
	const deckToCardMap = await client.deck.getDecks({ cards: allCardIds })

	// Map card IDs to deck names for easy lookup
	const cardIdToDeckMap = new Map<number, string>()
	for (const [deck, cards] of Object.entries(deckToCardMap)) {
		for (const card of cards) {
			cardIdToDeckMap.set(card, deck)
		}
	}

	const filteredDeckNames = await getFilteredDeckNames(client, cardIdToDeckMap)

	// Populated on first use, since only notes in filtered decks need it
	let homeDeckCandidates: HomeDeckCandidate[] | undefined

	for (const ankiNote of ankiNotes) {
		if (ankiNote.noteId === undefined) {
			yankiNotes.push(undefined)
			continue
		}

		if (![...legacyYankiModelNames, ...yankiModelNames].includes(ankiNote.modelName)) {
			// Alternately, check if the model name is in the list of models and recreate by setting to undefined?
			throw new Error(`Unknown model name ${ankiNote.modelName} for note ${ankiNote.noteId}`)
		}

		// Cards from the same technically can be moved to different decks in Anki
		// GUI, but Yanki does not support this!
		const deckNamesForNote = [...new Set(ankiNote.cards.map((card) => cardIdToDeckMap.get(card)))]

		if (deckNamesForNote.length > 1) {
			// No longer considering this an error
			// Filtered decks sometimes seem to create a second note... sometimes not
			// console.warn(
			// 	`Multiple decks found for cards in note ${ankiNote.noteId}. Yanki does not support this.`,
			// )
		}

		let deckName = deckNamesForNote.at(0)
		if (deckName === undefined) {
			throw new Error(`No deck found for cards in note ${ankiNote.noteId}`)
		}

		// Look up matching "real" non-filtered decks if the note is in a filtered deck
		if (filteredDeckNames.has(deckName)) {
			homeDeckCandidates ??= await getHomeDeckCandidates(client, filteredDeckNames)
			const homeDeckName = await findHomeDeckNameForNote(
				client,
				homeDeckCandidates,
				ankiNote.noteId,
			)

			if (homeDeckName === undefined) {
				throw new Error(`No matching non-filtered deck found for note ${ankiNote.noteId}`)
			}

			// Update deck name
			deckName = homeDeckName
		} else {
			// Deck is good, leave it alone
		}

		// Picture, sound, etc. fields are never provided
		yankiNotes.push({
			cards: ankiNote.cards,
			deckName,
			fields: {
				Back: getFieldValue(ankiNote.fields.Back),
				...(ankiNote.fields.Extra !== undefined && { Extra: getFieldValue(ankiNote.fields.Extra) }),
				Front: getFieldValue(ankiNote.fields.Front),
				YankiNamespace: getFieldValue(ankiNote.fields.YankiNamespace),
			},
			modelName: ankiNote.modelName as YankiModelName, // Checked above
			noteId: ankiNote.noteId,
			tags: ankiNote.tags,
		})
	}

	return yankiNotes
}

/**
 * Names of the filtered ("dynamic") decks currently holding any of the given
 * cards. Anki's `deck:filtered` search works on every supported release, while
 * AnkiConnect 26.10.11.0 and later fail `getDeckConfig` for filtered decks.
 */
async function getFilteredDeckNames(
	client: YankiConnect,
	cardIdToDeckMap: Map<number, string>,
): Promise<Set<string>> {
	const filteredCardIds = await client.card.findCards({ query: 'deck:filtered' })
	const filteredDeckNames = new Set<string>()

	for (const cardId of filteredCardIds) {
		const deckName = cardIdToDeckMap.get(cardId)
		if (deckName !== undefined) {
			filteredDeckNames.add(deckName)
		}
	}

	return filteredDeckNames
}

type HomeDeckCandidate = {
	deckId: number
	deckName: string
	/** Notes with a card in this deck or returning to it, fetched on first use */
	noteIds: number[] | undefined
}

/**
 * Every deck that could be the home deck of a note whose cards are in a
 * filtered deck. Filtered decks holding none of the synced cards remain
 * candidates, but never match.
 */
async function getHomeDeckCandidates(
	client: YankiConnect,
	filteredDeckNames: Set<string>,
): Promise<HomeDeckCandidate[]> {
	const deckNamesAndIds = await client.deck.deckNamesAndIds()

	return Object.entries(deckNamesAndIds)
		.filter(([deckName]) => !filteredDeckNames.has(deckName))
		.map(([deckName, deckId]) => ({ deckId, deckName, noteIds: undefined }))
}

/**
 * Find the home deck of a note whose cards are in a filtered deck. Anki's
 * `did:` search matches a card by its current or home deck, and unlike a
 * `deck:` search it ignores child decks, so a filtered child deck can't make
 * its parent look like the home deck.
 *
 * @returns The name of the note's home deck, or undefined if none is found.
 */
async function findHomeDeckNameForNote(
	client: YankiConnect,
	homeDeckCandidates: HomeDeckCandidate[],
	noteId: number,
): Promise<string | undefined> {
	for (const candidate of homeDeckCandidates) {
		candidate.noteIds ??= await client.note.findNotes({ query: `did:${candidate.deckId}` })

		if (candidate.noteIds.includes(noteId)) {
			return candidate.deckName
		}
	}

	return undefined
}

export async function deleteOrphanedDecks(
	client: YankiConnect,
	activeNotes: YankiNote[],
	originalNotes: YankiNote[],
	dryRun: boolean,
): Promise<string[]> {
	const activeNoteDeckNames = [...new Set(activeNotes.map((note) => note.deckName))].filter(Boolean)

	const originalNoteDeckNames = [...new Set(originalNotes.map((note) => note.deckName))].filter(
		Boolean,
	)

	// Decks that held notes, and whose tree no active note remains in or arrives in
	const orphanedDeckNames = originalNoteDeckNames.filter((deckName) =>
		activeNoteDeckNames.every((activeDeckName) => !isInDeckTree(activeDeckName, deckName)),
	)

	// Check the parent deck of each orphaned deck
	const orphanedParentDeckNames: string[] = []
	for (const orphanedDeckName of orphanedDeckNames) {
		orphanedParentDeckNames.push(
			...getOrphanedParentDeckNames(orphanedDeckName, activeNoteDeckNames),
		)
	}

	const deckDeletionCandidates = (
		[...new Set([...orphanedDeckNames, ...orphanedParentDeckNames])] as string[]
	).toSorted()
	if (deckDeletionCandidates.length === 0) {
		return []
	}

	const existingDecks = await client.deck.deckNamesAndIds()

	// A dry run leaves every card in place, so subtract the cards a real run
	// would have cleared out by now: those of deleted notes, and those of notes
	// moving to another deck, which is never inside a candidate's tree.
	const activeDeckNames = new Map(activeNotes.map((note) => [note.noteId, note.deckName]))
	const cardsToRemove = new Set(
		dryRun
			? originalNotes
					.filter((note) => {
						const activeDeckName = activeDeckNames.get(note.noteId)
						return activeDeckName === undefined || !isSameDeck(activeDeckName, note.deckName)
					})
					.flatMap((note) => note.cards ?? [])
			: [],
	)
	const decksToDelete: string[] = []

	for (const deckName of deckDeletionCandidates) {
		if (existingDecks[deckName] === undefined) {
			console.warn(`Deck not found for deck name: ${deckName}`)
			continue
		}

		// Deleting a parent also deletes its descendants. Due counts omit
		// suspended, buried, and future-due cards, while total_in_deck may
		// count only the parent's own cards. Search actual cards instead.
		// Numeric IDs avoid wildcard/quoting rules in deck names. did: also
		// includes cards whose home deck is here while in a filtered deck.
		const query = Object.entries(existingDecks)
			.filter(([name]) => isInDeckTree(name, deckName))
			.map(([, id]) => `did:${id}`)
			.join(' OR ')
		const cards = await client.card.findCards({ query })
		if (cards.every((card) => cardsToRemove.has(card))) {
			decksToDelete.push(deckName)
		}
	}

	if (!dryRun && decksToDelete.length > 0) {
		await client.deck.deleteDecks({
			cardsToo: true,
			decks: withoutDescendantDecks(decksToDelete),
		})
	}

	return decksToDelete
}

/**
 * Anki treats deck names that differ only by case as the same deck.
 */
function isSameDeck(deckName: string, otherDeckName: string): boolean {
	return deckName.toLowerCase() === otherDeckName.toLowerCase()
}

/**
 * Whether a deck is the given root deck or one of its descendants.
 */
function isInDeckTree(deckName: string, rootDeckName: string): boolean {
	return (
		isSameDeck(deckName, rootDeckName) ||
		deckName.toLowerCase().startsWith(`${rootDeckName.toLowerCase()}::`)
	)
}

/**
 * Anki removes a deck's children along with the deck itself, and AnkiConnect
 * 26.x fails a `deleteDecks` request that names a deck an earlier entry already
 * removed that way. Drop every deck that has an ancestor in the list.
 */
function withoutDescendantDecks(deckNames: string[]): string[] {
	return deckNames.filter((deckName) =>
		deckNames.every((otherDeckName) => !deckName.startsWith(`${otherDeckName}::`)),
	)
}

/**
 * Walk up an orphaned deck's ancestry, collecting parent deck names until one
 * is found that still has an active note in its tree.
 */
function getOrphanedParentDeckNames(
	orphanedDeckName: string,
	activeNoteDeckNames: string[],
): string[] {
	const orphanedParentDeckNames: string[] = []
	const parts = orphanedDeckName.split('::')

	while (parts.length > 1) {
		parts.pop()
		const parentDeckName = parts.join('::')
		if (activeNoteDeckNames.some((deckName) => isInDeckTree(deckName, parentDeckName))) {
			break
		}

		orphanedParentDeckNames.push(parentDeckName)
	}

	return orphanedParentDeckNames
}

/**
 * Global! Does not respect namespace. You can write namespace checks into your
 * css if you want.
 */
export async function updateModelStyle(
	client: YankiConnect,
	modelName: string,
	css: string,
	dryRun: boolean,
): Promise<boolean> {
	// Get original css

	// Create model on demand if necessary
	let currentCss: string | undefined
	try {
		const { css: existingCss } = await client.model.modelStyling({ modelName })
		currentCss = existingCss
	} catch (error) {
		if (error instanceof Error) {
			if (error.message === `model was not found: ${modelName}`) {
				// Create the model and try again
				const model = yankiModels.find((model) => model.modelName === modelName)
				if (model === undefined) {
					throw new Error(`Model not found: ${modelName}`, { cause: error })
				}

				if (dryRun) {
					return false
				}

				await ensureModelExists(client, model)

				return updateModelStyle(client, model.modelName, css, dryRun)
			}

			throw error
		}

		throw new TypeError('Unknown error', { cause: error })
	}

	if (currentCss !== undefined && currentCss === css) {
		return false
	}

	if (!dryRun) {
		await client.model.updateModelStyling({
			model: {
				css,
				name: modelName,
			},
		})
	}

	return true
}

export async function getModelStyle(
	client: YankiConnect,
	modelName: string = yankiModelNames[0]!,
): Promise<string> {
	const { css } = await client.model.modelStyling({ modelName })
	return css
}

/**
 * Upload all media files for a note to Anki.
 *
 * @returns Original source name of media files uploaded
 */
async function uploadMediaForNote(
	client: YankiConnect,
	note: YankiNote,
	dryRun: boolean,
	fileAdapter?: FileAdapter,
): Promise<Media[]> {
	// Upload media
	const mediaPaths = extractMediaFromHtml(
		`${note.fields.Front}\n${note.fields.Back}\n${note.fields.Extra}`,
	)

	const uploadedMedia = []

	for (const { filename, originalSrc } of mediaPaths) {
		// Check if it already exists... TODO optimization
		const existing = await client.media.getMediaFilesNames({ pattern: filename })

		if (existing.length === 0) {
			if (!dryRun) {
				try {
					const ankiMediaFilename = await client.media.storeMediaFile(
						isUrl(originalSrc)
							? {
									deleteExisting: true,
									filename,
									url: originalSrc,
								}
							: {
									data: uint8ArrayToBase64(await fileAdapter!.readFileBuffer(originalSrc)),
									deleteExisting: true,
									filename,
								},
					)

					if (filename !== ankiMediaFilename) {
						console.warn(
							`Anki media filename mismatch: Expected: "${filename}" -> Received: "${ankiMediaFilename}"`,
						)
					}
				} catch (error) {
					// E.g. offline...
					console.warn(`Anki could not store media file: "${filename}"\n${String(error)}`)
				}
			}

			uploadedMedia.push({
				filename,
				originalSrc,
			})
		} else {
			// Debugging
			// console.log(`Media file ${filename} already exists in Anki`)
		}
	}

	return uploadedMedia
}

export async function reconcileMedia(
	client: YankiConnect,
	liveNotes: YankiNote[],
	namespace: string,
	dryRun: boolean,
	fileAdapter?: FileAdapter,
): Promise<{ deleted: string[]; reuploaded: string[] }> {
	if (dryRun) {
		return { deleted: [], reuploaded: [] }
	}

	// Note this always includes a `yanki-` prefix for ease of identification
	// in the Anki media asset manager UI
	const slugifiedNamespace = getSlugifiedNamespace(namespace)

	const expectedMedia: Media[] = []
	for (const note of liveNotes) {
		// Room for optimization to avoid re-parsing the HTML...
		const mediaPaths = extractMediaFromHtml(
			`${note.fields.Front}\n${note.fields.Back}\n${note.fields.Extra}`,
		)
		for (const media of mediaPaths) {
			expectedMedia.push(media)
		}
	}

	const activeMediaFilenames = new Set(expectedMedia.map(({ filename }) => filename))

	const allMediaInNamespace = await client.media.getMediaFilesNames({
		pattern: `${slugifiedNamespace}-*`,
	})

	// Delete media in Anki but NOT in expected list
	const deletedMediaFilenames: string[] = []
	for (const remoteMediaFilename of allMediaInNamespace) {
		if (activeMediaFilenames.has(remoteMediaFilename)) {
			continue
		}

		await client.media.deleteMediaFile({ filename: remoteMediaFilename })
		deletedMediaFilenames.push(remoteMediaFilename)
	}

	// Re-upload media in expected list but NOT in Anki
	const reuploadedMediaFilenames: string[] = []
	for (const { filename, originalSrc } of expectedMedia) {
		if (!allMediaInNamespace.includes(filename)) {
			try {
				if (isUrl(originalSrc)) {
					await client.media.storeMediaFile({
						deleteExisting: true,
						filename,
						url: originalSrc,
					})
					reuploadedMediaFilenames.push(filename)
				} else if (fileAdapter === undefined) {
					console.warn(
						`Could not re-upload local media file "${filename}": no file adapter provided`,
					)
				} else {
					await client.media.storeMediaFile({
						data: uint8ArrayToBase64(await fileAdapter.readFileBuffer(originalSrc)),
						deleteExisting: true,
						filename,
					})
					reuploadedMediaFilenames.push(filename)
				}
			} catch (error) {
				console.warn(`Anki could not re-upload media file: "${filename}"\n${String(error)}`)
			}
		}
	}

	return { deleted: deletedMediaFilenames, reuploaded: reuploadedMediaFilenames }
}

/**
 * Request permission to access Anki through AnkiConnect, and throw if Anki
 * can't be reached.
 *
 * @throws {Error} If Anki is unreachable, with the
 *   `AnkiConnectUnreachableError` as its `cause`, or if access is denied
 */
export async function requirePermission(client: YankiConnect): Promise<void> {
	let response: Awaited<ReturnType<YankiConnect['miscellaneous']['requestPermission']>>
	try {
		response = await client.miscellaneous.requestPermission()
	} catch (error) {
		if (error instanceof AnkiConnectUnreachableError) {
			throw new Error('Anki is unreachable. Is Anki running?', { cause: error })
		}

		throw error
	}

	if (response.permission === 'denied') {
		throw new Error(
			'Permission denied, please add this source to the "webCorsOriginList" in the AnkiConnect add-on configuration options.',
		)
	}
}

/**
 * Request permission to access Anki through AnkiConnect.
 *
 * @returns 'ankiUnreachable' if Anki is not open, or 'granted' if everything is
 *   copacetic
 * @throws {Error} If access is denied
 */
export async function requestPermission(
	client: YankiConnect,
): Promise<'ankiUnreachable' | 'granted'> {
	try {
		await requirePermission(client)
		return 'granted'
	} catch (error) {
		if (error instanceof Error && error.cause instanceof AnkiConnectUnreachableError) {
			return 'ankiUnreachable'
		}

		throw error
	}
}

export async function syncToAnkiWeb(client: YankiConnect): Promise<void> {
	try {
		await client.miscellaneous.sync()
	} catch {
		// E.g. offline
		// TODO richer errors here
		console.warn('Could not sync to AnkiWeb.')
	}
}
