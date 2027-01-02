/* eslint-disable max-lines */
import { describe, expect, it, vi } from 'vitest'
import { AnkiConnectUnreachableError } from 'yanki-connect'
import type { YankiNote } from '../src/lib/model/note'
import {
	addNote,
	areNotesEqual,
	deleteNotes,
	deleteOrphanedDecks,
	getRemoteNotes,
	reconcileMedia,
	requestPermission,
	requirePermission,
	syncToAnkiWeb,
	updateModelStyle,
	updateNote,
} from '../src/lib/utilities/anki-connect'

const PRECOMPOSED_E_ACUTE = '\u{E9}'
const COMBINING_ACUTE_ACCENT = '\u{301}'

function makeNote(overrides: Partial<YankiNote> = {}): YankiNote {
	return {
		deckName: 'TestDeck',
		fields: {
			Back: 'back content',
			Front: 'front content',
			YankiNamespace: 'test',
		},
		modelName: 'Yanki - Basic',
		noteId: 1,
		tags: [],
		...overrides,
	}
}

/**
 * Create a mock client holding the given cards in the given decks. Deck IDs are
 * the 1-based position of each deck name, and card searches resolve the `did:`
 * terms of a query against those IDs.
 */
function makeDeckClient(cardsByDeckName: Record<string, number[]>) {
	const cardsByDeckId = Object.values(cardsByDeckName)
	const deckIds = Object.fromEntries(
		Object.keys(cardsByDeckName).map((deckName, index) => [deckName, index + 1]),
	)

	return {
		card: {
			findCards: vi
				.fn()
				.mockImplementation(({ query }: { query: string }) =>
					query
						.split(' OR ')
						.flatMap((term) => cardsByDeckId[Number(term.replace('did:', '')) - 1] ?? []),
				),
		},
		deck: {
			deckNamesAndIds: vi.fn().mockResolvedValue(deckIds),
			deleteDecks: vi.fn(),
		},
	}
}

describe('areNotesEqual', () => {
	it('returns true for identical notes', () => {
		const note = makeNote()
		expect(areNotesEqual(note, { ...note })).toBe(true)
	})

	it('returns false for different note IDs when includeId is true', () => {
		const noteA = makeNote({ noteId: 1 })
		const noteB = makeNote({ noteId: 2 })
		expect(areNotesEqual(noteA, noteB, true)).toBe(false)
	})

	it('returns true for different note IDs when includeId is false', () => {
		const noteA = makeNote({ noteId: 1 })
		const noteB = makeNote({ noteId: 2 })
		expect(areNotesEqual(noteA, noteB, false)).toBe(true)
	})

	it('returns false for different deck names', () => {
		const noteA = makeNote({ deckName: 'Deck A' })
		const noteB = makeNote({ deckName: 'Deck B' })
		expect(areNotesEqual(noteA, noteB)).toBe(false)
	})

	it('returns false for different model names', () => {
		const noteA = makeNote({ modelName: 'Yanki - Basic' })
		const noteB = makeNote({ modelName: 'Yanki - Basic (and reversed card with extra)' })
		expect(areNotesEqual(noteA, noteB)).toBe(false)
	})

	it('returns false for different field content', () => {
		const noteA = makeNote({ fields: { Back: 'a', Front: 'same', YankiNamespace: 'test' } })
		const noteB = makeNote({ fields: { Back: 'b', Front: 'same', YankiNamespace: 'test' } })
		expect(areNotesEqual(noteA, noteB)).toBe(false)
	})

	it('returns false when one note has Extra field and the other does not', () => {
		const noteA = makeNote({
			fields: { Back: 'back', Extra: 'extra', Front: 'front', YankiNamespace: 'test' },
		})
		const noteB = makeNote({
			fields: { Back: 'back', Front: 'front', YankiNamespace: 'test' },
		})
		expect(areNotesEqual(noteA, noteB)).toBe(false)
	})

	it('returns true for tags in different order', () => {
		const noteA = makeNote({ tags: ['alpha', 'beta'] })
		const noteB = makeNote({ tags: ['beta', 'alpha'] })
		expect(areNotesEqual(noteA, noteB)).toBe(true)
	})

	it('returns true for tags with different case', () => {
		const noteA = makeNote({ tags: ['Alpha', 'Beta'] })
		const noteB = makeNote({ tags: ['alpha', 'beta'] })
		expect(areNotesEqual(noteA, noteB)).toBe(true)
	})

	it('returns true for duplicate tags vs unique tags', () => {
		const noteA = makeNote({ tags: ['alpha', 'alpha'] })
		const noteB = makeNote({ tags: ['alpha'] })
		expect(areNotesEqual(noteA, noteB)).toBe(true)
	})

	it('returns false for different tags', () => {
		const noteA = makeNote({ tags: ['alpha'] })
		const noteB = makeNote({ tags: ['beta'] })
		expect(areNotesEqual(noteA, noteB)).toBe(false)
	})

	it('returns false when either note has an extra tag', () => {
		const noteA = makeNote({ tags: ['alpha'] })
		const noteB = makeNote({ tags: ['alpha', 'beta'] })
		expect(areNotesEqual(noteA, noteB)).toBe(false)
		expect(areNotesEqual(noteB, noteA)).toBe(false)
	})

	it.each([
		{ equal: true, local: ['a'], remote: ['a', 'leech'] },
		{ equal: true, local: ['a'], remote: ['a', 'Marked'] },
		{ equal: true, local: [], remote: ['leech', 'marked'] },
		{ equal: true, local: ['a', 'Leech'], remote: ['a', 'leech'] },
		{ equal: false, local: ['a'], remote: ['a', 'b', 'leech'] },
		{ equal: false, local: ['a', 'leech'], remote: ['a'] },
		{ equal: false, local: ['a', 'marked'], remote: ['a', 'leech'] },
		{ equal: false, local: ['a'], remote: ['a', 'b'] },
		{ equal: false, local: ['a'], remote: ['a', 'leech::sub'] },
		{ equal: false, local: ['a'], remote: ['a', 'parent::marked'] },
		{ equal: false, local: ['a'], remote: ['a', 'leeches'] },
		{ equal: true, local: ['Foo', 'foo'], remote: ['Foo'] },
	])(
		'ignores only the leech and marked tags the remote note adds: $local and $remote',
		({ equal, local, remote }) => {
			const localNote = makeNote({ tags: local })
			const remoteNote = makeNote({ tags: remote })
			expect(areNotesEqual(localNote, remoteNote)).toBe(equal)
		},
	)

	it('handles unicode normalization in fields', () => {
		// É as single codepoint vs. e + combining accent
		const noteA = makeNote({
			fields: { Back: PRECOMPOSED_E_ACUTE, Front: 'f', YankiNamespace: 'test' },
		})
		const noteB = makeNote({
			fields: { Back: `e${COMBINING_ACUTE_ACCENT}`, Front: 'f', YankiNamespace: 'test' },
		})
		expect(areNotesEqual(noteA, noteB)).toBe(true)
	})

	it('handles unicode normalization in tags', () => {
		// É as single codepoint vs. e + combining accent
		const localNote = makeNote({ tags: [`caf${PRECOMPOSED_E_ACUTE}`] })
		const remoteNote = makeNote({ tags: [`cafe${COMBINING_ACUTE_ACCENT}`, 'leech'] })
		expect(areNotesEqual(localNote, remoteNote)).toBe(true)
	})

	it('handles undefined tags as empty arrays', () => {
		const noteA = makeNote({ tags: undefined })
		const noteB = makeNote({ tags: [] })
		expect(areNotesEqual(noteA, noteB)).toBe(true)
	})
})

