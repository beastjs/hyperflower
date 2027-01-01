import type { PromptSections } from './prompt-sections'
// Shared dev-only workflow contract; the enhanced text is visible only in the developer monitor.
export type WorkflowStage =
  | 'received'
  | 'validating'
  | 'enhancing'
  | 'enhanced'
  | 'prompt_skipped'
  | 'prompt_fallback'
  | 'generating'
  | 'queued'
  | 'complete'
  | 'failed'
  | 'cancelled'

export type WorkflowEvent = { stage: WorkflowStage; at: number }
export type WorkflowTrace = { id: string; events: WorkflowEvent[]; enhancedPrompt?: string; promptSections?: PromptSections; providerStage?: string }

export const workflowLabel: Record<WorkflowStage, string> = {
  received: 'Request received',
  validating: 'Validating input',
  enhancing: 'Agent · improving prompt',
  enhanced: 'Enhanced prompt ready',
  prompt_skipped: 'No text prompt · skipped',
  prompt_fallback: 'Agent unavailable · raw prompt',
  generating: 'Provider · generating',
  queued: 'Provider · queued',
  complete: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled'
}

export const isWorkflowId = (id: unknown): id is string =>
  typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)

export const appendWorkflowEvent = (events: readonly WorkflowEvent[], stage: WorkflowStage, at = Date.now()): WorkflowEvent[] =>
  events.at(-1)?.stage === stage ? [...events] : [...events, { stage, at }]


/** Duration of the completed interval, using the server's timestamps, not arrival time. */
export const workflowDuration = (events: readonly WorkflowEvent[], index: number): string =>
  events[index + 1] ? (() => {
    const ms = Math.max(0, events[index + 1].at - events[index].at)
    return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`
  })() : ''
