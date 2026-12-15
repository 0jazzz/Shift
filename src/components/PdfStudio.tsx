import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    CopyPlus,
    Eye,
    EyeOff,
    FileWarning,
    Highlighter,
    Layers,
    Loader2,
    Lock,
    RotateCcw,
    RotateCw,
    Search,
    Trash2,
    Undo2,
    X,
    ZoomIn,
    ZoomOut,
} from 'lucide-react'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

type StudioMode = 'redact' | 'organize' | 'annotate' | 'protect'
type PageScope = 'current' | 'all' | 'odd' | 'even' | 'custom'

function parsePageSelection(
    scope: PageScope,
    customInput: string,
    activeIndex: number,
    totalPages: number,
): { indices: number[]; error?: string } {
    if (totalPages <= 0) return { indices: [] }
    if (scope === 'current') return { indices: [Math.min(activeIndex, totalPages - 1)] }
    if (scope === 'all') return { indices: Array.from({ length: totalPages }, (_, i) => i) }
    if (scope === 'odd') return { indices: Array.from({ length: totalPages }, (_, i) => i).filter(i => (i + 1) % 2 === 1) }
    if (scope === 'even') return { indices: Array.from({ length: totalPages }, (_, i) => i).filter(i => (i + 1) % 2 === 0) }

    const raw = customInput.trim()
    if (!raw) return { indices: [] }
    const selected = new Set<number>()
    for (const part of raw.split(',')) {
        const token = part.trim()
        if (!token) continue
        if (token.includes('-')) {
            const pieces = token.split('-').map(s => s.trim())
            if (pieces.length !== 2 || !/^\d+$/.test(pieces[0]) || !/^\d+$/.test(pieces[1])) {
                return { indices: [], error: `Invalid range "${token}"` }
            }
            const start = parseInt(pieces[0], 10)
            const end = parseInt(pieces[1], 10)
            if (start < 1 || end < 1 || start > totalPages || end > totalPages) {
                return { indices: [], error: `Pages must be 1–${totalPages}` }
            }
            const lo = Math.min(start, end)
            const hi = Math.max(start, end)
            for (let p = lo; p <= hi; p++) selected.add(p - 1)
        } else {
            if (!/^\d+$/.test(token)) {
                return { indices: [], error: `Invalid page "${token}"` }
            }
            const p = parseInt(token, 10)
            if (p < 1 || p > totalPages) {
                return { indices: [], error: `Page ${p} out of range (1–${totalPages})` }
            }
            selected.add(p - 1)
        }
    }
    return { indices: Array.from(selected).sort((a, b) => a - b) }
}

interface PageItem {
    originalPage: number // 1-based page number in source PDF
    rotation: number // additional degrees: 0, 90, 180, 270
}

interface RedactionBox {
    id: string
    originalPage: number
    x: number // normalized 0..1 relative to unrotated page viewport
    y: number
    w: number
    h: number
    label?: string
}

interface TextItemBox {
    originalPage: number
    text: string
    x: number
    y: number
    w: number
    h: number
}

interface SearchMatch {
    id: string
    originalPage: number
    text: string
    x: number
    y: number
    w: number
    h: number
}

