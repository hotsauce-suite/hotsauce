// Recipes (docs/PLAN-recipes.md): saved questions for Ask. Each is `.hearth/recipes/<id>.md` in
// the team space or a personal space: frontmatter `name`, optional `meeting: true` (shown on
// meeting notes) and `hidden: true` (takes a recipe of the same id away), then the question.

import { stringify } from 'yaml'
import { parseFrontmatter } from './frontmatter.js'
import { SPACE_LAYOUT } from './space.js'

export const RECIPES_DIR = `${SPACE_LAYOUT.meta}/recipes`
export const RECIPE_NAME_MAX = 60
export const RECIPE_PROMPT_MAX = 4000

export interface RecipeFile {
  id: string
  name: string
  /** The question Ask is sent. */
  prompt: string
  /** Shown as a chip on meeting notes. */
  meeting: boolean
  /** A file that takes the recipe with this id away (a removed starter). */
  hidden: boolean
}

export function recipePath(id: string): string {
  return `${RECIPES_DIR}/${id}.md`
}

/** The id a file at `path` names, or null when it isn't a recipe file. */
export function recipeIdOf(path: string): string | null {
  if (!path.startsWith(`${RECIPES_DIR}/`)) return null
  const name = path.slice(RECIPES_DIR.length + 1)
  if (name.includes('/') || !name.toLowerCase().endsWith('.md')) return null
  const id = name.slice(0, -3)
  return isRecipeId(id) ? id : null
}

export function isRecipeId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id)
}

/** A recipe file's text; null when it is neither a recipe nor a hidden marker. */
export function parseRecipe(text: string, id: string): RecipeFile | null {
  const { data, body } = parseFrontmatter(text)
  const hidden = data.hidden === true
  const prompt = body.trim()
  if (!hidden && prompt === '') return null
  const named = typeof data.name === 'string' && data.name.trim() !== '' ? data.name.trim() : id
  // A hand-written file may run long; every place that shows it expects a short name.
  const name = named.length > RECIPE_NAME_MAX ? `${named.slice(0, RECIPE_NAME_MAX - 1)}…` : named
  return { id, name, prompt, meeting: data.meeting === true, hidden }
}

/** The file for a recipe; parseRecipe reads it back the same. */
export function serializeRecipe(recipe: Omit<RecipeFile, 'id'>): string {
  const data: Record<string, unknown> = { name: recipe.name }
  if (recipe.meeting) data.meeting = true
  if (recipe.hidden) data.hidden = true
  const body = recipe.prompt.trim()
  return `---\n${stringify(data)}---\n${body === '' ? '' : `${body}\n`}`
}

/** A question that ends with "…" waits for the member to finish it instead of running at once. */
export function recipeNeedsInput(prompt: string): boolean {
  const trimmed = prompt.trimEnd()
  return trimmed.endsWith('…') || trimmed.endsWith('...')
}

/** The question without its trailing "…", ready for the member to finish, with a space. */
export function recipeDraft(prompt: string): string {
  return `${prompt
    .trimEnd()
    .replace(/(…|\.\.\.)$/, '')
    .trimEnd()} `
}

/** An id from a name: lowercase words joined by hyphens; "recipe" when nothing is left. */
export function recipeSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '')
  return slug === '' ? 'recipe' : slug
}

/** The recipes every workspace starts with. A file with the same id replaces or hides one. */
export const STARTER_RECIPES: readonly RecipeFile[] = [
  {
    id: 'my-open-to-dos',
    name: 'My open to-dos',
    prompt:
      'List my open tasks, due soonest first, grouped by Overdue, Today, This week and Later. Add any follow-ups assigned to me in meetings from the last two weeks that are not tasks yet, and offer to add them.',
    meeting: false,
    hidden: false,
  },
  {
    id: 'prep-my-day',
    name: 'Prep my day',
    prompt:
      'Prepare me for today: each meeting on my calendar with who is coming, what we last discussed with them and anything I promised them; then the tasks due today and anything overdue. Keep it short.',
    meeting: false,
    hidden: false,
  },
  {
    id: 'whos-waiting-on-me',
    name: 'Who’s waiting on me?',
    prompt:
      'Use list_waiting to show who is waiting on me: first what teammates are waiting on me for, oldest first, with who and for how many workdays; then what I am waiting on others for. Point out anything ready to nudge and say I can nudge it from Needs you on Today. Keep it short.',
    meeting: false,
    hidden: false,
  },
  {
    id: 'draft-follow-up-email',
    name: 'Draft a follow-up email',
    prompt:
      'Draft a short follow-up email to the people in this meeting: thank them, list what we decided and the next steps with who owns each. If no meeting is attached, use my most recent meeting.',
    meeting: true,
    hidden: false,
  },
  {
    id: 'what-did-we-decide',
    name: 'What did we decide about…',
    prompt: 'What did we decide about…',
    meeting: true,
    hidden: false,
  },
]
