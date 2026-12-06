import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
// eslint-disable-next-line node/no-unsupported-features/node-builtins -- Tests only run on the development Node versions, which all include it
import { DatabaseSync } from 'node:sqlite'
import { TEST_PROFILE_NAME } from './test-constants'

/**
 * Read the schema modification time of the test profile's collection. Anki
 * requires a full sync with AnkiWeb, replacing either the local or the remote
 * collection, once this differs from the time AnkiWeb has on record.
 *
 * AnkiConnect does not report this value, and Anki holds an exclusive lock on
 * its open collection, so this queries a copy of the database and of the
 * write-ahead log holding its most recent changes.
 *
 * @param ankiBasePath The base directory Anki was launched with
 *
 * @returns The schema modification time as a timestamp in milliseconds
 * @throws {Error} If the collection can't be copied or read
 */
export async function getSchemaModificationTime(ankiBasePath: string): Promise<number> {
	const collectionPath = path.join(ankiBasePath, TEST_PROFILE_NAME, 'collection.anki2')
	const copyDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'yanki-collection-'))
	const copyPath = path.join(copyDirectory, 'collection.anki2')

	try {
		await fs.copyFile(collectionPath, copyPath)
		await fs.copyFile(`${collectionPath}-wal`, `${copyPath}-wal`)

		const database = new DatabaseSync(copyPath)
		try {
			const row = database.prepare('SELECT scm FROM col').get()
			if (typeof row?.scm !== 'number') {
				throw new TypeError(`No schema modification time found in "${collectionPath}"`)
			}

			return row.scm
		} finally {
			database.close()
		}
	} finally {
		await fs.rm(copyDirectory, { force: true, recursive: true })
	}
}