const PRIVACY_PATTERNS: { id: string; label: string; regex: RegExp }[] = [
    { id: 'ssn', label: 'SSN', regex: /\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/ },
    { id: 'email', label: 'Email', regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
    { id: 'phone', label: 'Phone', regex: /\b(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]?\d{3}[-.\s]?\d{4}\b/ },
    { id: 'card', label: 'Card #', regex: /\b(?:\d{4}[-\s]?){3}\d{4}\b/ },
]

function PageThumbnail({
    doc,
    pageItem,
    displayIndex,
    isActive,
    isDragging,
    dropIndicator,
    redactionCount,
    organizeMode,
    canMoveUp,
    canMoveDown,
    canDelete,
    onSelect,
    onPointerDownReorder,
    onRotateLeft,
    onRotateRight,
    onMoveUp,
    onMoveDown,
    onDelete,
}: {
    doc: pdfjsLib.PDFDocumentProxy
    pageItem: PageItem
    displayIndex: number
    isActive: boolean
    isDragging: boolean
    dropIndicator: 'before' | 'after' | null
    redactionCount: number
    organizeMode: boolean
    canMoveUp: boolean
    canMoveDown: boolean
    canDelete: boolean
    onSelect: () => void
    onPointerDownReorder: (e: React.PointerEvent<HTMLDivElement>) => void
    onRotateLeft: () => void
    onRotateRight: () => void
    onMoveUp: () => void
    onMoveDown: () => void
    onDelete: () => void
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null)

    useEffect(() => {
        let cancelled = false
        let renderTask: pdfjsLib.RenderTask | null = null

        const render = async () => {
            const page = await doc.getPage(pageItem.originalPage)
            if (cancelled || !canvasRef.current) return
            const baseViewport = page.getViewport({
                scale: 1,
                rotation: (page.rotate + pageItem.rotation) % 360,
            })
            const targetWidth = 128
            const scale = targetWidth / baseViewport.width
            const viewport = page.getViewport({
                scale,
                rotation: (page.rotate + pageItem.rotation) % 360,
            })
            const canvas = canvasRef.current
            const dpr = Math.min(window.devicePixelRatio || 1, 2)
            canvas.width = Math.max(1, Math.floor(viewport.width * dpr))
            canvas.height = Math.max(1, Math.floor(viewport.height * dpr))
            canvas.style.width = `${Math.floor(viewport.width)}px`
            canvas.style.height = `${Math.floor(viewport.height)}px`
            const ctx = canvas.getContext('2d')
            if (!ctx) return
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
            renderTask = page.render({ canvasContext: ctx, viewport, canvas })
            await renderTask.promise
        }

        void render().catch(() => { /* ignore cancellation */ })

        return () => {
            cancelled = true
            try { renderTask?.cancel() } catch { /* ignore */ }
        }
    }, [doc, pageItem.originalPage, pageItem.rotation])

    return (
        <div
            data-page-idx={displayIndex}
            onClick={onSelect}
            onPointerDown={organizeMode ? onPointerDownReorder : undefined}
            className={`group relative flex flex-col items-center p-2 rounded-lg transition-none ${
                organizeMode ? 'cursor-grab active:cursor-grabbing touch-none' : 'cursor-pointer'
            } ${
                isDragging
                    ? 'opacity-45 bg-[#1b2434]'
                    : isActive
                        ? 'bg-[#1b2434]'
                        : 'bg-[#141414] hover:bg-[#1a1a1a]'
            }`}
        >
            {dropIndicator === 'before' && (
                <div className="absolute -top-1.5 inset-x-1 h-0.5 rounded-full bg-blue-400 pointer-events-none" />
            )}
            {dropIndicator === 'after' && (
                <div className="absolute -bottom-1.5 inset-x-1 h-0.5 rounded-full bg-blue-400 pointer-events-none" />
            )}
            <div className="relative rounded overflow-hidden bg-white shadow-md">
                <canvas ref={canvasRef} className="block" />
                {redactionCount > 0 && (
                    <span
                        title={`${redactionCount} redaction${redactionCount === 1 ? '' : 's'}`}
                        className="absolute top-1 right-1 px-1.5 py-0.5 rounded bg-red-600/90 text-[9px] font-mono font-semibold text-white leading-none"
                    >
                        {redactionCount}
                    </span>
                )}
            </div>

            <div className="mt-1.5 w-full flex items-center justify-between px-1">
                <span className={`text-[10px] font-mono tabular-nums ${isActive ? 'text-blue-300 font-semibold' : 'text-neutral-500'}`}>
                    {displayIndex + 1}
                </span>
                {organizeMode && (
                    <div className="flex items-center gap-0.5" onClick={e => e.stopPropagation()}>
                        <button
                            type="button"
                            onClick={onMoveUp}
                            disabled={!canMoveUp}
                            title="Move up"
                            className="p-1 rounded hover:bg-[#2a2a2a] text-neutral-400 hover:text-white disabled:opacity-25"
                        >
                            <ArrowUp size={11} />
                        </button>
                        <button
                            type="button"
                            onClick={onMoveDown}
                            disabled={!canMoveDown}
                            title="Move down"
                            className="p-1 rounded hover:bg-[#2a2a2a] text-neutral-400 hover:text-white disabled:opacity-25"
                        >
                            <ArrowDown size={11} />
                        </button>
                        <button
                            type="button"
                            onClick={onRotateLeft}
                            title="Rotate -90° (counter-clockwise)"
                            className="p-1 rounded hover:bg-[#2a2a2a] text-neutral-400 hover:text-white"
                        >
                            <RotateCcw size={11} />
                        </button>
                        <button
                            type="button"
                            onClick={onRotateRight}
                            title="Rotate +90° (clockwise)"
                            className="p-1 rounded hover:bg-[#2a2a2a] text-neutral-400 hover:text-white"
                        >
                            <RotateCw size={11} />
                        </button>
                        <button
                            type="button"
                            onClick={onDelete}
                            disabled={!canDelete}
                            title="Remove page"
                            className="p-1 rounded hover:bg-red-500/20 text-neutral-400 hover:text-red-400 disabled:opacity-25"
                        >
                            <Trash2 size={11} />
                        </button>
                    </div>
                )}
            </div>
        </div>
    )
}

function PdfPageCanvas({
    doc,
    pageItem,
    displayIndex,
    zoom,
    mode,
    solidPreview,
    textItems,
    matches,
    redactions,
    onAddMatchRedaction,
    onAddManualRedaction,
    onRemoveRedaction,
    registerElement,
}: {
    doc: pdfjsLib.PDFDocumentProxy
    pageItem: PageItem
    displayIndex: number
    zoom: number
    mode: StudioMode
    solidPreview: boolean
    textItems: TextItemBox[]
    matches: SearchMatch[]
    redactions: RedactionBox[]
    onAddMatchRedaction: (m: SearchMatch) => void
    onAddManualRedaction: (originalPage: number, box: { x: number; y: number; w: number; h: number }, label?: string) => void
    onRemoveRedaction: (id: string) => void
    registerElement: (idx: number, el: HTMLDivElement | null) => void
}) {
    const wrapperRef = useRef<HTMLDivElement>(null)
    const canvasRef = useRef<HTMLCanvasElement>(null)
    const [dims, setDims] = useState<{ w: number; h: number }>({ w: Math.round(612 * 1.25 * zoom), h: Math.round(792 * 1.25 * zoom) })
    const [visible, setVisible] = useState(displayIndex < 3)
    const [draftBox, setDraftBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
    const [hoveredTextIdx, setHoveredTextIdx] = useState<number | null>(null)

    useEffect(() => {
        const el = wrapperRef.current
        registerElement(displayIndex, el)
        if (!el) return
        const observer = new IntersectionObserver(
            entries => {
                if (entries[0]?.isIntersecting) setVisible(true)
            },
            { rootMargin: '600px 0px' },
        )
        observer.observe(el)
        return () => {
            observer.disconnect()
            registerElement(displayIndex, null)
        }
    }, [displayIndex, registerElement])

    useEffect(() => {
        let cancelled = false
        let renderTask: pdfjsLib.RenderTask | null = null

        const render = async () => {
            const page = await doc.getPage(pageItem.originalPage)
            if (cancelled) return
            const rotation = (page.rotate + pageItem.rotation) % 360
            const viewport = page.getViewport({ scale: 1.25 * zoom, rotation })
            const w = Math.floor(viewport.width)
            const h = Math.floor(viewport.height)
            setDims({ w, h })
            if (!visible || !canvasRef.current) return

            const canvas = canvasRef.current
            const dpr = Math.min(window.devicePixelRatio || 1, 2)
            canvas.width = Math.max(1, Math.floor(w * dpr))
            canvas.height = Math.max(1, Math.floor(h * dpr))
            canvas.style.width = `${w}px`
            canvas.style.height = `${h}px`
            const ctx = canvas.getContext('2d')
            if (!ctx) return
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
            renderTask = page.render({ canvasContext: ctx, viewport, canvas })
            await renderTask.promise
        }

        void render().catch(() => { /* ignore cancellation */ })

        return () => {
            cancelled = true
            try { renderTask?.cancel() } catch { /* ignore */ }
        }
    }, [doc, pageItem.originalPage, pageItem.rotation, zoom, visible])

    const handlePointerMoveHover = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (mode !== 'redact' || draftBox || !wrapperRef.current || textItems.length === 0) {
            if (hoveredTextIdx !== null) setHoveredTextIdx(null)
            return
        }
        const rect = wrapperRef.current.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        const nx = (e.clientX - rect.left) / rect.width
        const ny = (e.clientY - rect.top) / rect.height

        let found: number | null = null
        for (let i = 0; i < textItems.length; i++) {
            const t = textItems[i]
            if (nx >= t.x - 0.004 && nx <= t.x + t.w + 0.004 && ny >= t.y - 0.003 && ny <= t.y + t.h + 0.003) {
                found = i
                break
            }
        }
        if (found !== hoveredTextIdx) setHoveredTextIdx(found)
    }, [mode, draftBox, textItems, hoveredTextIdx])

    const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (mode !== 'redact' || e.button !== 0 || !wrapperRef.current) return
        if ((e.target as HTMLElement).closest('button')) return
        e.preventDefault()

        const rect = wrapperRef.current.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return

        const startClientX = e.clientX
        const startClientY = e.clientY
        const startX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
        const startY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))
        const pointerId = e.pointerId
        const el = e.currentTarget
        const clickedText = hoveredTextIdx !== null ? textItems[hoveredTextIdx] : null
        try { el.setPointerCapture(pointerId) } catch { /* ignore */ }

        let dragged = false
        let latest = { x: startX, y: startY, w: 0, h: 0 }

        const onMove = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            if (!dragged && Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) < 4) return
            dragged = true
            setHoveredTextIdx(null)
            const curX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width))
            const curY = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height))
            latest = {
                x: Math.min(startX, curX),
                y: Math.min(startY, curY),
                w: Math.abs(curX - startX),
                h: Math.abs(curY - startY),
            }
            setDraftBox(latest)
        }

        const onUp = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            try { if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId) } catch { /* ignore */ }
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onUp)
            setDraftBox(null)
            if (dragged && latest.w > 0.01 && latest.h > 0.008) {
                onAddManualRedaction(pageItem.originalPage, latest)
            } else if (!dragged && clickedText) {
                onAddManualRedaction(
                    pageItem.originalPage,
                    {
                        x: Math.max(0, clickedText.x - 0.004),
                        y: Math.max(0, clickedText.y - 0.003),
                        w: Math.min(1, clickedText.w + 0.008),
                        h: Math.min(1, clickedText.h + 0.006),
                    },
                    clickedText.text.trim(),
                )
            }
        }

        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
    }, [mode, pageItem.originalPage, onAddManualRedaction, hoveredTextIdx, textItems])

    const hoveredText = mode === 'redact' && hoveredTextIdx !== null ? textItems[hoveredTextIdx] : null

    return (
        <div
            ref={wrapperRef}
            data-canvas-page={displayIndex}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMoveHover}
            onPointerLeave={() => setHoveredTextIdx(null)}
            style={{ width: dims.w, height: dims.h }}
            className={`relative bg-white shadow-[0_20px_60px_rgba(0,0,0,0.85)] rounded-sm shrink-0 ${
                mode === 'redact' ? (hoveredText ? 'cursor-text' : 'cursor-crosshair') : ''
            }`}
        >
            <canvas ref={canvasRef} className="block" />

            {/* iLovePDF-style live text hover highlight */}
            {hoveredText && !draftBox && (
                <div
                    style={{
                        left: `${Math.max(0, hoveredText.x - 0.004) * 100}%`,
                        top: `${Math.max(0, hoveredText.y - 0.003) * 100}%`,
                        width: `${Math.min(1, hoveredText.w + 0.008) * 100}%`,
                        height: `${Math.min(1, hoveredText.h + 0.006) * 100}%`,
                    }}
                    className="absolute bg-red-500/25 ring-1 ring-red-400/90 pointer-events-none rounded-[1px]"
                />
            )}

            {/* Search match highlights (not yet redacted) */}
            {mode === 'redact' && matches.map(m => {
                if (redactions.some(r => r.id === m.id)) return null
                return (
                    <button
                        key={m.id}
                        type="button"
                        title={`Click to redact "${m.text}"`}
                        onClick={e => { e.stopPropagation(); onAddMatchRedaction(m) }}
                        style={{
                            left: `${m.x * 100}%`,
                            top: `${m.y * 100}%`,
                            width: `${m.w * 100}%`,
                            height: `${m.h * 100}%`,
                        }}
                        className="absolute bg-amber-400/35 ring-1 ring-amber-400 hover:bg-red-500/40 hover:ring-red-500 cursor-pointer"
                    />
                )
            })}

            {/* Active Redaction Boxes */}
            {redactions.map(box => (
                <div
                    key={box.id}
                    style={{
                        left: `${box.x * 100}%`,
                        top: `${box.y * 100}%`,
                        width: `${box.w * 100}%`,
                        height: `${box.h * 100}%`,
                    }}
                    className={`group absolute ${
                        solidPreview
                            ? 'bg-black'
                            : 'bg-red-600/35 ring-1 ring-red-500'
                    }`}
                >
                    <button
                        type="button"
                        onClick={e => {
                            e.stopPropagation()
                            onRemoveRedaction(box.id)
                        }}
                        title="Remove redaction"
                        className="opacity-0 group-hover:opacity-100 absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow"
                    >
                        <X size={11} />
                    </button>
                </div>
            ))}

            {/* Live draft box while dragging */}
            {draftBox && (
                <div
                    style={{
                        left: `${draftBox.x * 100}%`,
                        top: `${draftBox.y * 100}%`,
                        width: `${draftBox.w * 100}%`,
                        height: `${draftBox.h * 100}%`,
                    }}
                    className="absolute bg-red-500/30 ring-1 ring-red-400 pointer-events-none"
                />
            )}
        </div>
    )
}

