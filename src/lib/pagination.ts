// Pagination state machine for bookmark-based result pages.
//
// The old inline loadMore cleared the bookmark before the request (so a
// failure could never retry), had no loading flag (the footer showed
// "loading more" whenever a bookmark existed, even if nothing was
// running), and swallowed errors into a field the results view only
// shows for first-page failures. This keeps every transition explicit
// and unit-testable with mock pages.
export interface PagerState<T extends { id: string }> {
  results: T[]
  bookmark: string
  loadingMore: boolean
  loadMoreError: string
}

export interface PagerPage<T extends { id: string }> {
  results: T[]
  bookmark: string
}

export type LoadNextOutcome = 'loaded' | 'end' | 'error' | 'busy' | 'no-bookmark' | 'stale'

// Ownership token per state object: a stale request finishing late must
// not clear loadingMore that a newer request (after a fresh search) set.
const owners = new WeakMap<object, object>()

export async function loadNextPage<T extends { id: string }>(
  state: PagerState<T>,
  fetchPage: (bookmark: string) => Promise<PagerPage<T>>,
  options: {
    formatError?: (error: unknown) => string
    /** False when a fresh search superseded this page request mid-flight. */
    isCurrent?: () => boolean
  } = {},
): Promise<LoadNextOutcome> {
  if (state.loadingMore) return 'busy'
  if (!state.bookmark) return 'no-bookmark'
  const usedBookmark = state.bookmark
  const token = {}
  owners.set(state, token)
  state.loadingMore = true
  state.loadMoreError = ''
  try {
    const page = await fetchPage(usedBookmark)
    if (options.isCurrent && !options.isCurrent()) return 'stale'
    const seen = new Set(state.results.map(r => r.id))
    const fresh = page.results.filter(r => !seen.has(r.id))
    state.results.push(...fresh)
    // End conditions: no next bookmark, the same bookmark handed back
    // (would loop forever), or a page with zero new results.
    if (!page.bookmark || page.bookmark === usedBookmark || fresh.length === 0) {
      state.bookmark = ''
      return 'end'
    }
    state.bookmark = page.bookmark
    return 'loaded'
  } catch (e) {
    if (options.isCurrent && !options.isCurrent()) return 'stale'
    // Keep the bookmark so the user can retry the same page.
    state.bookmark = usedBookmark
    state.loadMoreError = options.formatError ? options.formatError(e) : String(e)
    return 'error'
  } finally {
    if (owners.get(state) === token) {
      owners.delete(state)
      state.loadingMore = false
    }
  }
}