describe('deleteNotes', () => {
	it('skips deletion in dry run mode', async () => {
		const client = {
			note: {
				deleteNotes: vi.fn(),
			},
		}

		await deleteNotes(client as never, [makeNote()], true)
		expect(client.note.deleteNotes).not.toHaveBeenCalled()
	})

	it('calls deleteNotes with note IDs', async () => {
		const client = {
			note: {
				deleteNotes: vi.fn(),
			},
		}

		await deleteNotes(client as never, [makeNote({ noteId: 42 }), makeNote({ noteId: 99 })])
		expect(client.note.deleteNotes).toHaveBeenCalledWith({ notes: [42, 99] })
	})

	it('filters out undefined note IDs', async () => {
		const client = {
			note: {
				deleteNotes: vi.fn(),
			},
		}

		await deleteNotes(client as never, [makeNote({ noteId: 42 }), makeNote({ noteId: undefined })])
		expect(client.note.deleteNotes).toHaveBeenCalledWith({ notes: [42] })
	})
})

describe('addNote', () => {
	it('returns 0 in dry run mode', async () => {
		const result = await addNote({} as never, makeNote({ noteId: undefined }), true)
		expect(result).toBe(0)
	})

	it('throws if note already has an ID', async () => {
		await expect(addNote({} as never, makeNote({ noteId: 123 }), false)).rejects.toThrow(
			'Note already has an ID',
		)
	})

	it('creates model on demand when model not found', async () => {
		const client = {
			media: { getMediaFilesNames: vi.fn().mockResolvedValue([]) },
			model: { createModel: vi.fn() },
			note: {
				addNote: vi
					.fn()
					.mockRejectedValueOnce(new Error('model was not found: Yanki - Basic'))
					.mockResolvedValueOnce(42),
			},
		}

		const result = await addNote(client as never, makeNote({ noteId: undefined }), false)
		expect(result).toBe(42)
		expect(client.model.createModel).toHaveBeenCalled()
	})

	it('throws for unknown model name during addNote model creation', async () => {
		const client = {
			note: {
				addNote: vi.fn().mockRejectedValue(new Error('model was not found: Fake Model')),
			},
		}

		await expect(
			addNote(
				client as never,
				makeNote({ modelName: 'Fake Model' as never, noteId: undefined }),
				false,
			),
		).rejects.toThrow('Model not found: Fake Model')
	})

	it('creates deck on demand when deck not found', async () => {
		const client = {
			deck: { createDeck: vi.fn() },
			media: { getMediaFilesNames: vi.fn().mockResolvedValue([]) },
			note: {
				addNote: vi
					.fn()
					.mockRejectedValueOnce(new Error('deck was not found: TestDeck'))
					.mockResolvedValueOnce(42),
			},
		}

		const result = await addNote(client as never, makeNote({ noteId: undefined }), false)
		expect(result).toBe(42)
		expect(client.deck.createDeck).toHaveBeenCalledWith({ deck: 'TestDeck' })
	})

	it('throws for empty deck name when deck not found', async () => {
		const client = {
			note: {
				addNote: vi.fn().mockRejectedValue(new Error('deck was not found: ')),
			},
		}

		await expect(
			addNote(client as never, makeNote({ deckName: '', noteId: undefined }), false),
		).rejects.toThrow('Deck name is empty')
	})

	it('rethrows unrecognized Error exceptions', async () => {
		const client = {
			note: {
				addNote: vi.fn().mockRejectedValue(new Error('something unexpected')),
			},
		}

		await expect(addNote(client as never, makeNote({ noteId: undefined }), false)).rejects.toThrow(
			'something unexpected',
		)
	})

	it('throws TypeError for non-Error exceptions', async () => {
		const client = {
			note: {
				addNote: vi.fn().mockRejectedValue('string error'),
			},
		}

		await expect(addNote(client as never, makeNote({ noteId: undefined }), false)).rejects.toThrow(
			'Unknown error',
		)
	})

	it('throws when note creation returns null', async () => {
		const client = {
			note: {
				// eslint-disable-next-line unicorn/no-null
				addNote: vi.fn().mockResolvedValue(null),
			},
		}

		await expect(addNote(client as never, makeNote({ noteId: undefined }), false)).rejects.toThrow(
			'Note creation failed',
		)
	})
})