export default function PdfStudio({
    path,
    onBack,
}: {
    path: string
    onBack: () => void
}) {
    const [doc, setDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null)
    const [loadError, setLoadError] = useState<string | null>(null)
    const [loading, setLoading] = useState(true)

    const [mode, setMode] = useState<StudioMode>('redact')
    const [pages, setPages] = useState<PageItem[]>([])
    const [activeIndex, setActiveIndex] = useState(0)
    const [zoom, setZoom] = useState(1.0)

    // Redaction state
    const [textIndex, setTextIndex] = useState<TextItemBox[]>([])
    const [searchQuery, setSearchQuery] = useState('')
    const [activePattern, setActivePattern] = useState<string | null>(null)
    const [redactions, setRedactions] = useState<RedactionBox[]>([])
    const [solidPreview, setSolidPreview] = useState(true)

    const centerScrollRef = useRef<HTMLElement>(null)
    const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map())
    const railRef = useRef<HTMLElement>(null)
    const dragGhostRef = useRef<HTMLDivElement>(null)
    const [dragReorder, setDragReorder] = useState<{
        from: number
        over: number
        thumbUrl: string | null
        pageLabel: number
        startX: number
        startY: number
    } | null>(null)
    const [pageScope, setPageScope] = useState<PageScope>('current')
    const [customPagesInput, setCustomPagesInput] = useState('')
    const [confirmRevert, setConfirmRevert] = useState(false)

    // Load PDF document locally via Tauri binary IPC
    useEffect(() => {
        let cancelled = false
        let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null
        setLoading(true)
        setLoadError(null)
        setDoc(null)
        setPages([])
        setTextIndex([])
        setRedactions([])
        setActiveIndex(0)

        const load = async () => {
            const bytes = await invoke<ArrayBuffer | number[]>('read_pdf_preview', { path })
            if (cancelled) return
            const data = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : new Uint8Array(bytes)
            loadingTask = pdfjsLib.getDocument({ data })
            const loadedDoc = await loadingTask.promise
            if (cancelled) {
                void loadingTask.destroy()
                return
            }

            const initialPages: PageItem[] = Array.from({ length: loadedDoc.numPages }, (_, i) => ({
                originalPage: i + 1,
                rotation: 0,
            }))
            setDoc(loadedDoc)
            setPages(initialPages)
            setLoading(false)

            // Extract text bounding boxes across all pages in the background for instant local search/redact
            const collected: TextItemBox[] = []
            for (let p = 1; p <= loadedDoc.numPages; p++) {
                if (cancelled) return
                const page = await loadedDoc.getPage(p)
                const viewport = page.getViewport({ scale: 1 })
                const content = await page.getTextContent()
                for (const raw of content.items) {
                    if (!('str' in raw) || !raw.str.trim()) continue
                    const tx = pdfjsLib.Util.transform(viewport.transform, raw.transform)
                    const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(raw.height) || 12
                    const width = (raw.width || 0) * viewport.scale
                    const x = tx[4]
                    const y = tx[5] - fontHeight
                    if (viewport.width > 0 && viewport.height > 0 && width > 0) {
                        collected.push({
                            originalPage: p,
                            text: raw.str,
                            x: Math.max(0, x / viewport.width),
                            y: Math.max(0, y / viewport.height),
                            w: Math.min(1, width / viewport.width),
                            h: Math.min(1, (fontHeight * 1.18) / viewport.height),
                        })
                    }
                }
            }
            if (!cancelled) setTextIndex(collected)
        }

        void load().catch(err => {
            if (!cancelled) {
                setLoadError(err instanceof Error ? err.message : String(err))
                setLoading(false)
            }
        })

        return () => {
            cancelled = true
            if (loadingTask) void loadingTask.destroy()
        }
    }, [path])

    const activePage = pages[activeIndex] ?? null

    const registerPageElement = useCallback((idx: number, el: HTMLDivElement | null) => {
        if (el) pageElsRef.current.set(idx, el)
        else pageElsRef.current.delete(idx)
    }, [])

    const scrollToPage = useCallback((idx: number) => {
        setActiveIndex(idx)
        const el = pageElsRef.current.get(idx)
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
    }, [])

    // Sync activeIndex to whichever page is currently centered in the scroll viewport
    const handleCenterScroll = useCallback(() => {
        const container = centerScrollRef.current
        if (!container || pageElsRef.current.size === 0) return
        const containerRect = container.getBoundingClientRect()
        const midY = containerRect.top + containerRect.height * 0.35
        let bestIdx = 0
        let bestDist = Infinity
        pageElsRef.current.forEach((el, idx) => {
            const rect = el.getBoundingClientRect()
            const center = rect.top + rect.height / 2
            const dist = Math.abs(center - midY)
            if (dist < bestDist) {
                bestDist = dist
                bestIdx = idx
            }
        })
        setActiveIndex(curr => (curr === bestIdx ? curr : bestIdx))
    }, [])

    // Compute live search / privacy pattern matches across the document
    const searchMatches = useMemo<SearchMatch[]>(() => {
        const patternObj = activePattern ? PRIVACY_PATTERNS.find(p => p.id === activePattern) : null
        const q = searchQuery.trim().toLowerCase()
        if (!patternObj && !q) return []

        const matches: SearchMatch[] = []
        textIndex.forEach((item, idx) => {
            const hit = patternObj
                ? patternObj.regex.test(item.text)
                : item.text.toLowerCase().includes(q)
            if (hit) {
                matches.push({
                    id: `match-${item.originalPage}-${idx}`,
                    originalPage: item.originalPage,
                    text: item.text.trim(),
                    x: item.x,
                    y: item.y,
                    w: item.w,
                    h: item.h,
                })
            }
        })
        return matches
    }, [textIndex, searchQuery, activePattern])

    const addRedactionFromMatch = useCallback((m: SearchMatch) => {
        setRedactions(prev => {
            if (prev.some(r => r.id === m.id)) return prev
            return [
                ...prev,
                {
                    id: m.id,
                    originalPage: m.originalPage,
                    x: Math.max(0, m.x - 0.004),
                    y: Math.max(0, m.y - 0.003),
                    w: Math.min(1, m.w + 0.008),
                    h: Math.min(1, m.h + 0.006),
                    label: m.text,
                },
            ]
        })
    }, [])

    const redactAllMatches = useCallback(() => {
        setRedactions(prev => {
            const existing = new Set(prev.map(r => r.id))
            const additions: RedactionBox[] = []
            for (const m of searchMatches) {
                if (existing.has(m.id)) continue
                existing.add(m.id)
                additions.push({
                    id: m.id,
                    originalPage: m.originalPage,
                    x: Math.max(0, m.x - 0.004),
                    y: Math.max(0, m.y - 0.003),
                    w: Math.min(1, m.w + 0.008),
                    h: Math.min(1, m.h + 0.006),
                    label: m.text,
                })
            }
            return [...prev, ...additions]
        })
    }, [searchMatches])

    const addManualRedaction = useCallback((
        originalPage: number,
        box: { x: number; y: number; w: number; h: number },
        label?: string,
    ) => {
        setRedactions(prev => [
            ...prev,
            {
                id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                originalPage,
                ...box,
                label: label || 'Manual redaction',
            },
        ])
    }, [])

    const removeRedaction = useCallback((id: string) => {
        setRedactions(prev => prev.filter(r => r.id !== id))
    }, [])

    // Organize helpers
    const rotatePage = (idx: number, delta: number) => {
        setPages(prev => prev.map((p, i) => (i === idx ? { ...p, rotation: (p.rotation + delta + 360) % 360 } : p)))
    }
    const movePage = (idx: number, delta: number) => {
        const nextIdx = idx + delta
        if (nextIdx < 0 || nextIdx >= pages.length) return
        setPages(prev => {
            const copy = prev.slice()
            const [item] = copy.splice(idx, 1)
            copy.splice(nextIdx, 0, item)
            return copy
        })
        setActiveIndex(nextIdx)
    }
    const deletePage = (idx: number) => {
        if (pages.length <= 1) return
        setPages(prev => prev.filter((_, i) => i !== idx))
        setActiveIndex(curr => Math.min(curr, pages.length - 2))
    }
    const reversePages = () => {
        setPages(prev => prev.slice().reverse())
        setActiveIndex(curr => Math.max(0, pages.length - 1 - curr))
    }
    const resetOrganize = () => {
        if (!doc) return
        setPages(Array.from({ length: doc.numPages }, (_, i) => ({ originalPage: i + 1, rotation: 0 })))
        setActiveIndex(0)
        setConfirmRevert(false)
    }

    const pageSelection = useMemo(
        () => parsePageSelection(pageScope, customPagesInput, activeIndex, pages.length),
        [pageScope, customPagesInput, activeIndex, pages.length],
    )

    const applyRotateSelection = (delta: number) => {
        if (pageSelection.indices.length === 0) return
        const targetSet = new Set(pageSelection.indices)
        setPages(prev =>
            prev.map((p, i) => (targetSet.has(i) ? { ...p, rotation: (p.rotation + delta + 360) % 360 } : p)),
        )
    }

    const applyDuplicateSelection = () => {
        if (pageSelection.indices.length === 0) return
        const targetSet = new Set(pageSelection.indices)
        setPages(prev => {
            const next: PageItem[] = []
            prev.forEach((p, i) => {
                next.push(p)
                if (targetSet.has(i)) next.push({ ...p })
            })
            return next
        })
    }

    const applyDeleteSelection = () => {
        if (pageSelection.indices.length === 0 || pageSelection.indices.length >= pages.length) return
        const targetSet = new Set(pageSelection.indices)
        setPages(prev => {
            const remaining = prev.filter((_, i) => !targetSet.has(i))
            setActiveIndex(curr => Math.min(curr, Math.max(0, remaining.length - 1)))
            return remaining
        })
    }

    const startThumbnailDrag = useCallback((fromIdx: number, e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || pages.length < 2) return
        if ((e.target as HTMLElement).closest('button')) return

        const startX = e.clientX
        const startY = e.clientY
        const pointerId = e.pointerId
        const sourceCard = e.currentTarget
        let active = false
        let currentOver = fromIdx
        let rafId: number | null = null
        let latestPos = { x: startX, y: startY }

        const captureThumb = () => {
            const canvas = sourceCard.querySelector('canvas')
            if (!canvas) return null
            try { return canvas.toDataURL('image/jpeg', 0.82) } catch { return null }
        }

        const findTargetIndex = (clientY: number) => {
            const rail = railRef.current
            if (!rail) return fromIdx
            const nodes = Array.from(rail.querySelectorAll<HTMLElement>('[data-page-idx]'))
            for (let i = 0; i < nodes.length; i++) {
                const rect = nodes[i].getBoundingClientRect()
                if (clientY < rect.top + rect.height / 2) {
                    return i
                }
            }
            return nodes.length - 1
        }

        const paintGhost = () => {
            rafId = null
            if (dragGhostRef.current) {
                dragGhostRef.current.style.transform = `translate3d(${latestPos.x + 14}px, ${latestPos.y - 24}px, 0)`
            }
        }

        const onMove = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            latestPos = { x: ev.clientX, y: ev.clientY }
            if (!active) {
                if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return
                active = true
                const nextOver = findTargetIndex(ev.clientY)
                currentOver = nextOver
                setDragReorder({
                    from: fromIdx,
                    over: nextOver,
                    thumbUrl: captureThumb(),
                    pageLabel: fromIdx + 1,
                    startX: ev.clientX,
                    startY: ev.clientY,
                })
                return
            }
            if (rafId === null) rafId = requestAnimationFrame(paintGhost)
            const nextOver = findTargetIndex(ev.clientY)
            if (nextOver !== currentOver) {
                currentOver = nextOver
                setDragReorder(prev => (prev ? { ...prev, over: nextOver } : prev))
            }
        }

        const onUp = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            if (rafId !== null) cancelAnimationFrame(rafId)
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onUp)
            setDragReorder(null)
            if (!active || currentOver === fromIdx) return
            setPages(prev => {
                const copy = prev.slice()
                const [moved] = copy.splice(fromIdx, 1)
                copy.splice(currentOver, 0, moved)
                return copy
            })
            setActiveIndex(currentOver)
        }

        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
    }, [pages.length])

    const redactionCountByPage = useMemo(() => {
        const map = new Map<number, number>()
        for (const r of redactions) {
            map.set(r.originalPage, (map.get(r.originalPage) || 0) + 1)
        }
        return map
    }, [redactions])

    const hasChanges =
        redactions.length > 0 ||
        (doc !== null &&
            (pages.length !== doc.numPages ||
                pages.some((p, i) => p.originalPage !== i + 1 || p.rotation !== 0)))

    return (
        <div className="flex-1 min-h-0 flex flex-col bg-[#080808] text-neutral-200 overflow-hidden select-none">
            {/* Studio Top Bar */}
            <div className="h-11 shrink-0 bg-[#101010] px-3 flex items-center justify-between gap-4">
                {/* Left: Back + Mode Tabs */}
                <div className="flex items-center gap-2.5 min-w-0">
                    <button
                        type="button"
                        onClick={onBack}
                        className="h-7 px-2.5 rounded bg-[#181818] hover:bg-[#242424] text-neutral-300 hover:text-white text-xs flex items-center gap-1.5 shrink-0 transition-none"
                    >
                        <ArrowLeft size={13} />
                        <span>Queue</span>
                    </button>
                    <div className="h-3.5 w-px bg-[#222] shrink-0" />
                    <div className="flex items-center gap-0.5 bg-[#161616] p-0.5 rounded-md shrink-0">
                        {(
                            [
                                { id: 'redact', label: 'Redact', icon: EyeOff },
                                { id: 'organize', label: 'Organize', icon: Layers },
                                { id: 'annotate', label: 'Annotate', icon: Highlighter },
                                { id: 'protect', label: 'Protect', icon: Lock },
                            ] as const
                        ).map(tab => {
                            const Icon = tab.icon
                            const active = mode === tab.id
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setMode(tab.id)}
                                    className={`h-7 px-3 rounded text-xs flex items-center gap-1.5 transition-none ${
                                        active
                                            ? 'bg-[#262626] text-white font-medium'
                                            : 'text-neutral-400 hover:text-neutral-200'
                                    }`}
                                >
                                    <Icon size={13} />
                                    <span>{tab.label}</span>
                                </button>
                            )
                        })}
                    </div>
                </div>

                {/* Right: Page Count + Zoom + Export */}
                <div className="flex items-center gap-2.5 shrink-0">
                    {doc && (
                        <span className="text-[11px] font-mono text-neutral-500 tabular-nums shrink-0">
                            {activeIndex + 1} / {pages.length}
                        </span>
                    )}
                    <div className="hidden sm:flex items-center gap-0.5 bg-[#161616] rounded p-0.5 font-mono text-[11px]">
                        <button
                            type="button"
                            onClick={() => setZoom(z => Math.max(0.5, +(z - 0.15).toFixed(2)))}
                            className="p-1 rounded hover:bg-[#242424] text-neutral-400 hover:text-white"
                            title="Zoom out"
                        >
                            <ZoomOut size={13} />
                        </button>
                        <button
                            type="button"
                            onClick={() => setZoom(1)}
                            className="px-1.5 text-neutral-300 tabular-nums hover:text-white"
                            title="Reset zoom"
                        >
                            {Math.round(zoom * 100)}%
                        </button>
                        <button
                            type="button"
                            onClick={() => setZoom(z => Math.min(2.2, +(z + 0.15).toFixed(2)))}
                            className="p-1 rounded hover:bg-[#242424] text-neutral-400 hover:text-white"
                            title="Zoom in"
                        >
                            <ZoomIn size={13} />
                        </button>
                    </div>

                    <button
                        type="button"
                        disabled={!hasChanges}
                        title={hasChanges ? 'Export flattened PDF (wiring next!)' : 'Make an edit to export'}
                        className="h-7 px-3 rounded bg-blue-600 hover:bg-blue-500 disabled:bg-[#1a1a1a] disabled:text-neutral-500 text-white text-xs font-medium transition-none"
                    >
                        Export PDF
                    </button>
                </div>
            </div>

            {/* 3-Pane Body */}
            <div className="flex-1 min-h-0 flex overflow-hidden">
                {/* Left Pane: Page Thumbnails */}
                <aside ref={railRef} className="w-44 shrink-0 bg-[#0c0c0c] overflow-y-auto custom-scrollbar p-3 space-y-2.5">
                    {doc && pages.map((pageItem, idx) => {
                        const dropIndicator =
                            dragReorder && dragReorder.from !== dragReorder.over && dragReorder.over === idx
                                ? dragReorder.from > dragReorder.over
                                    ? 'before'
                                    : 'after'
                                : null
                        return (
                            <PageThumbnail
                                key={`${pageItem.originalPage}-${idx}`}
                                doc={doc}
                                pageItem={pageItem}
                                displayIndex={idx}
                                isActive={idx === activeIndex}
                                isDragging={dragReorder?.from === idx}
                                dropIndicator={dropIndicator}
                                redactionCount={redactionCountByPage.get(pageItem.originalPage) || 0}
                                organizeMode={mode === 'organize'}
                                canMoveUp={idx > 0}
                                canMoveDown={idx < pages.length - 1}
                                canDelete={pages.length > 1}
                                onSelect={() => scrollToPage(idx)}
                                onPointerDownReorder={e => startThumbnailDrag(idx, e)}
                                onRotateLeft={() => rotatePage(idx, -90)}
                                onRotateRight={() => rotatePage(idx, 90)}
                                onMoveUp={() => movePage(idx, -1)}
                                onMoveDown={() => movePage(idx, 1)}
                                onDelete={() => deletePage(idx)}
                            />
                        )
                    })}
                </aside>

                {/* Center Pane: Continuous Scrollable PDF Document */}
                <main
                    ref={centerScrollRef}
                    onScroll={handleCenterScroll}
                    className="flex-1 min-w-0 bg-[#080808] overflow-auto custom-scrollbar flex flex-col items-center gap-6 p-6 pb-12"
                >
                    {loading ? (
                        <div className="my-auto flex flex-col items-center gap-3 text-neutral-500 font-mono text-xs">
                            <Loader2 size={22} className="animate-spin text-blue-400" />
                            <span>Opening PDF locally…</span>
                        </div>
                    ) : loadError ? (
                        <div className="my-auto flex flex-col items-center gap-2 text-neutral-400 text-xs max-w-sm text-center">
                            <FileWarning size={26} className="text-amber-400" />
                            <p>{loadError}</p>
                        </div>
                    ) : (
                        doc && pages.map((pageItem, idx) => (
                            <PdfPageCanvas
                                key={`${pageItem.originalPage}-${idx}`}
                                doc={doc}
                                pageItem={pageItem}
                                displayIndex={idx}
                                zoom={zoom}
                                mode={mode}
                                solidPreview={solidPreview}
                                textItems={textIndex.filter(t => t.originalPage === pageItem.originalPage)}
                                matches={searchMatches.filter(m => m.originalPage === pageItem.originalPage)}
                                redactions={redactions.filter(r => r.originalPage === pageItem.originalPage)}
                                onAddMatchRedaction={addRedactionFromMatch}
                                onAddManualRedaction={addManualRedaction}
                                onRemoveRedaction={removeRedaction}
                                registerElement={registerPageElement}
                            />
                        ))
                    )}
                </main>

                {/* Right Pane: Contextual Tool Inspector */}
                <aside className="w-72 shrink-0 bg-[#0e0e0e] overflow-y-auto custom-scrollbar p-4 flex flex-col gap-4">
                    {mode === 'redact' && (
                        <>
                            <div>
                                <div className="text-[11px] font-medium text-neutral-400 mb-2">
                                    Search & auto-redact
                                </div>
                                <div className="relative">
                                    <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none" />
                                    <input
                                        type="text"
                                        value={searchQuery}
                                        onChange={e => {
                                            setActivePattern(null)
                                            setSearchQuery(e.target.value)
                                        }}
                                        placeholder="Find text across all pages…"
                                        className="w-full bg-[#161616] focus:bg-[#1e1e1e] rounded-md pl-8 pr-7 py-2 text-xs text-neutral-100 placeholder-neutral-500 focus:outline-none select-text"
                                    />
                                    {(searchQuery || activePattern) && (
                                        <button
                                            type="button"
                                            onClick={() => { setSearchQuery(''); setActivePattern(null) }}
                                            className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-200"
                                        >
                                            <X size={13} />
                                        </button>
                                    )}
                                </div>

                                {/* Quick Privacy Pattern Chips */}
                                <div className="flex flex-wrap gap-1.5 mt-2.5">
                                    {PRIVACY_PATTERNS.map(pat => (
                                        <button
                                            key={pat.id}
                                            type="button"
                                            onClick={() => {
                                                setSearchQuery('')
                                                setActivePattern(curr => (curr === pat.id ? null : pat.id))
                                            }}
                                            className={`px-2 py-1 rounded text-[11px] font-mono transition-none ${
                                                activePattern === pat.id
                                                    ? 'bg-blue-500/20 text-blue-300'
                                                    : 'bg-[#161616] hover:bg-[#1f1f1f] text-neutral-400 hover:text-neutral-200'
                                            }`}
                                        >
                                            {pat.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Search Results */}
                            {(searchQuery.trim() || activePattern) && (
                                <div className="space-y-2">
                                    <div className="flex items-center justify-between text-[11px]">
                                        <span className="text-neutral-400">
                                            {searchMatches.length} {searchMatches.length === 1 ? 'match' : 'matches'}
                                        </span>
                                        {searchMatches.length > 0 && (
                                            <button
                                                type="button"
                                                onClick={redactAllMatches}
                                                className="px-2 py-0.5 rounded bg-red-500/20 hover:bg-red-500/30 text-red-300 font-medium"
                                            >
                                                Redact all
                                            </button>
                                        )}
                                    </div>
                                    <div className="space-y-1 max-h-44 overflow-y-auto custom-scrollbar">
                                        {searchMatches.length === 0 ? (
                                            <p className="text-[11px] text-neutral-600 py-2">No matches found.</p>
                                        ) : (
                                            searchMatches.map(m => {
                                                const applied = redactions.some(r => r.id === m.id)
                                                return (
                                                    <button
                                                        key={m.id}
                                                        type="button"
                                                        onClick={() => {
                                                            const targetIdx = pages.findIndex(p => p.originalPage === m.originalPage)
                                                            if (targetIdx >= 0) scrollToPage(targetIdx)
                                                            addRedactionFromMatch(m)
                                                        }}
                                                        className="w-full text-left px-2.5 py-1.5 rounded bg-[#141414] hover:bg-[#1c1c1c] flex items-center justify-between gap-2 text-[11px]"
                                                    >
                                                        <span className="truncate text-neutral-300 font-mono">{m.text}</span>
                                                        <span className={`shrink-0 text-[10px] font-mono ${applied ? 'text-red-400' : 'text-neutral-500'}`}>
                                                            {applied ? 'Marked' : `p.${m.originalPage}`}
                                                        </span>
                                                    </button>
                                                )
                                            })
                                        )}
                                    </div>
                                </div>
                            )}

                            {/* Manual drawing hint & preview toggle */}
                            <div className="bg-[#141414] rounded-md p-3 space-y-2.5 text-[11px] text-neutral-400">
                                <p>Hover any text and click to redact it, or drag anywhere to draw a custom box.</p>
                                <button
                                    type="button"
                                    onClick={() => setSolidPreview(v => !v)}
                                    className="w-full py-1.5 px-2.5 rounded bg-[#1c1c1c] hover:bg-[#242424] text-neutral-200 flex items-center justify-center gap-1.5"
                                >
                                    {solidPreview ? <Eye size={13} /> : <EyeOff size={13} />}
                                    <span>{solidPreview ? 'Peek under boxes' : 'Show blacked out'}</span>
                                </button>
                            </div>

                            {/* Active Redactions List */}
                            <div className="space-y-2 flex-1 min-h-0 flex flex-col">
                                <div className="flex items-center justify-between text-[11px]">
                                    <span className="text-neutral-400">
                                        Marked ({redactions.length})
                                    </span>
                                    {redactions.length > 0 && (
                                        <button
                                            type="button"
                                            onClick={() => setRedactions([])}
                                            className="text-neutral-500 hover:text-red-400"
                                        >
                                            Clear all
                                        </button>
                                    )}
                                </div>
                                <div className="space-y-1 overflow-y-auto custom-scrollbar flex-1">
                                    {redactions.length === 0 ? (
                                        <p className="text-[11px] text-neutral-600">No redactions marked yet.</p>
                                    ) : (
                                        redactions.map(r => (
                                            <div
                                                key={r.id}
                                                className="px-2.5 py-1.5 rounded bg-[#141414] flex items-center justify-between gap-2 text-[11px]"
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const targetIdx = pages.findIndex(p => p.originalPage === r.originalPage)
                                                        if (targetIdx >= 0) scrollToPage(targetIdx)
                                                    }}
                                                    className="truncate text-left text-neutral-300 font-mono flex-1"
                                                >
                                                    p.{r.originalPage} · {r.label || 'Box'}
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setRedactions(prev => prev.filter(x => x.id !== r.id))}
                                                    className="text-neutral-500 hover:text-red-400 shrink-0"
                                                >
                                                    <X size={12} />
                                                </button>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </div>

                            <p className="text-[10px] text-neutral-500 leading-relaxed">
                                Export will burn redactions into flattened pages so underlying text cannot be copied or recovered.
                            </p>
                        </>
                    )}

                    {mode === 'organize' && activePage && (
                        <div className="flex flex-col gap-3.5 flex-1">
                            {/* Revert to Original Bar + Confirmation */}
                            <div className="space-y-2">
                                {!confirmRevert ? (
                                    <button
                                        type="button"
                                        onClick={() => setConfirmRevert(true)}
                                        disabled={!doc || (pages.length === doc.numPages && pages.every((p, i) => p.originalPage === i + 1 && p.rotation === 0))}
                                        className="w-full py-2 px-3 rounded-lg bg-[#141414] hover:bg-[#1c1c1c] disabled:opacity-35 text-xs text-neutral-300 hover:text-white flex items-center justify-center gap-2 transition-none"
                                    >
                                        <Undo2 size={13} />
                                        <span>Revert to original</span>
                                    </button>
                                ) : (
                                    <div className="bg-[#181414] rounded-lg p-3 space-y-2.5">
                                        <p className="text-[11px] text-neutral-200 leading-snug">
                                            Revert all page changes to the original PDF? Are you sure?
                                        </p>
                                        <div className="flex items-center gap-2">
                                            <button
                                                type="button"
                                                onClick={() => setConfirmRevert(false)}
                                                className="flex-1 py-1.5 rounded bg-[#222] hover:bg-[#2a2a2a] text-[11px] text-neutral-300 transition-none"
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                type="button"
                                                onClick={resetOrganize}
                                                className="flex-1 py-1.5 rounded bg-red-600/85 hover:bg-red-500 text-[11px] text-white font-medium transition-none"
                                            >
                                                Revert
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Unified Page Actions Card (Print-dialog style targeting) */}
                            <div className="bg-[#141414] rounded-lg p-3.5 space-y-3">
                                <div className="flex items-center justify-between">
                                    <span className="text-xs font-medium text-neutral-200 tabular-nums">
                                        {pageScope === 'current'
                                            ? <>Page {activeIndex + 1}<span className="text-neutral-500 font-normal"> of {pages.length}</span></>
                                            : <>{pageSelection.indices.length} {pageSelection.indices.length === 1 ? 'page' : 'pages'}<span className="text-neutral-500 font-normal"> of {pages.length}</span></>}
                                    </span>
                                    <span className="text-[10px] font-mono text-neutral-500 tabular-nums">
                                        {pageScope === 'current' ? `${activePage.rotation}°` : pageScope.toUpperCase()}
                                    </span>
                                </div>

                                {/* Rotate / Duplicate / Delete strip (applies to targeted Pages) */}
                                <div className="grid grid-cols-4 gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => applyRotateSelection(-90)}
                                        disabled={pageSelection.indices.length === 0}
                                        title="Rotate targeted pages -90°"
                                        className="h-8 rounded bg-[#1c1c1c] hover:bg-[#262626] text-neutral-300 hover:text-white disabled:opacity-30 flex items-center justify-center transition-none"
                                    >
                                        <RotateCcw size={14} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => applyRotateSelection(90)}
                                        disabled={pageSelection.indices.length === 0}
                                        title="Rotate targeted pages +90°"
                                        className="h-8 rounded bg-[#1c1c1c] hover:bg-[#262626] text-neutral-300 hover:text-white disabled:opacity-30 flex items-center justify-center transition-none"
                                    >
                                        <RotateCw size={14} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={applyDuplicateSelection}
                                        disabled={pageSelection.indices.length === 0}
                                        title="Duplicate targeted pages"
                                        className="h-8 rounded bg-[#1c1c1c] hover:bg-[#262626] text-neutral-300 hover:text-white disabled:opacity-30 flex items-center justify-center transition-none"
                                    >
                                        <CopyPlus size={14} />
                                    </button>
                                    <button
                                        type="button"
                                        onClick={applyDeleteSelection}
                                        disabled={pageSelection.indices.length === 0 || pageSelection.indices.length >= pages.length}
                                        title="Remove targeted pages"
                                        className="h-8 rounded bg-[#1c1c1c] hover:bg-red-500/20 text-neutral-400 hover:text-red-400 disabled:opacity-30 flex items-center justify-center transition-none"
                                    >
                                        <Trash2 size={14} />
                                    </button>
                                </div>

                                {/* Print-dialog style Pages selector */}
                                <div className="space-y-2 pt-1">
                                    <div className="flex items-center justify-between">
                                        <span className="text-[11px] text-neutral-400">Pages</span>
                                        <span className="text-[10px] font-mono text-neutral-500">
                                            {pageSelection.error ? (
                                                <span className="text-red-400">{pageSelection.error}</span>
                                            ) : (
                                                `${pageSelection.indices.length} targeted`
                                            )}
                                        </span>
                                    </div>

                                    <div className="grid grid-cols-5 gap-1 bg-[#1b1b1b] p-0.5 rounded-md text-[10px]">
                                        {(
                                            [
                                                { id: 'current', label: 'Curr' },
                                                { id: 'all', label: 'All' },
                                                { id: 'odd', label: 'Odd' },
                                                { id: 'even', label: 'Even' },
                                                { id: 'custom', label: 'Custom' },
                                            ] as const
                                        ).map(opt => (
                                            <button
                                                key={opt.id}
                                                type="button"
                                                onClick={() => setPageScope(opt.id)}
                                                className={`py-1 rounded text-center transition-none ${
                                                    pageScope === opt.id
                                                        ? 'bg-[#2c2c2c] text-white font-medium'
                                                        : 'text-neutral-400 hover:text-neutral-200'
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>

                                    <input
                                        type="text"
                                        value={customPagesInput}
                                        onFocus={() => setPageScope('custom')}
                                        onChange={e => {
                                            setPageScope('custom')
                                            setCustomPagesInput(e.target.value)
                                        }}
                                        placeholder="e.g. 1-4, 6, 8"
                                        aria-label="Custom page range"
                                        className="w-full bg-[#1b1b1b] focus:bg-[#222] rounded-md px-2.5 py-1.5 text-xs font-mono text-neutral-100 placeholder-neutral-500 focus:outline-none select-text"
                                    />
                                </div>
                            </div>

                            {pages.length > 1 && (
                                <button
                                    type="button"
                                    onClick={reversePages}
                                    className="w-full py-2 px-3 rounded-lg bg-[#141414] hover:bg-[#1c1c1c] text-xs text-neutral-300 hover:text-white transition-none"
                                >
                                    Reverse page order
                                </button>
                            )}

                            <p className="text-[11px] text-neutral-500 leading-relaxed px-0.5">
                                Drag page thumbnails on the left to reorder directly.
                            </p>
                        </div>
                    )}

                    {mode === 'annotate' && (
                        <div className="space-y-2">
                            <div className="text-[11px] font-medium text-neutral-400">Annotate & Sign</div>
                            <p className="text-xs text-neutral-500 leading-relaxed">
                                Space reserved for signatures, freehand drawing, highlights, text notes, and watermarks.
                            </p>
                        </div>
                    )}

                    {mode === 'protect' && (
                        <div className="space-y-2">
                            <div className="text-[11px] font-medium text-neutral-400">Protect & Clean</div>
                            <p className="text-xs text-neutral-500 leading-relaxed">
                                Space reserved for password encryption, unlocking PDFs, and stripping hidden document metadata.
                            </p>
                        </div>
                    )}
                </aside>
            </div>

            {/* Apple-style floating thumbnail preview that follows the cursor while dragging */}
            {dragReorder && (
                <div
                    ref={dragGhostRef}
                    style={{
                        transform: `translate3d(${dragReorder.startX + 14}px, ${dragReorder.startY - 24}px, 0)`,
                        willChange: 'transform',
                    }}
                    className="fixed top-0 left-0 z-[9999] pointer-events-none select-none"
                >
                    <div className="relative rounded-md overflow-hidden bg-[#1a1a1a] p-1 shadow-[0_18px_40px_rgba(0,0,0,0.85)] ring-1 ring-white/15">
                        {dragReorder.thumbUrl ? (
                            <img
                                src={dragReorder.thumbUrl}
                                alt=""
                                className="w-[74px] h-auto block rounded-sm bg-white opacity-95"
                            />
                        ) : (
                            <div className="w-[74px] h-[96px] rounded-sm bg-[#242424]" />
                        )}
                        <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/80 font-mono text-[9px] text-white leading-none tabular-nums">
                            {dragReorder.pageLabel}
                        </span>
                    </div>
                </div>
            )}
        </div>
    )
}
