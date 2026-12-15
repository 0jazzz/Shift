import { useEffect, useRef, type RefObject } from 'react'

export default function PdfScrollbar({ target }: { target: RefObject<HTMLElement | null> }) {
    const track = useRef<HTMLDivElement>(null)
    const thumb = useRef<HTMLDivElement>(null)

    useEffect(() => {
        const scroller = target.current
        const rail = track.current
        const pill = thumb.current
        if (!scroller || !rail || !pill) return
        let frame = 0
        const update = () => {
            frame = 0
            const visible = scroller.clientHeight
            const total = scroller.scrollHeight
            const height = Math.min(visible, Math.max(28, visible * visible / total))
            const travel = visible - height
            pill.style.height = `${height}px`
            pill.style.transform = `translateY(${total > visible ? travel * scroller.scrollTop / (total - visible) : 0}px)`
            rail.hidden = total <= visible + 1
        }
        const schedule = () => { if (!frame) frame = requestAnimationFrame(update) }
        const resize = new ResizeObserver(schedule)
        resize.observe(scroller)
        for (const child of scroller.children) resize.observe(child)
        const mutation = new MutationObserver(() => {
            for (const child of scroller.children) resize.observe(child)
            schedule()
        })
        mutation.observe(scroller, { childList: true })
        scroller.addEventListener('scroll', schedule, { passive: true })
        update()
        return () => {
            resize.disconnect()
            mutation.disconnect()
            scroller.removeEventListener('scroll', schedule)
            cancelAnimationFrame(frame)
        }
    }, [target])

    const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || !target.current || !track.current || !thumb.current) return
        event.preventDefault()
        const scroller = target.current
        const rail = track.current
        const pill = thumb.current
        const offset = event.target === pill ? event.clientY - pill.getBoundingClientRect().top : pill.clientHeight / 2
        const move = (clientY: number) => {
            const travel = rail.clientHeight - pill.clientHeight
            if (travel > 0) scroller.scrollTop = Math.max(0, Math.min(1, (clientY - rail.getBoundingClientRect().top - offset) / travel)) * (scroller.scrollHeight - scroller.clientHeight)
        }
        rail.setPointerCapture(event.pointerId)
        move(event.clientY)
    }

    return <div ref={track} className="pdf-scrollbar-rail" aria-hidden="true" onWheel={event => {
        if (target.current) target.current.scrollTop += event.deltaY
    }} onPointerDown={onPointerDown} onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId) || !target.current || !thumb.current) return
        const rail = event.currentTarget
        const travel = rail.clientHeight - thumb.current.clientHeight
        if (travel > 0) {
            // Preserve the point where the drag began, even outside the thumb.
            const offset = Number(rail.dataset.dragOffset || 0)
            target.current.scrollTop = Math.max(0, Math.min(1, (event.clientY - rail.getBoundingClientRect().top - offset) / travel)) * (target.current.scrollHeight - target.current.clientHeight)
        }
    }} onPointerDownCapture={event => {
        if (thumb.current) event.currentTarget.dataset.dragOffset = String(event.target === thumb.current ? event.clientY - thumb.current.getBoundingClientRect().top : thumb.current.clientHeight / 2)
    }}><div ref={thumb} className="pdf-scrollbar-pill" /></div>
}