describe('updateNote', () => {
	it('throws if local note ID is undefined', async () => {
		await expect(
			updateNote({} as never, makeNote({ noteId: undefined }), makeNote({ cards: [1] }), false),
		).rejects.toThrow('Local note ID is undefined')
	})

	it('throws if remote note cards are undefined', async () => {
		await expect(
			updateNote({} as never, makeNote({ noteId: 1 }), makeNote({ cards: undefined }), false),
		).rejects.toThrow('Remote note cards are undefined')
	})

	it('returns false when notes are identical', async () => {
		const note = makeNote({ cards: [1], noteId: 1 })
		const result = await updateNote({} as never, note, { ...note }, false)
		expect(result).toBe(false)
	})

	it('changes deck when deck names differ', async () => {
		const changeDeck = vi.fn()

		const local = makeNote({ deckName: 'NewDeck', noteId: 1 })
		const remote = makeNote({ cards: [10], deckName: 'OldDeck', noteId: 1 })

		const result = await updateNote({ deck: { changeDeck } } as never, local, remote, false)
		expect(result).toBe(true)
		expect(changeDeck).toHaveBeenCalledWith({ cards: [10], deck: 'NewDeck' })
	})

	it('throws when local deck name is empty on deck change', async () => {
		const local = makeNote({ deckName: '', noteId: 1 })
		const remote = makeNote({ cards: [10], deckName: 'OldDeck', noteId: 1 })

		await expect(updateNote({} as never, local, remote, false)).rejects.toThrow(
			'Local deck name is empty',
		)
	})

	it('skips deck change in dry run mode', async () => {
		const changeDeck = vi.fn()

		const local = makeNote({ deckName: 'NewDeck', noteId: 1 })
		const remote = makeNote({ cards: [10], deckName: 'OldDeck', noteId: 1 })

		const result = await updateNote({ deck: { changeDeck } } as never, local, remote, true)
		expect(result).toBe(true)
		expect(changeDeck).not.toHaveBeenCalled()
	})

	it('updates fields and tags via updateNote when the model is unchanged', async () => {
		const client = {
			media: { getMediaFilesNames: vi.fn().mockResolvedValue(['existing.png']) },
			note: {
				updateNote: vi.fn().mockResolvedValue(undefined),
				updateNoteModel: vi.fn(),
			},
		}

		const local = makeNote({
			fields: { Back: 'new back', Front: 'new front', YankiNamespace: 'test' },
			noteId: 1,
			tags: ['new-tag'],
		})
		const remote = makeNote({
			cards: [10],
			fields: { Back: 'old back', Front: 'old front', YankiNamespace: 'test' },
			noteId: 1,
			tags: ['old-tag'],
		})

		const result = await updateNote(client as never, local, remote, false)
		expect(result).toBe(true)
		expect(client.note.updateNote).toHaveBeenCalledWith({
			note: {
				fields: { Back: 'new back', Front: 'new front', YankiNamespace: 'test' },
				id: 1,
				tags: ['new-tag'],
			},
		})
		expect(client.note.updateNoteModel).not.toHaveBeenCalled()
	})

	it('leaves unchanged tags out of the update', async () => {
		const client = {
			media: { getMediaFilesNames: vi.fn().mockResolvedValue([]) },
			note: { updateNote: vi.fn().mockResolvedValue(undefined) },
		}

		const local = makeNote({
			fields: { Back: 'new back', Front: 'front', YankiNamespace: 'test' },
			tags: ['tag'],
		})
		const remote = makeNote({
			cards: [10],
			fields: { Back: 'old back', Front: 'front', YankiNamespace: 'test' },
			tags: ['tag'],
		})

		await updateNote(client as never, local, remote, false)
		expect(client.note.updateNote).toHaveBeenCalledWith({
			note: { fields: { Back: 'new back', Front: 'front', YankiNamespace: 'test' }, id: 1 },
		})
	})

	it('leaves unchanged fields out of the update and clears missing tags', async () => {
		const client = {
			media: { getMediaFilesNames: vi.fn().mockResolvedValue([]) },
			note: { updateNote: vi.fn().mockResolvedValue(undefined) },
		}

		const local = makeNote({ tags: undefined })
		const remote = makeNote({ cards: [10], tags: ['old-tag'] })

		const result = await updateNote(client as never, local, remote, false)
		expect(result).toBe(true)
		expect(client.note.updateNote).toHaveBeenCalledWith({ note: { id: 1, tags: [] } })
	})

	it.each(['leech', 'marked', 'Leech'])(
		'leaves a note alone when its only difference is a %s tag in Anki',
		async (studyStateTag) => {
			const local = makeNote({ tags: ['tag'] })
			const remote = makeNote({ cards: [10], tags: ['tag', studyStateTag] })

			// Any client access would throw, since the client is empty
			const result = await updateNote({} as never, local, remote, false)
			expect(result).toBe(false)
		},
	)

	it('leaves tags out of a field edit when Anki has added a leech tag', async () => {
		const client = {
			media: { getMediaFilesNames: vi.fn().mockResolvedValue([]) },
			note: { updateNote: vi.fn().mockResolvedValue(undefined) },
		}

		const local = makeNote({
			fields: { Back: 'new back', Front: 'front', YankiNamespace: 'test' },
			tags: ['tag'],
		})
		const remote = makeNote({
			cards: [10],
			fields: { Back: 'old back', Front: 'front', YankiNamespace: 'test' },
			tags: ['tag', 'leech'],
		})

		const result = await updateNote(client as never, local, remote, false)
		expect(result).toBe(true)
		expect(client.note.updateNote).toHaveBeenCalledWith({
			note: { fields: { Back: 'new back', Front: 'front', YankiNamespace: 'test' }, id: 1 },
		})
	})

	it.each([
		{
			description: 'a tag is added',
			expected: ['tag', 'new-tag', 'leech'],
			local: ['tag', 'new-tag'],
			remote: ['tag', 'leech'],
		},
		{
			description: 'a tag is removed',
			expected: ['tag', 'leech'],
			local: ['tag'],
			remote: ['tag', 'old-tag', 'leech'],
		},
		{
			description: 'every local tag is removed',
			expected: ['leech', 'Marked'],
			local: undefined,
			remote: ['old-tag', 'leech', 'Marked'],
		},
		{
			description: 'the local note has them in another case',
			expected: ['Leech', 'new-tag'],
			local: ['Leech', 'new-tag'],
			remote: ['leech'],
		},
		{
			description: 'Anki has them in another case',
			expected: ['leech', 'new-tag'],
			local: ['leech', 'new-tag'],
			remote: ['Leech'],
		},
		{
			description: 'Anki has other tags that only resemble them',
			expected: ['tag', 'leech'],
			local: ['tag'],
			remote: ['tag', 'leech', 'leech::sub', 'marked::later', 'leeches'],
		},
	])(
		'keeps the leech and marked tags Anki added when $description',
		async ({ expected, local: localTags, remote: remoteTags }) => {
			const client = {
				media: { getMediaFilesNames: vi.fn().mockResolvedValue([]) },
				note: { updateNote: vi.fn().mockResolvedValue(undefined) },
			}

			// A copy, so tags merged into the local note's own array would show below
			const local = makeNote({ tags: structuredClone(localTags) })
			const remote = makeNote({ cards: [10], tags: remoteTags })

			const result = await updateNote(client as never, local, remote, false)
			expect(result).toBe(true)
			expect(client.note.updateNote).toHaveBeenCalledWith({ note: { id: 1, tags: expected } })

			// The local note is returned to callers in the sync results
			expect(local.tags).toEqual(localTags)
		},
	)

	it('keeps a leech tag Anki added when fields and tags both change', async () => {
		const client = {
			media: { getMediaFilesNames: vi.fn().mockResolvedValue([]) },
			note: { updateNote: vi.fn().mockResolvedValue(undefined) },
		}

		const local = makeNote({
			fields: { Back: 'new back', Front: 'front', YankiNamespace: 'test' },
			tags: ['new-tag'],
		})
		const remote = makeNote({
			cards: [10],
			fields: { Back: 'old back', Front: 'front', YankiNamespace: 'test' },
			tags: ['old-tag', 'leech'],
		})

		await updateNote(client as never, local, remote, false)
		expect(client.note.updateNote).toHaveBeenCalledWith({
			note: {
				fields: { Back: 'new back', Front: 'front', YankiNamespace: 'test' },
				id: 1,
				tags: ['new-tag', 'leech'],
			},
		})
	})

	it('clears fields the local note leaves out', async () => {
		const client = {
			media: { getMediaFilesNames: vi.fn().mockResolvedValue([]) },
			note: { updateNote: vi.fn().mockResolvedValue(undefined) },
		}

		const modelName = 'Yanki - Basic (and reversed card with extra)'
		const local = makeNote({
			fields: { Back: 'back', Front: 'front', YankiNamespace: 'test' },
			modelName,
		})
		const remote = makeNote({
			cards: [10, 11],
			fields: { Back: 'back', Extra: 'old extra', Front: 'front', YankiNamespace: 'test' },
			modelName,
		})

		await updateNote(client as never, local, remote, false)
		expect(client.note.updateNote).toHaveBeenCalledWith({
			note: {
				fields: { Back: 'back', Extra: '', Front: 'front', YankiNamespace: 'test' },
				id: 1,
			},
		})
	})

	it('skips field and tag updates in dry run mode', async () => {
		const local = makeNote({
			fields: { Back: 'new back', Front: 'front', YankiNamespace: 'test' },
			tags: ['new-tag'],
		})
		const remote = makeNote({ cards: [10] })

		// Any client access would throw, since the client is empty
		const result = await updateNote({} as never, local, remote, true)
		expect(result).toBe(true)
	})

	it('updates the model, fields, and tags via updateNoteModel when the model changes', async () => {
		const client = {
			media: { getMediaFilesNames: vi.fn().mockResolvedValue(['existing.png']) },
			note: {
				updateNote: vi.fn(),
				updateNoteModel: vi.fn().mockResolvedValue(undefined),
			},
		}

		const local = makeNote({
			fields: { Back: 'new back', Front: 'new front', YankiNamespace: 'test' },
			modelName: 'Yanki - Cloze',
			noteId: 1,
			tags: ['new-tag'],
		})
		const remote = makeNote({
			cards: [10],
			fields: { Back: 'old back', Front: 'old front', YankiNamespace: 'test' },
			modelName: 'Yanki - Basic',
			noteId: 1,
			tags: ['old-tag'],
		})

		const result = await updateNote(client as never, local, remote, false)
		expect(result).toBe(true)
		expect(client.note.updateNoteModel.mock.lastCall).toMatchObject([
			{ note: { fields: local.fields, id: 1, modelName: 'Yanki - Cloze', tags: ['new-tag'] } },
		])
		expect(client.note.updateNote).not.toHaveBeenCalled()
	})

	it.each([
		{
			description: 'its tags are otherwise unchanged',
			expected: ['tag', 'leech', 'marked'],
			local: ['tag'],
			remote: ['tag', 'leech', 'marked'],
		},
		{
			description: 'its tags change as well',
			expected: ['new-tag', 'leech'],
			local: ['new-tag'],
			remote: ['old-tag', 'leech'],
		},
	])(
		'keeps the leech and marked tags Anki added when the model changes and $description',
		async ({ expected, local: localTags, remote: remoteTags }) => {
			const client = {
				media: { getMediaFilesNames: vi.fn().mockResolvedValue([]) },
				model: { createModel: vi.fn() },
				note: {
					updateNoteModel: vi
						.fn()
						.mockRejectedValueOnce(new Error("Model 'Yanki - Cloze' not found"))
						.mockResolvedValueOnce(undefined),
				},
			}

			const local = makeNote({ modelName: 'Yanki - Cloze', tags: structuredClone(localTags) })
			const remote = makeNote({ cards: [10], modelName: 'Yanki - Basic', tags: remoteTags })

			const result = await updateNote(client as never, local, remote, false)
			expect(result).toBe(true)

			// The retry after creating the model sends the same tags
			expect(client.note.updateNoteModel.mock.calls).toMatchObject([
				[{ note: { id: 1, modelName: 'Yanki - Cloze', tags: expected } }],
				[{ note: { id: 1, modelName: 'Yanki - Cloze', tags: expected } }],
			])
			expect(local.tags).toEqual(localTags)
		},
	)

	it('creates model on demand during updateNoteModel', async () => {
		const client = {
			media: { getMediaFilesNames: vi.fn().mockResolvedValue([]) },
			model: { createModel: vi.fn() },
			note: {
				updateNoteModel: vi
					.fn()
					.mockRejectedValueOnce(new Error("Model 'Yanki - Basic' not found"))

					.mockResolvedValueOnce(undefined),
			},
		}

		const local = makeNote({
			fields: { Back: 'new', Front: 'front', YankiNamespace: 'test' },
			noteId: 1,
		})
		const remote = makeNote({
			cards: [10],
			fields: { Back: 'old', Front: 'front', YankiNamespace: 'test' },
			modelName: 'Yanki - Cloze',
			noteId: 1,
		})

		const result = await updateNote(client as never, local, remote, false)
		expect(result).toBe(true)
		expect(client.model.createModel).toHaveBeenCalled()
		expect(client.note.updateNoteModel).toHaveBeenCalledTimes(2)
	})

	it('rethrows when updateNoteModel still fails after creating the model', async () => {
		const client = {
			model: { createModel: vi.fn() },
			note: {
				updateNoteModel: vi.fn().mockRejectedValue(new Error("Model 'Yanki - Basic' not found")),
			},
		}

		const local = makeNote({ noteId: 1 })
		const remote = makeNote({ cards: [10], modelName: 'Yanki - Cloze', noteId: 1 })

		await expect(updateNote(client as never, local, remote, false)).rejects.toThrow(
			"Model 'Yanki - Basic' not found",
		)
		expect(client.note.updateNoteModel).toHaveBeenCalledTimes(2)
	})

	it('rethrows unrecognized errors during updateNoteModel', async () => {
		const client = {
			note: {
				updateNoteModel: vi.fn().mockRejectedValue(new Error('unexpected error')),
			},
		}

		const local = makeNote({
			fields: { Back: 'new', Front: 'front', YankiNamespace: 'test' },
			noteId: 1,
		})
		const remote = makeNote({
			cards: [10],
			fields: { Back: 'old', Front: 'front', YankiNamespace: 'test' },
			modelName: 'Yanki - Cloze',
			noteId: 1,
		})

		await expect(updateNote(client as never, local, remote, false)).rejects.toThrow(
			'unexpected error',
		)
	})

	it('throws TypeError for non-Error exceptions during updateNoteModel', async () => {
		const client = {
			note: {
				updateNoteModel: vi.fn().mockRejectedValue('string error'),
			},
		}

		const local = makeNote({
			fields: { Back: 'new', Front: 'front', YankiNamespace: 'test' },
			noteId: 1,
		})
		const remote = makeNote({
			cards: [10],
			fields: { Back: 'old', Front: 'front', YankiNamespace: 'test' },
			modelName: 'Yanki - Cloze',
			noteId: 1,
		})

		await expect(updateNote(client as never, local, remote, false)).rejects.toThrow('Unknown error')
	})
})

