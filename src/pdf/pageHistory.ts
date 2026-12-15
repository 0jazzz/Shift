import type { PageItem } from './types'

type Position = { pages: PageItem[]; index: number }
type History = Position & { undo: Position[]; redo: Position[] }
type Action =
    | { type: 'open'; pages: PageItem[] }
    | { type: 'navigate'; index: number }
    | { type: 'undo' | 'redo' }
    | { type: 'edit'; update: (pages: PageItem[]) => PageItem[]; index?: number }

export const initialPages: History = { pages: [], index: 0, undo: [], redo: [] }

export function pageHistory(state: History, action: Action): History {
    const { pages, index, undo, redo } = state
    const current = { pages, index }
    switch (action.type) {
        case 'open':
            return { ...initialPages, pages: action.pages }
        case 'navigate':
            return action.index === index || !pages[action.index] ? state : { ...state, index: action.index }
        case 'undo':
            return undo.length ? { ...undo[undo.length - 1], undo: undo.slice(0, -1), redo: [...redo, current] } : state
        case 'redo':
            return redo.length ? { ...redo[redo.length - 1], redo: redo.slice(0, -1), undo: [...undo, current] } : state
        case 'edit': {
            const next = action.update(pages)
            if (next === pages || !next.length) return state
            const target = action.index ?? next.findIndex(p => p.key === pages[index]?.key)
            return {
                pages: next,
                index: target < 0 ? Math.min(index, next.length - 1) : Math.min(target, next.length - 1),
                undo: [...undo.slice(-49), current],
                redo: [],
            }
        }
    }
}
