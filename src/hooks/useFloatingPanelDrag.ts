import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'

type Point = { x: number; y: number }

const VIEWPORT_MARGIN = 16

/** Moves a panel as one composited layer without rerendering its contents. */
export function useFloatingPanelDrag() {
    const panelElementRef = useRef<HTMLDivElement | null>(null)
    const offsetRef = useRef<Point>({ x: 0, y: 0 })
    const frameRef = useRef<number | null>(null)
    const pendingRef = useRef<Point | null>(null)

    const cancel = useRef<(() => void) | null>(null)
    const panelRef = useCallback((node: HTMLDivElement | null) => {
        cancel.current?.()
        panelElementRef.current = node
        if (!node) {
            offsetRef.current = { x: 0, y: 0 }
            pendingRef.current = null
        }
    }, [])

    const paint = useCallback((point: Point) => {
        const panel = panelElementRef.current
        if (!panel) return
        offsetRef.current = point
        panel.style.transform = `translate3d(${point.x}px, ${point.y}px, 0)`
    }, [])

    const schedulePaint = useCallback((point: Point) => {
        pendingRef.current = point
        if (frameRef.current !== null) return
        frameRef.current = requestAnimationFrame(() => {
            frameRef.current = null
            if (pendingRef.current) paint(pendingRef.current)
        })
    }, [paint])

    const keepInsideViewport = useCallback(() => {
        cancel.current?.()
        const panel = panelElementRef.current
        if (!panel) return
        const rect = panel.getBoundingClientRect()
        const current = offsetRef.current
        paint({
            x: current.x + Math.max(VIEWPORT_MARGIN - rect.left, Math.min(0, window.innerWidth - VIEWPORT_MARGIN - rect.right)),
            y: current.y + Math.max(VIEWPORT_MARGIN - rect.top, Math.min(0, window.innerHeight - VIEWPORT_MARGIN - rect.bottom)),
        })
    }, [paint])

    useEffect(() => {
        window.addEventListener('resize', keepInsideViewport)
        return () => {
            window.removeEventListener('resize', keepInsideViewport)
            cancel.current?.()
        }
    }, [keepInsideViewport])

    const startDrag = useCallback((event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0 || cancel.current || !event.isPrimary) return
        const panel = panelElementRef.current
        if (!panel) return

        event.preventDefault()
        const rect = panel.getBoundingClientRect()
        const startPointer = { x: event.clientX, y: event.clientY }
        const startOffset = offsetRef.current
        const bounds = {
            minX: startOffset.x + VIEWPORT_MARGIN - rect.left,
            maxX: startOffset.x + window.innerWidth - VIEWPORT_MARGIN - rect.right,
            minY: startOffset.y + VIEWPORT_MARGIN - rect.top,
            maxY: startOffset.y + window.innerHeight - VIEWPORT_MARGIN - rect.bottom,
        }

        panel.classList.add('is-dragging')
        const handle = event.currentTarget
        const pointer = event.pointerId
        if (event.nativeEvent.isTrusted) handle.setPointerCapture(pointer)

        const onPointerMove = (moveEvent: PointerEvent) => {
            if (moveEvent.pointerId !== pointer) return
            const latest = moveEvent
            schedulePaint({
                x: Math.min(bounds.maxX, Math.max(bounds.minX, startOffset.x + latest.clientX - startPointer.x)),
                y: Math.min(bounds.maxY, Math.max(bounds.minY, startOffset.y + latest.clientY - startPointer.y)),
            })
        }

        const finish = (event?: Event) => {
            if (event instanceof PointerEvent && event.pointerId !== pointer) return
            if (event?.type === 'pointerup' && event instanceof PointerEvent) onPointerMove(event)
            window.removeEventListener('blur', finish)
            handle.removeEventListener('lostpointercapture', finish)
            if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer)
            if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
            frameRef.current = null
            cancel.current = null
            window.removeEventListener('pointermove', onPointerMove)
            window.removeEventListener('pointerup', finish)
            window.removeEventListener('pointercancel', finish)
            if (pendingRef.current) paint(pendingRef.current)
            panel.classList.remove('is-dragging')
            pendingRef.current = null
        }

        cancel.current = finish
        window.addEventListener('blur', finish)
        handle.addEventListener('lostpointercapture', finish)
        window.addEventListener('pointermove', onPointerMove, { passive: true })
        window.addEventListener('pointerup', finish)
        window.addEventListener('pointercancel', finish)
    }, [paint, schedulePaint])

    return { panelRef, startDrag }
}