describe('updateModelStyle', () => {
	it('returns false when CSS is unchanged', async () => {
		const client = {
			model: {
				modelStyling: vi.fn().mockResolvedValue({ css: '.card { color: red; }' }),
				updateModelStyling: vi.fn(),
			},
		}

		const result = await updateModelStyle(
			client as never,
			'Yanki - Basic',
			'.card { color: red; }',
			false,
		)
		expect(result).toBe(false)
		expect(client.model.updateModelStyling).not.toHaveBeenCalled()
	})

	it('updates CSS when different', async () => {
		const client = {
			model: {
				modelStyling: vi.fn().mockResolvedValue({ css: '.card { color: red; }' }),
				updateModelStyling: vi.fn(),
			},
		}

		const result = await updateModelStyle(
			client as never,
			'Yanki - Basic',
			'.card { color: blue; }',
			false,
		)
		expect(result).toBe(true)
		expect(client.model.updateModelStyling).toHaveBeenCalled()
	})

	it('skips update in dry run mode', async () => {
		const client = {
			model: {
				modelStyling: vi.fn().mockResolvedValue({ css: '.card { color: red; }' }),
				updateModelStyling: vi.fn(),
			},
		}

		const result = await updateModelStyle(
			client as never,
			'Yanki - Basic',
			'.card { color: blue; }',
			true,
		)
		expect(result).toBe(true)
		expect(client.model.updateModelStyling).not.toHaveBeenCalled()
	})

	it('creates model when not found and retries', async () => {
		let callCount = 0
		const client = {
			model: {
				createModel: vi.fn(),
				modelStyling: vi.fn().mockImplementation(() => {
					callCount++
					if (callCount === 1) {
						throw new Error('model was not found: Yanki - Basic')
					}

					return { css: '.old' }
				}),
				updateModelStyling: vi.fn(),
			},
		}

		const result = await updateModelStyle(client as never, 'Yanki - Basic', '.new', false)
		expect(result).toBe(true)
		expect(client.model.createModel).toHaveBeenCalled()
	})

	it('returns false for model not found in dry run mode', async () => {
		const client = {
			model: {
				modelStyling: vi.fn().mockRejectedValue(new Error('model was not found: Yanki - Basic')),
			},
		}

		const result = await updateModelStyle(client as never, 'Yanki - Basic', '.new', true)
		expect(result).toBe(false)
	})

	it('throws for unknown model name during creation', async () => {
		const client = {
			model: {
				modelStyling: vi.fn().mockRejectedValue(new Error('model was not found: Unknown Model')),
			},
		}

		await expect(updateModelStyle(client as never, 'Unknown Model', '.new', false)).rejects.toThrow(
			'Model not found: Unknown Model',
		)
	})

	it('rethrows non-model errors', async () => {
		const client = {
			model: {
				modelStyling: vi.fn().mockRejectedValue(new Error('network error')),
			},
		}

		await expect(updateModelStyle(client as never, 'Yanki - Basic', '.new', false)).rejects.toThrow(
			'network error',
		)
	})

	it('throws TypeError for non-Error exceptions', async () => {
		const client = {
			model: {
				modelStyling: vi.fn().mockRejectedValue('string error'),
			},
		}

		await expect(updateModelStyle(client as never, 'Yanki - Basic', '.new', false)).rejects.toThrow(
			'Unknown error',
		)
	})
})

