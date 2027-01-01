/* eslint-disable jsdoc/require-jsdoc */

import type { PartialDeep, Simplify } from 'type-fest'
import { deepmerge } from 'deepmerge-ts'
import plur from 'plur'
import prettyMilliseconds from 'pretty-ms'
import { YankiConnect } from 'yanki-connect'
import type { GlobalOptions } from '../shared/types'
import { yankiModelNames } from '../model/model'
import { CSS_DEFAULT_STYLE, SYNC_TO_ANKI_WEB_EVEN_IF_UNCHANGED } from '../shared/constants'
import { defaultGlobalOptions } from '../shared/types'
import {
	getModelStyle,
	requirePermission,
	syncToAnkiWeb,
	updateModelStyle,
} from '../utilities/anki-connect'

export type SetStyleOptions = Pick<GlobalOptions, 'ankiConnectOptions' | 'ankiWeb' | 'dryRun'> & {
	css: string
}

export const defaultSetStyleOptions: SetStyleOptions = {
	css: CSS_DEFAULT_STYLE,
	...defaultGlobalOptions,
}

export type SetStyleResult = Simplify<
	Pick<GlobalOptions, 'ankiWeb' | 'dryRun'> & {
		duration: number
		models: Array<{
			action: 'unchanged' | 'updated'
			name: string
		}>
	}
>

export type GetStyleOptions = Pick<GlobalOptions, 'ankiConnectOptions'>
export const defaultGetStyleOptions: GetStyleOptions = {
	...defaultGlobalOptions,
}

// eslint-disable-next-line unicorn/prefer-default-parameters -- Keeps the `null`-tolerant fallback; a default parameter does not replace `null` from untyped callers.
export async function getStyle(options: PartialDeep<GetStyleOptions>): Promise<string> {
	// Defaults
	// eslint-disable-next-line ts/no-unnecessary-condition
	const { ankiConnectOptions } = deepmerge(defaultSetStyleOptions, options ?? {}) as GetStyleOptions

	const client = new YankiConnect(ankiConnectOptions)
	await requirePermission(client)

	// Create string set
	const cssSet = new Set<string>()

	for (const modelName of yankiModelNames) {
		const css = await getModelStyle(client, modelName)
		cssSet.add(css)
	}

	const [firstCss] = cssSet

	if (firstCss === undefined) {
		throw new Error('No CSS found in any Yanki model.')
	}

	if (cssSet.size > 1) {
		throw new Error('Expected all Yanki models to have identical CSS.')
	}

	return firstCss
}

// eslint-disable-next-line unicorn/prefer-default-parameters -- Keeps the `null`-tolerant fallback; a default parameter does not replace `null` from untyped callers.
export async function setStyle(options?: PartialDeep<SetStyleOptions>): Promise<SetStyleResult> {
	const startTime = performance.now()

	// Defaults
	const { ankiConnectOptions, ankiWeb, css, dryRun } = deepmerge(
		defaultSetStyleOptions,
		options ?? {},
	) as SetStyleOptions

	const client = new YankiConnect(ankiConnectOptions)

	await requirePermission(client)

	const modelsReport: SetStyleResult['models'] = []

	for (const modelName of yankiModelNames) {
		const updated = await updateModelStyle(client, modelName, css, dryRun)

		modelsReport.push({
			action: updated ? 'updated' : 'unchanged',
			name: modelName,
		})
	}

	// AnkiWeb sync
	const isChanged = modelsReport.some((model) => model.action !== 'unchanged')
	// eslint-disable-next-line ts/no-unnecessary-condition
	if (!dryRun && ankiWeb && (isChanged || SYNC_TO_ANKI_WEB_EVEN_IF_UNCHANGED)) {
		await syncToAnkiWeb(client)
	}

	return {
		ankiWeb,
		dryRun,
		duration: performance.now() - startTime,
		models: modelsReport,
	}
}

export function formatSetStyleResult(result: SetStyleResult, verbose = false): string {
	const lines: string[] = []

	const unchangedModels = result.models.filter((model) => model.action === 'unchanged')
	const updatedModels = result.models.filter((model) => model.action === 'updated')

	lines.push(
		`${result.dryRun ? 'Will' : 'Successfully'} update ${updatedModels.length} ${plur('model', updatedModels.length)} and left ${unchangedModels.length} ${plur('model', unchangedModels.length)} unchanged${result.dryRun ? '' : ` in ${prettyMilliseconds(result.duration)}`}.`,
	)

	if (verbose) {
		if (updatedModels.length > 0) {
			lines.push('', result.dryRun ? 'Models to update:' : 'Updated models:')
			for (const model of updatedModels) {
				lines.push(`  ${model.name}`)
			}
		}

		if (unchangedModels.length > 0) {
			lines.push('', result.dryRun ? 'Models unchanged:' : 'Unchanged models:')
			for (const model of unchangedModels) {
				lines.push(`  ${model.name}`)
			}
		}
	}

	return lines.join('\n')
}