describe('requestPermission', () => {
	it('returns granted when permission is granted', async () => {
		const client = {
			miscellaneous: {
				requestPermission: vi.fn().mockResolvedValue({ permission: 'granted' }),
			},
		}

		const result = await requestPermission(client as never)
		expect(result).toBe('granted')
	})

	it('throws when permission is denied', async () => {
		const client = {
			miscellaneous: {
				requestPermission: vi.fn().mockResolvedValue({ permission: 'denied' }),
			},
		}

		await expect(requestPermission(client as never)).rejects.toThrow('Permission denied')
	})

	it('returns ankiUnreachable when AnkiConnect is unreachable', async () => {
		const client = {
			miscellaneous: {
				requestPermission: vi
					.fn()
					.mockRejectedValue(new AnkiConnectUnreachableError(new TypeError('fetch failed'))),
			},
		}

		const result = await requestPermission(client as never)
		expect(result).toBe('ankiUnreachable')
	})

	it('rethrows other errors', async () => {
		const client = {
			miscellaneous: {
				requestPermission: vi.fn().mockRejectedValue(new Error('some other error')),
			},
		}

		await expect(requestPermission(client as never)).rejects.toThrow('some other error')
	})
})

describe('requirePermission', () => {
	it('resolves when permission is granted', async () => {
		const client = {
			miscellaneous: {
				requestPermission: vi.fn().mockResolvedValue({ permission: 'granted' }),
			},
		}

		await expect(requirePermission(client as never)).resolves.toBeUndefined()
	})

	it('throws with the connection error as cause when AnkiConnect is unreachable', async () => {
		const unreachableError = new AnkiConnectUnreachableError(new TypeError('fetch failed'))
		const client = {
			miscellaneous: {
				requestPermission: vi.fn().mockRejectedValue(unreachableError),
			},
		}

		const request = requirePermission(client as never)
		await expect(request).rejects.toThrow('Anki is unreachable. Is Anki running?')
		await expect(request).rejects.toHaveProperty('cause', unreachableError)
	})

	it('throws when permission is denied', async () => {
		const client = {
			miscellaneous: {
				requestPermission: vi.fn().mockResolvedValue({ permission: 'denied' }),
			},
		}

		await expect(requirePermission(client as never)).rejects.toThrow('Permission denied')
	})

	it('rethrows other errors', async () => {
		const client = {
			miscellaneous: {
				requestPermission: vi.fn().mockRejectedValue(new Error('some other error')),
			},
		}

		await expect(requirePermission(client as never)).rejects.toThrow('some other error')
	})
})

describe('syncToAnkiWeb', () => {
	it('calls sync on client', async () => {
		const client = {
			miscellaneous: {
				sync: vi.fn(),
			},
		}

		await syncToAnkiWeb(client as never)
		expect(client.miscellaneous.sync).toHaveBeenCalled()
	})

	it('handles sync failure gracefully', async () => {
		const spyWarn = vi.spyOn(console, 'warn').mockReturnValue()

		const client = {
			miscellaneous: {
				sync: vi.fn().mockRejectedValue(new Error('offline')),
			},
		}

		await syncToAnkiWeb(client as never)
		expect(spyWarn).toHaveBeenCalled()
		spyWarn.mockRestore()
	})
})

describe('getRemoteNotes', () => {
	it('returns empty array when no notes found', async () => {
		const client = {
			note: {
				findNotes: vi.fn().mockResolvedValue([]),
				notesInfo: vi.fn().mockResolvedValue([]),
			},
		}

		const result = await getRemoteNotes(client as never, 'test-namespace')
		expect(result).toEqual([])
	})

	it('drops phantom IDs when notesInfo resolves nothing', async () => {
		const client = {
			note: {
				findNotes: vi.fn().mockResolvedValue([1, 2]),
				notesInfo: vi.fn().mockResolvedValue([{ noteId: undefined }, { noteId: undefined }]),
			},
		}

		const result = await getRemoteNotes(client as never, 'test-namespace')
		expect(result).toEqual([])
	})

	it('maps notes with deck info correctly', async () => {
		const client = {
			card: { findCards: vi.fn().mockResolvedValue([]) },
			deck: {
				getDecks: vi.fn().mockResolvedValue({ TestDeck: [100] }),
			},
			note: {
				findNotes: vi.fn().mockResolvedValue([1]),
				notesInfo: vi.fn().mockResolvedValue([
					{
						cards: [100],
						fields: {
							Back: { value: 'back' },
							Front: { value: 'front' },
							YankiNamespace: { value: 'test' },
						},
						modelName: 'Yanki - Basic',
						noteId: 1,
						tags: ['tag1'],
					},
				]),
			},
		}

		const result = await getRemoteNotes(client as never, 'test')
		expect(result).toHaveLength(1)
		expect(result[0]).toMatchObject({
			deckName: 'TestDeck',
			fields: { Back: 'back', Front: 'front', YankiNamespace: 'test' },
			modelName: 'Yanki - Basic',
			noteId: 1,
		})
	})

	it('drops phantom IDs while keeping resolvable notes', async () => {
		const client = {
			card: { findCards: vi.fn().mockResolvedValue([]) },
			deck: {
				getDecks: vi.fn().mockResolvedValue({ TestDeck: [100] }),
			},
			note: {
				findNotes: vi.fn().mockResolvedValue([1, 2]),
				notesInfo: vi.fn().mockResolvedValue([
					{
						cards: [100],
						fields: {
							Back: { value: 'b' },
							Front: { value: 'f' },
							YankiNamespace: { value: 'test' },
						},
						modelName: 'Yanki - Basic',
						noteId: 1,
						tags: [],
					},
					{ noteId: undefined },
				]),
			},
		}

		const result = await getRemoteNotes(client as never, 'test')
		expect(result).toHaveLength(1)
		expect(result[0]?.noteId).toBe(1)
	})

	it('throws for unknown model name', async () => {
		const client = {
			card: { findCards: vi.fn().mockResolvedValue([]) },
			deck: {
				getDecks: vi.fn().mockResolvedValue({ TestDeck: [100] }),
			},
			note: {
				findNotes: vi.fn().mockResolvedValue([1]),
				notesInfo: vi.fn().mockResolvedValue([
					{
						cards: [100],
						fields: { Back: { value: '' }, Front: { value: '' }, YankiNamespace: { value: '' } },
						modelName: 'Unknown Model',
						noteId: 1,
						tags: [],
					},
				]),
			},
		}

		await expect(getRemoteNotes(client as never, 'test')).rejects.toThrow(
			'Unknown model name Unknown Model for note 1',
		)
	})

	it('throws when no deck found for cards', async () => {
		const client = {
			card: { findCards: vi.fn().mockResolvedValue([]) },
			deck: {
				getDecks: vi.fn().mockResolvedValue({}),
			},
			note: {
				findNotes: vi.fn().mockResolvedValue([1]),
				notesInfo: vi.fn().mockResolvedValue([
					{
						cards: [100],
						fields: { Back: { value: '' }, Front: { value: '' }, YankiNamespace: { value: '' } },
						modelName: 'Yanki - Basic',
						noteId: 1,
						tags: [],
					},
				]),
			},
		}

		await expect(getRemoteNotes(client as never, 'test')).rejects.toThrow(
			'No deck found for cards in note 1',
		)
	})

	/** A `notesInfo` entry for a Yanki note with one card */
	function yankiNoteInfo(noteId: number, cardId: number) {
		return {
			cards: [cardId],
			fields: {
				Back: { value: 'b' },
				Front: { value: 'f' },
				YankiNamespace: { value: 'test' },
			},
			modelName: 'Yanki - Basic',
			noteId,
			tags: [],
		}
	}

	/** A `findNotes` mock answering each query from a lookup table */
	function findNotesByQuery(results: Record<string, number[]>) {
		return vi.fn().mockImplementation(({ query }: { query: string }) => results[query] ?? [])
	}

	it('resolves filtered decks to their real non-filtered deck', async () => {
		const client = {
			card: {
				findCards: vi
					.fn()
					.mockImplementation(({ query }: { query: string }) =>
						query === 'deck:filtered' ? [100] : [],
					),
			},
			deck: {
				deckNamesAndIds: vi
					.fn()
					.mockResolvedValue({ 'Custom Study Session': 2, Default: 1, RealDeck: 3 }),
				// AnkiConnect 26.10.11.0 and later fail this for filtered decks
				getDeckConfig: vi
					.fn()
					.mockRejectedValue(
						new Error(
							"int() argument must be a string, a bytes-like object or a real number, not 'NoneType'",
						),
					),
				getDecks: vi.fn().mockResolvedValue({ 'Custom Study Session': [100] }),
			},
			note: {
				// Like Anki, `did:` matches cards by their current or home deck
				findNotes: findNotesByQuery({
					'"YankiNamespace:test"': [1],
					'did:2': [1],
					'did:3': [1],
				}),
				notesInfo: vi.fn().mockResolvedValue([yankiNoteInfo(1, 100)]),
			},
		}

		const result = await getRemoteNotes(client as never, 'test')
		expect(result[0]?.deckName).toBe('RealDeck')
	})

	it('resolves notes in filtered decks to their exact home deck', async () => {
		const client = {
			card: { findCards: vi.fn().mockResolvedValue([100, 200]) },
			deck: {
				deckNamesAndIds: vi
					.fn()
					.mockResolvedValue({ Default: 1, Filtered: 2, Parent: 3, 'Parent::Child': 4 }),
				getDecks: vi.fn().mockResolvedValue({ Filtered: [100, 200] }),
			},
			note: {
				findNotes: findNotesByQuery({
					'"YankiNamespace:test"': [1, 2],
					'did:2': [1, 2],
					'did:3': [2],
					'did:4': [1],
				}),
				notesInfo: vi.fn().mockResolvedValue([yankiNoteInfo(1, 100), yankiNoteInfo(2, 200)]),
			},
		}

		const result = await getRemoteNotes(client as never, 'test')
		expect(result.map((note) => note.deckName)).toEqual(['Parent::Child', 'Parent'])
		expect(client.deck.deckNamesAndIds).toHaveBeenCalledTimes(1)
	})

	it('does not resolve a note to the parent of the filtered deck holding it', async () => {
		const client = {
			card: { findCards: vi.fn().mockResolvedValue([100]) },
			deck: {
				deckNamesAndIds: vi
					.fn()
					.mockResolvedValue({ Default: 1, Parent: 2, 'Parent::Custom Study Session': 3, Zeta: 4 }),
				getDecks: vi.fn().mockResolvedValue({ 'Parent::Custom Study Session': [100] }),
			},
			note: {
				// Like Anki, `deck:` includes child decks, so it would match Parent
				findNotes: findNotesByQuery({
					'"deck:Parent"': [1],
					'"YankiNamespace:test"': [1],
					'did:3': [1],
					'did:4': [1],
				}),
				notesInfo: vi.fn().mockResolvedValue([yankiNoteInfo(1, 100)]),
			},
		}

		const result = await getRemoteNotes(client as never, 'test')
		expect(result[0]?.deckName).toBe('Zeta')
	})

	it('keeps the deck of notes outside filtered decks', async () => {
		const client = {
			// Another card in the collection is in a filtered deck
			card: { findCards: vi.fn().mockResolvedValue([999]) },
			deck: {
				getDecks: vi.fn().mockResolvedValue({ TestDeck: [100] }),
			},
			note: {
				findNotes: vi.fn().mockResolvedValue([1]),
				notesInfo: vi.fn().mockResolvedValue([yankiNoteInfo(1, 100)]),
			},
		}

		const result = await getRemoteNotes(client as never, 'test')
		expect(result[0]?.deckName).toBe('TestDeck')
	})

	it('throws when no matching non-filtered deck found', async () => {
		const client = {
			card: { findCards: vi.fn().mockResolvedValue([100]) },
			deck: {
				deckNamesAndIds: vi.fn().mockResolvedValue({ Default: 1, FilteredDeck: 2 }),
				getDecks: vi.fn().mockResolvedValue({ FilteredDeck: [100] }),
			},
			note: {
				findNotes: findNotesByQuery({ '"YankiNamespace:test"': [1] }),
				notesInfo: vi.fn().mockResolvedValue([yankiNoteInfo(1, 100)]),
			},
		}

		await expect(getRemoteNotes(client as never, 'test')).rejects.toThrow(
			'No matching non-filtered deck found for note 1',
		)
	})
})

describe('deleteOrphanedDecks', () => {
	it.each([false, true])('preserves occupied parent trees (dryRun: %s)', async (dryRun) => {
		const client = {
			card: {
				findCards: vi.fn().mockResolvedValueOnce([100]).mockResolvedValueOnce([]),
			},
			deck: {
				deckNamesAndIds: vi
					.fn()
					.mockResolvedValue({ Parent: 1, 'Parent::Managed': 2, 'Parent::Personal': 3 }),
				deleteDecks: vi.fn(),
			},
		}
		const result = await deleteOrphanedDecks(
			client as never,
			[],
			[makeNote({ deckName: 'Parent::Managed' })],
			dryRun,
		)
		expect(result).toEqual(['Parent::Managed'])
		expect(client.card.findCards).toHaveBeenCalledWith({ query: 'did:1 OR did:2 OR did:3' })
		expect(client.deck.deleteDecks.mock.calls).toEqual(
			dryRun ? [] : [[{ cardsToo: true, decks: ['Parent::Managed'] }]],
		)
	})

	it('deletes empty parent trees without repeating descendant deletions', async () => {
		const client = {
			card: { findCards: vi.fn().mockResolvedValue([]) },
			deck: {
				deckNamesAndIds: vi.fn().mockResolvedValue({ Parent: 1, 'Parent::Managed': 2 }),
				deleteDecks: vi.fn(),
			},
		}
		const result = await deleteOrphanedDecks(
			client as never,
			[],
			[makeNote({ deckName: 'Parent::Managed' })],
			false,
		)
		expect(result).toEqual(['Parent', 'Parent::Managed'])
		expect(client.deck.deleteDecks).toHaveBeenCalledExactlyOnceWith({
			cardsToo: true,
			decks: ['Parent'],
		})
	})

	it('skips missing decks without creating them or issuing a deletion', async () => {
		const spyWarn = vi.spyOn(console, 'warn').mockReturnValue()
		const client = {
			card: { findCards: vi.fn() },
			deck: {
				deckNamesAndIds: vi.fn().mockResolvedValue({}),
				deleteDecks: vi.fn(),
			},
		}
		const result = await deleteOrphanedDecks(
			client as never,
			[],
			[makeNote({ deckName: 'GhostDeck' })],
			false,
		)
		expect(result).toEqual([])
		expect(spyWarn).toHaveBeenCalledWith('Deck not found for deck name: GhostDeck')
		expect(client.card.findCards).not.toHaveBeenCalled()
		expect(client.deck.deleteDecks).not.toHaveBeenCalled()
		spyWarn.mockRestore()
	})

	it('does not delete any decks when a card search fails', async () => {
		const client = {
			card: {
				findCards: vi.fn().mockResolvedValueOnce([]).mockRejectedValue(new Error('search failed')),
			},
			deck: {
				deckNamesAndIds: vi.fn().mockResolvedValue({ Parent: 1, 'Parent::Managed': 2 }),
				deleteDecks: vi.fn(),
			},
		}
		await expect(
			deleteOrphanedDecks(client as never, [], [makeNote({ deckName: 'Parent::Managed' })], false),
		).rejects.toThrow('search failed')
		expect(client.deck.deleteDecks).not.toHaveBeenCalled()
	})

	it.each([
		{ expected: ['Parent', 'Parent::Managed'], remaining: [] },
		{ expected: [], remaining: [99] },
	])(
		'dry runs subtract deleted card IDs and preserve remaining cards: $remaining',
		async ({ expected, remaining }) => {
			const client = {
				card: { findCards: vi.fn().mockResolvedValue([11, 12, ...remaining]) },
				deck: {
					deckNamesAndIds: vi.fn().mockResolvedValue({ Parent: 1, 'Parent::Managed': 2 }),
					deleteDecks: vi.fn(),
				},
			}
			const result = await deleteOrphanedDecks(
				client as never,
				[],
				[makeNote({ cards: [11, 12], deckName: 'Parent::Managed' })],
				true,
			)
			expect(result).toEqual(expected)
			expect(client.deck.deleteDecks).not.toHaveBeenCalled()
		},
	)

	it('preserves cards in dry runs when card IDs are unknown', async () => {
		const client = {
			card: { findCards: vi.fn().mockResolvedValue([11]) },
			deck: {
				deckNamesAndIds: vi.fn().mockResolvedValue({ TestDeck: 1 }),
				deleteDecks: vi.fn(),
			},
		}
		expect(await deleteOrphanedDecks(client as never, [], [makeNote()], true)).toEqual([])
		expect(client.deck.deleteDecks).not.toHaveBeenCalled()
	})

	describe.each<{
		activeNotes: YankiNote[]
		/** Cards by deck name once a real run has synced notes */
		after: Record<string, number[]>
		/** Cards by deck name as a dry run finds them, with nothing synced */
		before: Record<string, number[]>
		expected: string[]
		name: string
		originalNotes: YankiNote[]
	}>([
		{
			activeNotes: [makeNote({ deckName: 'New' })],
			after: { New: [11, 12], Old: [] },
			before: { New: [], Old: [11, 12] },
			expected: ['Old'],
			name: 'deletes a deck vacated by a moved note',
			originalNotes: [makeNote({ cards: [11, 12], deckName: 'Old' })],
		},
		{
			activeNotes: [makeNote({ deckName: 'Parent' })],
			after: { Parent: [11], 'Parent::Child': [] },
			before: { Parent: [], 'Parent::Child': [11] },
			expected: ['Parent::Child'],
			name: 'keeps a parent deck that a note moves up into',
			originalNotes: [makeNote({ cards: [11], deckName: 'Parent::Child' })],
		},
		{
			activeNotes: [makeNote({ deckName: 'Parent', noteId: 0 })],
			after: { Parent: [99], 'Parent::Child': [] },
			before: { Parent: [], 'Parent::Child': [11] },
			expected: ['Parent::Child'],
			name: 'keeps a parent deck that receives a new note',
			originalNotes: [makeNote({ cards: [11], deckName: 'Parent::Child' })],
		},
		{
			activeNotes: [makeNote({ deckName: 'Parent::New', noteId: 0 })],
			after: { Parent: [], 'Parent::New': [99] },
			before: { Parent: [11] },
			expected: [],
			name: 'keeps an orphaned deck whose child receives a new note',
			originalNotes: [makeNote({ cards: [11], deckName: 'Parent' })],
		},
		{
			activeNotes: [makeNote({ deckName: 'lang' })],
			after: { Lang: [11] },
			before: { Lang: [11] },
			expected: [],
			name: 'keeps a deck whose name differs from the local one only by case',
			originalNotes: [makeNote({ cards: [11], deckName: 'Lang' })],
		},
		{
			activeNotes: [makeNote({ deckName: 'Home' })],
			after: { Home: [], Vacated: [], 'Vacated::Filtered': [11] },
			before: { Home: [], Vacated: [21], 'Vacated::Filtered': [11] },
			expected: [],
			name: 'keeps a deck whose filtered child holds a card of an unmoved note',
			originalNotes: [
				makeNote({ cards: [11], deckName: 'Home' }),
				makeNote({ cards: [21], deckName: 'Vacated', noteId: 2 }),
			],
		},
	])('$name', ({ activeNotes, after, before, expected, originalNotes }) => {
		it.each([
			{ cardsByDeckName: before, dryRun: true },
			{ cardsByDeckName: after, dryRun: false },
		])('dryRun: $dryRun', async ({ cardsByDeckName, dryRun }) => {
			const client = makeDeckClient(cardsByDeckName)
			expect(
				await deleteOrphanedDecks(client as never, activeNotes, originalNotes, dryRun),
			).toEqual(expected)
		})
	})

	it('does not query Anki when there are no orphaned decks', async () => {
		expect(await deleteOrphanedDecks({} as never, [makeNote()], [makeNote()], false)).toEqual([])
	})
})

describe('reconcileMedia', () => {
	it('returns empty results in dry run mode', async () => {
		const result = await reconcileMedia({} as never, [], 'test', true)
		expect(result).toEqual({ deleted: [], reuploaded: [] })
	})

	it('deletes orphaned media and re-uploads missing media', async () => {
		const client = {
			media: {
				deleteMediaFile: vi.fn(),
				getMediaFilesNames: vi.fn().mockResolvedValue(['yanki-test-old-file.png']),
				storeMediaFile: vi.fn(),
			},
		}

		const notes = [
			makeNote({
				fields: {
					Back: '<img src="yanki-test-new-file.png" data-yanki-media-sync="true" data-yanki-media-src="https://example.com/img.png">',
					Front: 'front',
					YankiNamespace: 'test',
				},
			}),
		]

		const result = await reconcileMedia(client as never, notes, 'test', false)
		expect(result.deleted).toContain('yanki-test-old-file.png')
		expect(client.media.deleteMediaFile).toHaveBeenCalledWith({
			filename: 'yanki-test-old-file.png',
		})
	})

	it('warns when no file adapter for local media re-upload', async () => {
		const spyWarn = vi.spyOn(console, 'warn').mockReturnValue()
		const client = {
			media: {
				getMediaFilesNames: vi.fn().mockResolvedValue([]),
				storeMediaFile: vi.fn(),
			},
		}

		const notes = [
			makeNote({
				fields: {
					Back: '<img src="yanki-test-file.png" data-yanki-media-sync="true" data-yanki-media-src="/local/file.png">',
					Front: 'front',
					YankiNamespace: 'test',
				},
			}),
		]

		await reconcileMedia(client as never, notes, 'test', false)
		expect(spyWarn).toHaveBeenCalledWith(expect.stringContaining('no file adapter provided'))
		spyWarn.mockRestore()
	})

	it('handles re-upload errors gracefully', async () => {
		const spyWarn = vi.spyOn(console, 'warn').mockReturnValue()
		const client = {
			media: {
				getMediaFilesNames: vi.fn().mockResolvedValue([]),
				storeMediaFile: vi.fn().mockRejectedValue(new Error('network error')),
			},
		}

		const notes = [
			makeNote({
				fields: {
					Back: '<img src="yanki-test-file.png" data-yanki-media-sync="true" data-yanki-media-src="https://example.com/img.png">',
					Front: 'front',
					YankiNamespace: 'test',
				},
			}),
		]

		const result = await reconcileMedia(client as never, notes, 'test', false)
		expect(result.reuploaded).toEqual([])
		expect(spyWarn).toHaveBeenCalled()
		spyWarn.mockRestore()
	})

	it('re-uploads URL-based media successfully', async () => {
		const client = {
			media: {
				getMediaFilesNames: vi.fn().mockResolvedValue([]),
				storeMediaFile: vi.fn(),
			},
		}

		const notes = [
			makeNote({
				fields: {
					Back: '<img src="yanki-test-file.png" data-yanki-media-sync="true" data-yanki-media-src="https://example.com/img.png">',
					Front: 'front',
					YankiNamespace: 'test',
				},
			}),
		]

		const result = await reconcileMedia(client as never, notes, 'test', false)
		expect(result.reuploaded).toContain('yanki-test-file.png')
		expect(client.media.storeMediaFile).toHaveBeenCalledWith(
			expect.objectContaining({ url: 'https://example.com/img.png' }),
		)
	})

	it('re-uploads local media with file adapter', async () => {
		const client = {
			media: {
				getMediaFilesNames: vi.fn().mockResolvedValue([]),
				storeMediaFile: vi.fn(),
			},
		}

		const fileAdapter = {
			readFileBuffer: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
		}

		const notes = [
			makeNote({
				fields: {
					Back: '<img src="yanki-test-file.png" data-yanki-media-sync="true" data-yanki-media-src="/local/file.png">',
					Front: 'front',
					YankiNamespace: 'test',
				},
			}),
		]

		const result = await reconcileMedia(client as never, notes, 'test', false, fileAdapter as never)
		expect(result.reuploaded).toContain('yanki-test-file.png')
		expect(client.media.storeMediaFile).toHaveBeenCalledWith(
			// eslint-disable-next-line ts/no-unsafe-assignment
			expect.objectContaining({ data: expect.any(String) }),
		)
	})
})
