import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'
import { AnimatePresence, motion } from 'framer-motion'
import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    Check,
    CopyPlus,
    Download,
    Eye,
    EyeOff,
    FilePlus2,
    FileWarning,
    Highlighter,
    Layers,
    Loader2,
    Lock,
    PenTool,
    RotateCcw,
    RotateCw,
    Search,
    Signature,
    Trash2,
    Type,
    Undo2,
    Unlock,
    X,
    ZoomIn,
    ZoomOut,
} from 'lucide-react'
import SignaturePadModal from './SignaturePadModal'
import { buildExportedPdf } from '../pdf/exporter'
import {
    PRIVACY_PATTERNS,
    formatPageNumberLabel,
    parsePageSelection,
    type AnnotateTool,
    type CompressLevel,
    type PageItem,
    type PageNumberConfig,
    type PageNumberFormat,
    type PageNumberPosition,
    type PageScope,
    type PdfSourceDoc,
    type ProtectConfig,
    type RedactionBox,
    type SearchMatch,
    type SignatureItem,
    type StrokeItem,
    type StudioMode,
    type TextItemBox,
    type TextNoteItem,
    type WatermarkConfig,
} from '../pdf/types'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

const PEN_COLORS = ['#111111', '#dc2626', '#2563eb', '#16a34a']
const HIGHLIGHT_COLORS = ['#facc15', '#4ade80', '#f472b6', '#38bdf8']
const EMPTY_TEXT: TextItemBox[] = []
const EMPTY_MATCHES: SearchMatch[] = []
const EMPTY_REDACTIONS: RedactionBox[] = []
const EMPTY_STROKES: StrokeItem[] = []
const EMPTY_NOTES: TextNoteItem[] = []
const EMPTY_SIGS: SignatureItem[] = []

function formatBytes(bytes: number) {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function fileNameFromPath(path: string) {
    return path.split(/[\\/]/).pop() || path
}

/** Right-anchored filename next to page counter; expands cleanly leftward on hover if truncated. */
function StudioFileName({ text }: { text: string }) {
    const [hovered, setHovered] = useState(false)
    const [truncated, setTruncated] = useState(false)
    const textRef = useRef<HTMLSpanElement>(null)

    const onEnter = () => {
        if (textRef.current) {
            setTruncated(textRef.current.scrollWidth > textRef.current.clientWidth + 1)
        }
        setHovered(true)
    }

    const showExpanded = hovered && truncated

    return (
        <div
            className="relative max-w-[200px] h-7 flex items-center justify-end"
            onMouseEnter={onEnter}
            onMouseLeave={() => setHovered(false)}
        >
            <span
                ref={textRef}
                className={`block truncate text-xs font-medium text-neutral-300 transition-opacity duration-150 ${
                    showExpanded ? 'opacity-0' : 'opacity-100'
                }`}
            >
                {text}
            </span>
            <div
                className={`absolute right-0 top-0 h-full flex items-center z-40 whitespace-nowrap bg-[#101010] pl-3 transition-opacity duration-150 ${
                    showExpanded ? 'opacity-100' : 'opacity-0 pointer-events-none'
                }`}
            >
                <span className="text-xs font-medium text-neutral-100">{text}</span>
            </div>
        </div>
    )
}

/** Opens the PDF immediately so page 1 paints in milliseconds without waiting for text indexing. */
async function openPdfSource(path: string, sourceId: string): Promise<PdfSourceDoc> {
    const raw = await invoke<ArrayBuffer | number[]>('read_pdf_preview', { path })
    const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw)
    const loadingTask = pdfjsLib.getDocument({ data: bytes.slice() })
    const pdfjsDoc = await loadingTask.promise
    return {
        id: sourceId,
        path,
        name: fileNameFromPath(path),
        bytes,
        pdfjsDoc,
        loadingTask,
    }
}

/** Progressively extracts text bounding boxes in the background so UI stays 100% responsive. */
async function indexPdfTextProgressive(
    source: PdfSourceDoc,
    onBatch: (items: TextItemBox[]) => void,
    isCancelled: () => boolean,
) {
    const total = source.pdfjsDoc.numPages
    const batchSize = 4
    let batch: TextItemBox[] = []

    for (let p = 1; p <= total; p++) {
        if (isCancelled()) return
        try {
            const page = await source.pdfjsDoc.getPage(p)
            if (isCancelled()) return
            const viewport = page.getViewport({ scale: 1 })
            const content = await page.getTextContent()
            for (const item of content.items) {
                if (!('str' in item) || !item.str.trim()) continue
                const tx = pdfjsLib.Util.transform(viewport.transform, item.transform)
                const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(item.height) || 12
                const width = (item.width || 0) * viewport.scale
                const x = tx[4]
                const y = tx[5] - fontHeight
                if (viewport.width > 0 && viewport.height > 0 && width > 0) {
                    batch.push({
                        sourceId: source.id,
                        originalPage: p,
                        text: item.str,
                        x: Math.max(0, x / viewport.width),
                        y: Math.max(0, y / viewport.height),
                        w: Math.min(1, width / viewport.width),
                        h: Math.min(1, (fontHeight * 1.18) / viewport.height),
                    })
                }
            }
        } catch {
            // Skip unreadable page text without failing the document
        }

        if (p % batchSize === 0 || p === total) {
            if (batch.length > 0 && !isCancelled()) {
                onBatch(batch)
                batch = []
            }
            // Yield back to the compositor between batches
            await new Promise(resolve => setTimeout(resolve, 0))
        }
    }
}

const PageThumbnail = memo(function PageThumbnail({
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
    const cardRef = useRef<HTMLDivElement>(null)
    const canvasRef = useRef<HTMLCanvasElement>(null)
    const [visible, setVisible] = useState(displayIndex < 10)

    useEffect(() => {
        if (visible || !cardRef.current) return
        const observer = new IntersectionObserver(
            entries => {
                if (entries[0]?.isIntersecting) setVisible(true)
            },
            { rootMargin: '260px 0px' },
        )
        observer.observe(cardRef.current)
        return () => observer.disconnect()
    }, [visible])

    useEffect(() => {
        if (!visible) return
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
    }, [doc, pageItem.originalPage, pageItem.rotation, visible])

    return (
        <div
            ref={cardRef}
            data-page-idx={displayIndex}
            onClick={onSelect}
            onPointerDown={organizeMode ? onPointerDownReorder : undefined}
            className={`group relative flex flex-col items-center p-2 rounded-lg transition-colors duration-100 ${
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
})

const PdfPageCanvas = memo(function PdfPageCanvas({
    doc,
    pageItem,
    displayIndex,
    totalPages,
    zoom,
    mode,
    annotateTool,
    drawColor,
    pendingSignatureUrl,
    textNoteDraft,
    textNoteSize,
    solidPreview,
    textItems,
    matches,
    redactions,
    strokes,
    textNotes,
    signatures,
    watermark,
    pageNumbers,
    onAddMatchRedaction,
    onAddManualRedaction,
    onRemoveRedaction,
    onAddStroke,
    onAddTextNote,
    onRemoveTextNote,
    onPlaceSignature,
    onMoveSignature,
    onRemoveSignature,
    registerElement,
}: {
    doc: pdfjsLib.PDFDocumentProxy
    pageItem: PageItem
    displayIndex: number
    totalPages: number
    zoom: number
    mode: StudioMode
    annotateTool: AnnotateTool
    drawColor: string
    pendingSignatureUrl: string | null
    textNoteDraft: string
    textNoteSize: number
    solidPreview: boolean
    textItems: TextItemBox[]
    matches: SearchMatch[]
    redactions: RedactionBox[]
    strokes: StrokeItem[]
    textNotes: TextNoteItem[]
    signatures: SignatureItem[]
    watermark: WatermarkConfig
    pageNumbers: PageNumberConfig
    onAddMatchRedaction: (m: SearchMatch) => void
    onAddManualRedaction: (pageKey: string, box: { x: number; y: number; w: number; h: number }, label?: string) => void
    onRemoveRedaction: (id: string) => void
    onAddStroke: (stroke: StrokeItem) => void
    onAddTextNote: (note: TextNoteItem) => void
    onRemoveTextNote: (id: string) => void
    onPlaceSignature: (pageKey: string, x: number, y: number) => void
    onMoveSignature: (id: string, x: number, y: number, w?: number, h?: number) => void
    onRemoveSignature: (id: string) => void
    registerElement: (idx: number, el: HTMLDivElement | null) => void
}) {
    const wrapperRef = useRef<HTMLDivElement>(null)
    const canvasRef = useRef<HTMLCanvasElement>(null)
    const [dims, setDims] = useState<{ w: number; h: number }>({
        w: Math.round(612 * 1.25 * zoom),
        h: Math.round(792 * 1.25 * zoom),
    })
    const [visible, setVisible] = useState(displayIndex < 3)
    const [draftBox, setDraftBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
    const [draftStroke, setDraftStroke] = useState<{ x: number; y: number }[] | null>(null)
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
        if (e.button !== 0 || !wrapperRef.current) return
        if ((e.target as HTMLElement).closest('button, [data-sig-item]')) return

        const rect = wrapperRef.current.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
        const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))

        // ANNOTATE: Place signature
        if (mode === 'annotate' && annotateTool === 'sign' && pendingSignatureUrl) {
            e.preventDefault()
            onPlaceSignature(pageItem.key, Math.max(0, Math.min(0.75, nx - 0.12)), Math.max(0, Math.min(0.9, ny - 0.04)))
            return
        }

        // ANNOTATE: Place text note
        if (mode === 'annotate' && annotateTool === 'text') {
            e.preventDefault()
            const content = textNoteDraft.trim() || 'Note'
            onAddTextNote({
                id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                pageKey: pageItem.key,
                x: nx,
                y: ny,
                text: content,
                color: drawColor,
                fontSize: textNoteSize,
            })
            return
        }

        // ANNOTATE: Freehand Pen or Highlighter
        if (mode === 'annotate' && (annotateTool === 'pen' || annotateTool === 'highlight')) {
            e.preventDefault()
            const pointerId = e.pointerId
            const el = e.currentTarget
            try { el.setPointerCapture(pointerId) } catch { /* ignore */ }
            const pts: { x: number; y: number }[] = [{ x: nx, y: ny }]
            setDraftStroke(pts)

            const onMove = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return
                const px = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width))
                const py = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height))
                pts.push({ x: px, y: py })
                setDraftStroke(pts.slice())
            }
            const onUp = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return
                try { if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId) } catch { /* ignore */ }
                window.removeEventListener('pointermove', onMove)
                window.removeEventListener('pointerup', onUp)
                window.removeEventListener('pointercancel', onUp)
                setDraftStroke(null)
                if (pts.length >= 2) {
                    onAddStroke({
                        id: `stroke-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        pageKey: pageItem.key,
                        tool: annotateTool,
                        color: drawColor,
                        width: annotateTool === 'highlight' ? 0.022 : 0.0035,
                        points: pts,
                    })
                }
            }
            window.addEventListener('pointermove', onMove)
            window.addEventListener('pointerup', onUp)
            window.addEventListener('pointercancel', onUp)
            return
        }

        // REDACT: Click text or drag custom box
        if (mode !== 'redact') return
        e.preventDefault()

        const startClientX = e.clientX
        const startClientY = e.clientY
        const pointerId = e.pointerId
        const el = e.currentTarget
        const clickedText = hoveredTextIdx !== null ? textItems[hoveredTextIdx] : null
        try { el.setPointerCapture(pointerId) } catch { /* ignore */ }

        let dragged = false
        let latest = { x: nx, y: ny, w: 0, h: 0 }

        const onMove = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            if (!dragged && Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) < 4) return
            dragged = true
            setHoveredTextIdx(null)
            const curX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width))
            const curY = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height))
            latest = {
                x: Math.min(nx, curX),
                y: Math.min(ny, curY),
                w: Math.abs(curX - nx),
                h: Math.abs(curY - ny),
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
                onAddManualRedaction(pageItem.key, latest)
            } else if (!dragged && clickedText) {
                onAddManualRedaction(
                    pageItem.key,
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
    }, [
        mode,
        annotateTool,
        drawColor,
        pendingSignatureUrl,
        textNoteDraft,
        textNoteSize,
        pageItem.key,
        hoveredTextIdx,
        textItems,
        onAddManualRedaction,
        onAddStroke,
        onAddTextNote,
        onPlaceSignature,
    ])

    const startSignatureDrag = (sig: SignatureItem, resize: boolean, e: React.PointerEvent<HTMLElement>) => {
        if (e.button !== 0 || !wrapperRef.current) return
        e.preventDefault()
        e.stopPropagation()
        const rect = wrapperRef.current.getBoundingClientRect()
        const startX = e.clientX
        const startY = e.clientY
        const orig = { ...sig }
        const pointerId = e.pointerId

        const onMove = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            const dx = (ev.clientX - startX) / rect.width
            const dy = (ev.clientY - startY) / rect.height
            if (resize) {
                const nw = Math.max(0.08, Math.min(1 - orig.x, orig.w + dx))
                const aspect = orig.h / orig.w
                const nh = Math.max(0.03, Math.min(1 - orig.y, nw * aspect))
                onMoveSignature(sig.id, orig.x, orig.y, nw, nh)
            } else {
                onMoveSignature(
                    sig.id,
                    Math.max(0, Math.min(1 - orig.w, orig.x + dx)),
                    Math.max(0, Math.min(1 - orig.h, orig.y + dy)),
                )
            }
        }
        const onUp = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onUp)
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
    }

    const hoveredText = mode === 'redact' && hoveredTextIdx !== null ? textItems[hoveredTextIdx] : null
    const pageNumLabel = pageNumbers.enabled
        ? formatPageNumberLabel(pageNumbers.format, pageNumbers.startAt + displayIndex, totalPages)
        : null

    const pageNumPosClass =
        pageNumbers.position === 'bottom-left'
            ? 'bottom-3 left-5'
            : pageNumbers.position === 'bottom-right'
                ? 'bottom-3 right-5'
                : pageNumbers.position === 'top-center'
                    ? 'top-3 left-1/2 -translate-x-1/2'
                    : pageNumbers.position === 'top-right'
                        ? 'top-3 right-5'
                        : 'bottom-3 left-1/2 -translate-x-1/2'

    const cursorClass =
        mode === 'redact'
            ? hoveredText
                ? 'cursor-text'
                : 'cursor-crosshair'
            : mode === 'annotate'
                ? annotateTool === 'text'
                    ? 'cursor-text'
                    : annotateTool === 'pen' || annotateTool === 'highlight' || (annotateTool === 'sign' && pendingSignatureUrl)
                        ? 'cursor-crosshair'
                        : ''
                : ''

    return (
        <div
            ref={wrapperRef}
            data-canvas-page={displayIndex}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMoveHover}
            onPointerLeave={() => setHoveredTextIdx(null)}
            style={{ width: dims.w, height: dims.h }}
            className={`relative bg-white shadow-[0_20px_60px_rgba(0,0,0,0.85)] rounded-sm shrink-0 overflow-hidden ${cursorClass}`}
        >
            <canvas ref={canvasRef} className="block" />

            {/* Freehand Pen & Highlighter SVG Layer */}
            {(strokes.length > 0 || draftStroke) && (
                <svg
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                >
                    {strokes.map(s => (
                        <polyline
                            key={s.id}
                            fill="none"
                            stroke={s.color}
                            strokeWidth={s.width * 1000}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeOpacity={s.tool === 'highlight' ? 0.35 : 0.95}
                            points={s.points.map(p => `${p.x * 1000},${p.y * 1000}`).join(' ')}
                        />
                    ))}
                    {draftStroke && draftStroke.length >= 2 && (
                        <polyline
                            fill="none"
                            stroke={drawColor}
                            strokeWidth={(annotateTool === 'highlight' ? 0.022 : 0.0035) * 1000}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeOpacity={annotateTool === 'highlight' ? 0.35 : 0.95}
                            points={draftStroke.map(p => `${p.x * 1000},${p.y * 1000}`).join(' ')}
                        />
                    )}
                </svg>
            )}

            {/* Text Notes Layer */}
            {textNotes.map(note => (
                <div
                    key={note.id}
                    style={{
                        left: `${note.x * 100}%`,
                        top: `${note.y * 100}%`,
                        color: note.color,
                        fontSize: `${note.fontSize * 1.25 * zoom}px`,
                    }}
                    className="group absolute font-sans font-semibold leading-none whitespace-nowrap"
                >
                    <span>{note.text}</span>
                    <button
                        type="button"
                        onClick={e => { e.stopPropagation(); onRemoveTextNote(note.id) }}
                        title="Remove text"
                        className="opacity-0 group-hover:opacity-100 absolute -top-3 -right-4 w-4 h-4 rounded-full bg-red-600 text-white flex items-center justify-center shadow"
                    >
                        <X size={10} />
                    </button>
                </div>
            ))}

            {/* Signatures Layer */}
            {signatures.map(sig => (
                <div
                    key={sig.id}
                    data-sig-item="true"
                    onPointerDown={e => startSignatureDrag(sig, false, e)}
                    style={{
                        left: `${sig.x * 100}%`,
                        top: `${sig.y * 100}%`,
                        width: `${sig.w * 100}%`,
                        height: `${sig.h * 100}%`,
                    }}
                    className="group absolute cursor-move hover:ring-1 hover:ring-blue-400 rounded-sm"
                >
                    <img src={sig.dataUrl} alt="Signature" draggable={false} className="w-full h-full object-contain pointer-events-none" />
                    <button
                        type="button"
                        onClick={e => { e.stopPropagation(); onRemoveSignature(sig.id) }}
                        title="Remove signature"
                        className="opacity-0 group-hover:opacity-100 absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow"
                    >
                        <X size={11} />
                    </button>
                    <div
                        onPointerDown={e => startSignatureDrag(sig, true, e)}
                        title="Drag to resize"
                        className="opacity-0 group-hover:opacity-100 absolute -bottom-1 -right-1 w-3 h-3 rounded-sm bg-blue-500 cursor-nwse-resize"
                    />
                </div>
            ))}

            {/* Watermark Preview */}
            {watermark.enabled && watermark.text.trim() && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none overflow-hidden">
                    <span
                        style={{
                            color: watermark.color,
                            opacity: watermark.opacity,
                            fontSize: `${watermark.fontSize * 1.25 * zoom}px`,
                            transform: `rotate(${watermark.angle}deg)`,
                        }}
                        className="font-sans font-bold tracking-wider whitespace-nowrap select-none"
                    >
                        {watermark.text}
                    </span>
                </div>
            )}

            {/* Page Number Preview */}
            {pageNumLabel && (
                <div
                    style={{ fontSize: `${11 * 1.25 * zoom}px` }}
                    className={`absolute ${pageNumPosClass} font-sans font-medium text-neutral-700 pointer-events-none select-none`}
                >
                    {pageNumLabel}
                </div>
            )}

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

            {/* Search match highlights */}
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

            {/* Live draft redaction box */}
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
})

export default function PdfStudio({
    path,
    onBack,
}: {
    path: string
    onBack: () => void
}) {
    const [sources, setSources] = useState<Map<string, PdfSourceDoc>>(new Map())
    const sourcesRef = useRef<Map<string, PdfSourceDoc>>(new Map())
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

    // Organize state
    const [pageScope, setPageScope] = useState<PageScope>('current')
    const [customPagesInput, setCustomPagesInput] = useState('')
    const [confirmRevert, setConfirmRevert] = useState(false)
    const [mergingPdf, setMergingPdf] = useState(false)

    // Annotate & Sign state
    const [annotateTool, setAnnotateTool] = useState<AnnotateTool>('pen')
    const [drawColor, setDrawColor] = useState('#111111')
    const [strokes, setStrokes] = useState<StrokeItem[]>([])
    const [textNotes, setTextNotes] = useState<TextNoteItem[]>([])
    const [textNoteDraft, setTextNoteDraft] = useState('')
    const [textNoteSize, setTextNoteSize] = useState(14)
    const [signatures, setSignatures] = useState<SignatureItem[]>([])
    const [pendingSignatureUrl, setPendingSignatureUrl] = useState<string | null>(null)
    const [showSignatureModal, setShowSignatureModal] = useState(false)
    const [watermark, setWatermark] = useState<WatermarkConfig>({
        enabled: false,
        text: 'CONFIDENTIAL',
        opacity: 0.18,
        fontSize: 48,
        angle: -35,
        color: '#888888',
    })
    const [pageNumbers, setPageNumbers] = useState<PageNumberConfig>({
        enabled: false,
        position: 'bottom-center',
        format: 'n-of-total',
        startAt: 1,
    })

    // Protect & Optimize state
    const [protect, setProtect] = useState<ProtectConfig>({
        userPassword: '',
        ownerPassword: '',
        compressLevel: 'none',
        stripMetadata: false,
        flattenAll: false,
    })
    const [unlockPassword, setUnlockPassword] = useState('')
    const [unlockBusy, setUnlockBusy] = useState(false)

    // Export status
    const [exporting, setExporting] = useState(false)
    const [exportNotice, setExportNotice] = useState<{ type: 'ok' | 'err'; message: string; path?: string } | null>(null)

    // DOM refs & drag-reorder ghost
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

    const primarySource = sources.get('primary') ?? null

    // Load initial PDF source
    useEffect(() => {
        let cancelled = false
        setLoading(true)
        setLoadError(null)
        setPages([])
        setTextIndex([])
        setRedactions([])
        setStrokes([])
        setTextNotes([])
        setSignatures([])
        setActiveIndex(0)
        setExportNotice(null)

        const run = async () => {
            const source = await openPdfSource(path, 'primary')
            if (cancelled) {
                void source.loadingTask.destroy()
                return
            }
            const nextMap = new Map<string, PdfSourceDoc>([['primary', source]])
            sourcesRef.current = nextMap
            setSources(nextMap)
            setPages(
                Array.from({ length: source.pdfjsDoc.numPages }, (_, i) => ({
                    key: `primary-${i + 1}`,
                    sourceId: 'primary',
                    originalPage: i + 1,
                    rotation: 0,
                })),
            )
            // Unblock first paint immediately — index text in the background
            setLoading(false)
            void indexPdfTextProgressive(
                source,
                batch => setTextIndex(prev => [...prev, ...batch]),
                () => cancelled,
            )
        }

        void run().catch(err => {
            if (!cancelled) {
                setLoadError(err instanceof Error ? err.message : String(err))
                setLoading(false)
            }
        })

        return () => {
            cancelled = true
            sourcesRef.current.forEach(s => { void s.loadingTask.destroy() })
            sourcesRef.current = new Map()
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
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, [])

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

    // Live search matches mapped onto current page keys
    const searchMatches = useMemo<SearchMatch[]>(() => {
        const patternObj = activePattern ? PRIVACY_PATTERNS.find(p => p.id === activePattern) : null
        const q = searchQuery.trim().toLowerCase()
        if (!patternObj && !q) return []

        const matches: SearchMatch[] = []
        pages.forEach((pageItem, displayIdx) => {
            const items = textIndex.filter(
                t => t.sourceId === pageItem.sourceId && t.originalPage === pageItem.originalPage,
            )
            items.forEach((item, idx) => {
                const hit = patternObj
                    ? patternObj.regex.test(item.text)
                    : item.text.toLowerCase().includes(q)
                if (hit) {
                    matches.push({
                        id: `match-${pageItem.key}-${idx}`,
                        pageKey: pageItem.key,
                        displayPage: displayIdx + 1,
                        text: item.text.trim(),
                        x: item.x,
                        y: item.y,
                        w: item.w,
                        h: item.h,
                    })
                }
            })
        })
        return matches
    }, [pages, textIndex, searchQuery, activePattern])

    const addRedactionFromMatch = useCallback((m: SearchMatch) => {
        setRedactions(prev => {
            if (prev.some(r => r.id === m.id)) return prev
            return [
                ...prev,
                {
                    id: m.id,
                    pageKey: m.pageKey,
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
                    pageKey: m.pageKey,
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

    const addManualRedaction = useCallback(
        (pageKey: string, box: { x: number; y: number; w: number; h: number }, label?: string) => {
            setRedactions(prev => [
                ...prev,
                {
                    id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    pageKey,
                    ...box,
                    label: label || 'Manual redaction',
                },
            ])
        },
        [],
    )

    const removeRedaction = useCallback((id: string) => {
        setRedactions(prev => prev.filter(r => r.id !== id))
    }, [])

    // Annotate handlers
    const addStroke = useCallback((stroke: StrokeItem) => {
        setStrokes(prev => [...prev, stroke])
    }, [])

    const addTextNote = useCallback((note: TextNoteItem) => {
        setTextNotes(prev => [...prev, note])
    }, [])

    const removeTextNote = useCallback((id: string) => {
        setTextNotes(prev => prev.filter(n => n.id !== id))
    }, [])

    const placeSignature = useCallback((pageKey: string, x: number, y: number) => {
        if (!pendingSignatureUrl) return
        setSignatures(prev => [
            ...prev,
            {
                id: `sig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                pageKey,
                x,
                y,
                w: 0.24,
                h: 0.08,
                dataUrl: pendingSignatureUrl,
            },
        ])
    }, [pendingSignatureUrl])

    const moveSignature = useCallback((id: string, x: number, y: number, w?: number, h?: number) => {
        setSignatures(prev =>
            prev.map(s => (s.id === id ? { ...s, x, y, w: w ?? s.w, h: h ?? s.h } : s)),
        )
    }, [])

    const removeSignature = useCallback((id: string) => {
        setSignatures(prev => prev.filter(s => s.id !== id))
    }, [])

    // Organize handlers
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
        if (!primarySource) return
        setPages(
            Array.from({ length: primarySource.pdfjsDoc.numPages }, (_, i) => ({
                key: `primary-${i + 1}`,
                sourceId: 'primary',
                originalPage: i + 1,
                rotation: 0,
            })),
        )
        setActiveIndex(0)
        setConfirmRevert(false)
    }

    const handleMergePdf = async () => {
        if (mergingPdf) return
        setMergingPdf(true)
        try {
            const picked = await open({
                multiple: true,
                filters: [{ name: 'PDF', extensions: ['pdf'] }],
            })
            if (!picked) return
            const paths = Array.isArray(picked) ? picked : [picked]
            const nextMap = new Map(sourcesRef.current)
            const appendedPages: PageItem[] = []

            for (const p of paths) {
                const sid = `src-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
                const source = await openPdfSource(p, sid)
                nextMap.set(sid, source)
                for (let i = 1; i <= source.pdfjsDoc.numPages; i++) {
                    appendedPages.push({
                        key: `${sid}-${i}`,
                        sourceId: sid,
                        originalPage: i,
                        rotation: 0,
                    })
                }
                void indexPdfTextProgressive(
                    source,
                    batch => setTextIndex(prev => [...prev, ...batch]),
                    () => !sourcesRef.current.has(sid),
                )
            }

            sourcesRef.current = nextMap
            setSources(nextMap)
            setPages(prev => [...prev, ...appendedPages])
        } catch (err) {
            setExportNotice({ type: 'err', message: String(err) })
        } finally {
            setMergingPdf(false)
        }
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
                if (targetSet.has(i)) {
                    next.push({
                        ...p,
                        key: `${p.sourceId}-${p.originalPage}-dup-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                    })
                }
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

    // Apple-style drag-to-reorder in left rail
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
                if (clientY < rect.top + rect.height / 2) return i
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

    // Real local export (full document or selected pages only)
    const handleExport = async (onlyIndices?: number[]) => {
        if (!primarySource || exporting) return
        setExportNotice(null)
        setExporting(true)
        try {
            const stem = primarySource.name.replace(/\.pdf$/i, '')
            const suffix = onlyIndices
                ? '-extracted'
                : redactions.length > 0
                    ? '-redacted'
                    : protect.userPassword
                        ? '-protected'
                        : protect.compressLevel !== 'none'
                            ? '-compressed'
                            : '-edited'
            const destination = await save({
                defaultPath: `${stem}${suffix}.pdf`,
                filters: [{ name: 'PDF', extensions: ['pdf'] }],
            })
            if (!destination) return

            const pdfBytes = await buildExportedPdf({
                sources: sourcesRef.current,
                pages,
                redactions,
                strokes,
                textNotes,
                signatures,
                watermark,
                pageNumbers,
                stripMetadata: protect.stripMetadata,
                flattenAll: protect.flattenAll,
                onlyIndices,
            })

            const sourcePaths = Array.from(sourcesRef.current.values()).map(s => s.path)
            const res = await invoke<{ path: string; size_bytes: number }>('save_pdf_studio', {
                destination,
                sourcePaths,
                bytes: Array.from(pdfBytes),
                userPassword: protect.userPassword || null,
                ownerPassword: protect.ownerPassword || null,
                compressLevel: protect.compressLevel === 'none' ? null : protect.compressLevel,
            })
            setExportNotice({
                type: 'ok',
                message: `Saved (${formatBytes(res.size_bytes)})`,
                path: res.path,
            })
        } catch (err) {
            setExportNotice({ type: 'err', message: String(err) })
        } finally {
            setExporting(false)
        }
    }

    const handleUnlockPdf = async () => {
        if (!primarySource || unlockBusy) return
        setExportNotice(null)
        setUnlockBusy(true)
        try {
            const stem = primarySource.name.replace(/\.pdf$/i, '')
            const destination = await save({
                defaultPath: `${stem}-unlocked.pdf`,
                filters: [{ name: 'PDF', extensions: ['pdf'] }],
            })
            if (!destination) return
            const res = await invoke<{ path: string; size_bytes: number }>('unlock_pdf_file', {
                path: primarySource.path,
                password: unlockPassword,
                destination,
            })
            setExportNotice({
                type: 'ok',
                message: `Unlocked (${formatBytes(res.size_bytes)})`,
                path: res.path,
            })
            setUnlockPassword('')
        } catch (err) {
            setExportNotice({ type: 'err', message: String(err) })
        } finally {
            setUnlockBusy(false)
        }
    }

    const redactionCountByKey = useMemo(() => {
        const map = new Map<string, number>()
        for (const r of redactions) {
            map.set(r.pageKey, (map.get(r.pageKey) || 0) + 1)
        }
        return map
    }, [redactions])

    // Pre-grouped maps so React.memo skips re-rendering untouched pages
    const textBySourcePage = useMemo(() => {
        const map = new Map<string, TextItemBox[]>()
        for (const item of textIndex) {
            const k = `${item.sourceId}:${item.originalPage}`
            const arr = map.get(k)
            if (arr) arr.push(item)
            else map.set(k, [item])
        }
        return map
    }, [textIndex])

    const matchesByPageKey = useMemo(() => {
        const map = new Map<string, SearchMatch[]>()
        for (const m of searchMatches) {
            const arr = map.get(m.pageKey)
            if (arr) arr.push(m)
            else map.set(m.pageKey, [m])
        }
        return map
    }, [searchMatches])

    const redactionsByPageKey = useMemo(() => {
        const map = new Map<string, RedactionBox[]>()
        for (const r of redactions) {
            const arr = map.get(r.pageKey)
            if (arr) arr.push(r)
            else map.set(r.pageKey, [r])
        }
        return map
    }, [redactions])

    const strokesByPageKey = useMemo(() => {
        const map = new Map<string, StrokeItem[]>()
        for (const s of strokes) {
            const arr = map.get(s.pageKey)
            if (arr) arr.push(s)
            else map.set(s.pageKey, [s])
        }
        return map
    }, [strokes])

    const notesByPageKey = useMemo(() => {
        const map = new Map<string, TextNoteItem[]>()
        for (const n of textNotes) {
            const arr = map.get(n.pageKey)
            if (arr) arr.push(n)
            else map.set(n.pageKey, [n])
        }
        return map
    }, [textNotes])

    const sigsByPageKey = useMemo(() => {
        const map = new Map<string, SignatureItem[]>()
        for (const s of signatures) {
            const arr = map.get(s.pageKey)
            if (arr) arr.push(s)
            else map.set(s.pageKey, [s])
        }
        return map
    }, [signatures])

    const organizeModified =
        primarySource !== null &&
        (pages.length !== primarySource.pdfjsDoc.numPages ||
            pages.some((p, i) => p.sourceId !== 'primary' || p.originalPage !== i + 1 || p.rotation !== 0))

    return (
        <div className="flex-1 min-h-0 flex flex-col bg-[#080808] text-neutral-200 overflow-hidden select-none">
            {/* Studio Top Bar */}
            <div className="h-11 shrink-0 bg-[#101010] px-3 flex items-center justify-between gap-4">
                {/* Left: Back + Mode Tabs */}
                <div className="flex items-center gap-2.5 min-w-0">
                    <button
                        type="button"
                        onClick={onBack}
                        className="h-7 px-2.5 rounded bg-[#181818] hover:bg-[#242424] active:scale-[0.97] text-neutral-300 hover:text-white text-xs flex items-center gap-1.5 shrink-0 transition-transform duration-100"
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
                                    className={`relative h-7 px-3 rounded text-xs flex items-center gap-1.5 transition-colors duration-100 ${
                                        active
                                            ? 'text-white font-medium'
                                            : 'text-neutral-400 hover:text-neutral-200'
                                    }`}
                                >
                                    {active && (
                                        <motion.span
                                            layoutId="pdf-studio-mode-pill"
                                            transition={{ type: 'spring', stiffness: 520, damping: 38, mass: 0.7 }}
                                            className="absolute inset-0 rounded bg-[#262626]"
                                        />
                                    )}
                                    <Icon size={13} className="relative z-10" />
                                    <span className="relative z-10">{tab.label}</span>
                                </button>
                            )
                        })}
                    </div>
                </div>

                {/* Right: Status Toast + File Name + Page Counter + Zoom + Export */}
                <div className="flex items-center gap-2.5 shrink-0">
                    <AnimatePresence>
                        {exportNotice && (
                            <motion.div
                                initial={{ opacity: 0, x: 8, scale: 0.96 }}
                                animate={{ opacity: 1, x: 0, scale: 1 }}
                                exit={{ opacity: 0, x: 8, scale: 0.96 }}
                                transition={{ duration: 0.14 }}
                                className={`flex items-center gap-2 px-2.5 py-1 rounded text-[11px] ${
                                    exportNotice.type === 'ok'
                                        ? 'bg-emerald-500/15 text-emerald-300'
                                        : 'bg-red-500/15 text-red-300'
                                }`}
                            >
                                {exportNotice.type === 'ok' && <Check size={12} />}
                                <span className="max-w-[180px] truncate">{exportNotice.message}</span>
                                {exportNotice.path && (
                                    <button
                                        type="button"
                                        onClick={() => window.electron.send('toMain', { type: 'openFile', path: exportNotice.path! })}
                                        className="underline text-emerald-200 hover:text-white"
                                    >
                                        Show
                                    </button>
                                )}
                                <button type="button" onClick={() => setExportNotice(null)} className="opacity-70 hover:opacity-100">
                                    <X size={11} />
                                </button>
                            </motion.div>
                        )}
                    </AnimatePresence>

                    {primarySource && (
                        <>
                            <StudioFileName text={primarySource.name} />
                            <span className="text-[11px] font-mono text-neutral-500 tabular-nums shrink-0">
                                {activeIndex + 1} / {pages.length}
                            </span>
                        </>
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
                        onClick={() => void handleExport()}
                        disabled={!primarySource || exporting}
                        className="h-7 px-3 rounded bg-blue-600 hover:bg-blue-500 disabled:bg-[#1a1a1a] disabled:text-neutral-500 text-white text-xs font-medium flex items-center gap-1.5 transition-none"
                    >
                        {exporting ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                        <span>{exporting ? 'Exporting…' : 'Export PDF'}</span>
                    </button>
                </div>
            </div>

            {/* 3-Pane Body */}
            <div className="flex-1 min-h-0 flex overflow-hidden">
                {/* Left Pane: Page Thumbnails */}
                <aside ref={railRef} className="w-44 shrink-0 bg-[#0c0c0c] overflow-y-auto custom-scrollbar p-3 space-y-2.5">
                    {pages.map((pageItem, idx) => {
                        const src = sources.get(pageItem.sourceId)
                        if (!src) return null
                        const dropIndicator =
                            dragReorder && dragReorder.from !== dragReorder.over && dragReorder.over === idx
                                ? dragReorder.from > dragReorder.over
                                    ? 'before'
                                    : 'after'
                                : null
                        return (
                            <PageThumbnail
                                key={pageItem.key}
                                doc={src.pdfjsDoc}
                                pageItem={pageItem}
                                displayIndex={idx}
                                isActive={idx === activeIndex}
                                isDragging={dragReorder?.from === idx}
                                dropIndicator={dropIndicator}
                                redactionCount={redactionCountByKey.get(pageItem.key) || 0}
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
                        pages.map((pageItem, idx) => {
                            const src = sources.get(pageItem.sourceId)
                            if (!src) return null
                            return (
                                <PdfPageCanvas
                                    key={pageItem.key}
                                    doc={src.pdfjsDoc}
                                    pageItem={pageItem}
                                    displayIndex={idx}
                                    totalPages={pages.length}
                                    zoom={zoom}
                                    mode={mode}
                                    annotateTool={annotateTool}
                                    drawColor={drawColor}
                                    pendingSignatureUrl={pendingSignatureUrl}
                                    textNoteDraft={textNoteDraft}
                                    textNoteSize={textNoteSize}
                                    solidPreview={solidPreview}
                                    textItems={textBySourcePage.get(`${pageItem.sourceId}:${pageItem.originalPage}`) ?? EMPTY_TEXT}
                                    matches={matchesByPageKey.get(pageItem.key) ?? EMPTY_MATCHES}
                                    redactions={redactionsByPageKey.get(pageItem.key) ?? EMPTY_REDACTIONS}
                                    strokes={strokesByPageKey.get(pageItem.key) ?? EMPTY_STROKES}
                                    textNotes={notesByPageKey.get(pageItem.key) ?? EMPTY_NOTES}
                                    signatures={sigsByPageKey.get(pageItem.key) ?? EMPTY_SIGS}
                                    watermark={watermark}
                                    pageNumbers={pageNumbers}
                                    onAddMatchRedaction={addRedactionFromMatch}
                                    onAddManualRedaction={addManualRedaction}
                                    onRemoveRedaction={removeRedaction}
                                    onAddStroke={addStroke}
                                    onAddTextNote={addTextNote}
                                    onRemoveTextNote={removeTextNote}
                                    onPlaceSignature={placeSignature}
                                    onMoveSignature={moveSignature}
                                    onRemoveSignature={removeSignature}
                                    registerElement={registerPageElement}
                                />
                            )
                        })
                    )}
                </main>

                {/* Right Pane: Contextual Tool Inspector */}
                <aside className="w-72 shrink-0 bg-[#0e0e0e] overflow-y-auto custom-scrollbar p-4 flex flex-col">
                    <AnimatePresence mode="wait" initial={false}>
                        <motion.div
                            key={mode}
                            initial={{ opacity: 0, y: 5 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -4 }}
                            transition={{ duration: 0.13, ease: [0.22, 1, 0.36, 1] }}
                            className="flex flex-col gap-4 flex-1"
                        >
                    {/* REDACT INSPECTOR */}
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
                                                            const targetIdx = pages.findIndex(p => p.key === m.pageKey)
                                                            if (targetIdx >= 0) scrollToPage(targetIdx)
                                                            addRedactionFromMatch(m)
                                                        }}
                                                        className="w-full text-left px-2.5 py-1.5 rounded bg-[#141414] hover:bg-[#1c1c1c] flex items-center justify-between gap-2 text-[11px]"
                                                    >
                                                        <span className="truncate text-neutral-300 font-mono">{m.text}</span>
                                                        <span className={`shrink-0 text-[10px] font-mono ${applied ? 'text-red-400' : 'text-neutral-500'}`}>
                                                            {applied ? 'Marked' : `p.${m.displayPage}`}
                                                        </span>
                                                    </button>
                                                )
                                            })
                                        )}
                                    </div>
                                </div>
                            )}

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

                            <div className="space-y-2 flex-1 min-h-0 flex flex-col">
                                <div className="flex items-center justify-between text-[11px]">
                                    <span className="text-neutral-400">Marked ({redactions.length})</span>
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
                                        redactions.map(r => {
                                            const pIdx = pages.findIndex(p => p.key === r.pageKey)
                                            return (
                                                <div
                                                    key={r.id}
                                                    className="px-2.5 py-1.5 rounded bg-[#141414] flex items-center justify-between gap-2 text-[11px]"
                                                >
                                                    <button
                                                        type="button"
                                                        onClick={() => { if (pIdx >= 0) scrollToPage(pIdx) }}
                                                        className="truncate text-left text-neutral-300 font-mono flex-1"
                                                    >
                                                        p.{pIdx >= 0 ? pIdx + 1 : '?'} · {r.label || 'Box'}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => removeRedaction(r.id)}
                                                        className="text-neutral-500 hover:text-red-400 shrink-0"
                                                    >
                                                        <X size={12} />
                                                    </button>
                                                </div>
                                            )
                                        })
                                    )}
                                </div>
                            </div>

                            <p className="text-[10px] text-neutral-500 leading-relaxed">
                                Export burns redactions into flattened pages so underlying text is permanently destroyed.
                            </p>
                        </>
                    )}

                    {/* ORGANIZE INSPECTOR */}
                    {mode === 'organize' && activePage && (
                        <div className="flex flex-col gap-3.5 flex-1">
                            {/* Revert to Original */}
                            <div>
                                {!confirmRevert ? (
                                    <button
                                        type="button"
                                        onClick={() => setConfirmRevert(true)}
                                        disabled={!organizeModified}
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

                            {/* Unified Print-Style Page Actions */}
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

                                <button
                                    type="button"
                                    onClick={() => void handleExport(pageSelection.indices)}
                                    disabled={pageSelection.indices.length === 0 || exporting}
                                    className="w-full py-1.5 px-2.5 rounded bg-[#1c1c1c] hover:bg-[#262626] disabled:opacity-35 text-[11px] text-neutral-200 flex items-center justify-center gap-1.5 transition-none"
                                >
                                    <Download size={12} />
                                    <span>Extract {pageSelection.indices.length} {pageSelection.indices.length === 1 ? 'page' : 'pages'} to PDF</span>
                                </button>
                            </div>

                            {/* Merge & Reverse */}
                            <div className="space-y-2">
                                <button
                                    type="button"
                                    onClick={() => void handleMergePdf()}
                                    disabled={mergingPdf}
                                    className="w-full py-2 px-3 rounded-lg bg-[#141414] hover:bg-[#1c1c1c] text-xs text-neutral-200 flex items-center justify-center gap-2 transition-none"
                                >
                                    {mergingPdf ? <Loader2 size={13} className="animate-spin" /> : <FilePlus2 size={13} />}
                                    <span>Merge another PDF…</span>
                                </button>

                                {pages.length > 1 && (
                                    <button
                                        type="button"
                                        onClick={reversePages}
                                        className="w-full py-2 px-3 rounded-lg bg-[#141414] hover:bg-[#1c1c1c] text-xs text-neutral-300 hover:text-white transition-none"
                                    >
                                        Reverse page order
                                    </button>
                                )}
                            </div>
                        </div>
                    )}

                    {/* ANNOTATE & SIGN INSPECTOR */}
                    {mode === 'annotate' && (
                        <div className="space-y-4">
                            {/* Drawing / Text / Sign Tool Picker */}
                            <div className="bg-[#141414] rounded-lg p-3.5 space-y-3">
                                <div className="text-[11px] font-medium text-neutral-400">Tools</div>
                                <div className="grid grid-cols-4 gap-1.5">
                                    {(
                                        [
                                            { id: 'pen', label: 'Pen', icon: PenTool },
                                            { id: 'highlight', label: 'Mark', icon: Highlighter },
                                            { id: 'text', label: 'Text', icon: Type },
                                            { id: 'sign', label: 'Sign', icon: Signature },
                                        ] as const
                                    ).map(t => {
                                        const Icon = t.icon
                                        return (
                                            <button
                                                key={t.id}
                                                type="button"
                                                onClick={() => {
                                                    setAnnotateTool(t.id)
                                                    if (t.id === 'highlight' && !HIGHLIGHT_COLORS.includes(drawColor)) {
                                                        setDrawColor(HIGHLIGHT_COLORS[0])
                                                    } else if ((t.id === 'pen' || t.id === 'text') && !PEN_COLORS.includes(drawColor)) {
                                                        setDrawColor(PEN_COLORS[0])
                                                    }
                                                    if (t.id === 'sign' && !pendingSignatureUrl) {
                                                        setShowSignatureModal(true)
                                                    }
                                                }}
                                                className={`py-2 rounded flex flex-col items-center gap-1 text-[10px] transition-none ${
                                                    annotateTool === t.id
                                                        ? 'bg-[#2a2a2a] text-white font-medium'
                                                        : 'bg-[#1c1c1c] hover:bg-[#242424] text-neutral-400'
                                                }`}
                                            >
                                                <Icon size={14} />
                                                <span>{t.label}</span>
                                            </button>
                                        )
                                    })}
                                </div>

                                {(annotateTool === 'pen' || annotateTool === 'highlight' || annotateTool === 'text') && (
                                    <div className="flex items-center justify-between pt-1">
                                        <span className="text-[11px] text-neutral-400">Color</span>
                                        <div className="flex items-center gap-1.5">
                                            {(annotateTool === 'highlight' ? HIGHLIGHT_COLORS : PEN_COLORS).map(c => (
                                                <button
                                                    key={c}
                                                    type="button"
                                                    onClick={() => setDrawColor(c)}
                                                    style={{ backgroundColor: c }}
                                                    className={`w-5 h-5 rounded-full ${
                                                        drawColor === c ? 'ring-2 ring-white ring-offset-2 ring-offset-[#141414]' : ''
                                                    }`}
                                                />
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {annotateTool === 'text' && (
                                    <div className="space-y-2 pt-1">
                                        <input
                                            type="text"
                                            value={textNoteDraft}
                                            onChange={e => setTextNoteDraft(e.target.value)}
                                            placeholder="Type text, then click on page…"
                                            className="w-full bg-[#1b1b1b] focus:bg-[#222] rounded-md px-2.5 py-1.5 text-xs text-white placeholder-neutral-500 focus:outline-none select-text"
                                        />
                                        <div className="flex items-center justify-between text-[11px] text-neutral-400">
                                            <span>Size ({textNoteSize}pt)</span>
                                            <input
                                                type="range"
                                                min={10}
                                                max={32}
                                                value={textNoteSize}
                                                onChange={e => setTextNoteSize(Number(e.target.value))}
                                                className="w-28 accent-blue-400"
                                            />
                                        </div>
                                    </div>
                                )}

                                {annotateTool === 'sign' && (
                                    <div className="space-y-2 pt-1">
                                        {pendingSignatureUrl && (
                                            <div className="h-14 rounded bg-white p-1.5 flex items-center justify-center">
                                                <img src={pendingSignatureUrl} alt="Active signature" className="max-h-full max-w-full object-contain" />
                                            </div>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => setShowSignatureModal(true)}
                                            className="w-full py-1.5 px-2.5 rounded bg-[#1c1c1c] hover:bg-[#262626] text-[11px] text-neutral-200"
                                        >
                                            {pendingSignatureUrl ? 'Change signature…' : 'Create signature…'}
                                        </button>
                                        {pendingSignatureUrl && (
                                            <p className="text-[10px] text-neutral-500">Click anywhere on a page to place, then drag to move or resize.</p>
                                        )}
                                    </div>
                                )}

                                {(strokes.length > 0 || textNotes.length > 0 || signatures.length > 0) && (
                                    <div className="flex items-center gap-2 pt-1">
                                        {strokes.length > 0 && (
                                            <button
                                                type="button"
                                                onClick={() => setStrokes(prev => prev.slice(0, -1))}
                                                className="flex-1 py-1.5 rounded bg-[#1c1c1c] hover:bg-[#262626] text-[11px] text-neutral-300"
                                            >
                                                Undo stroke
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => { setStrokes([]); setTextNotes([]); setSignatures([]) }}
                                            className="flex-1 py-1.5 rounded bg-[#1c1c1c] hover:bg-red-500/20 text-[11px] text-neutral-400 hover:text-red-400"
                                        >
                                            Clear all
                                        </button>
                                    </div>
                                )}
                            </div>

                            {/* Watermark Card */}
                            <div className="bg-[#141414] rounded-lg p-3.5 space-y-2.5">
                                <div className="flex items-center justify-between">
                                    <span className="text-xs font-medium text-neutral-200">Watermark</span>
                                    <button
                                        type="button"
                                        onClick={() => setWatermark(w => ({ ...w, enabled: !w.enabled }))}
                                        className={`w-9 h-5 rounded-full relative ${watermark.enabled ? 'bg-blue-600' : 'bg-[#242424]'}`}
                                    >
                                        <span
                                            className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform duration-150 ${
                                                watermark.enabled ? 'translate-x-4' : 'translate-x-0'
                                            }`}
                                        />
                                    </button>
                                </div>
                                {watermark.enabled && (
                                    <div className="space-y-2 pt-1">
                                        <input
                                            type="text"
                                            value={watermark.text}
                                            onChange={e => setWatermark(w => ({ ...w, text: e.target.value }))}
                                            placeholder="Watermark text…"
                                            className="w-full bg-[#1b1b1b] rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none select-text"
                                        />
                                        <div className="flex items-center justify-between text-[11px] text-neutral-400">
                                            <span>Opacity ({Math.round(watermark.opacity * 100)}%)</span>
                                            <input
                                                type="range"
                                                min={0.05}
                                                max={0.6}
                                                step={0.05}
                                                value={watermark.opacity}
                                                onChange={e => setWatermark(w => ({ ...w, opacity: Number(e.target.value) }))}
                                                className="w-28 accent-blue-400"
                                            />
                                        </div>
                                        <div className="flex items-center justify-between text-[11px] text-neutral-400">
                                            <span>Angle ({watermark.angle}°)</span>
                                            <input
                                                type="range"
                                                min={-60}
                                                max={60}
                                                step={5}
                                                value={watermark.angle}
                                                onChange={e => setWatermark(w => ({ ...w, angle: Number(e.target.value) }))}
                                                className="w-28 accent-blue-400"
                                            />
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Page Numbers Card */}
                            <div className="bg-[#141414] rounded-lg p-3.5 space-y-2.5">
                                <div className="flex items-center justify-between">
                                    <span className="text-xs font-medium text-neutral-200">Page numbers</span>
                                    <button
                                        type="button"
                                        onClick={() => setPageNumbers(p => ({ ...p, enabled: !p.enabled }))}
                                        className={`w-9 h-5 rounded-full relative ${pageNumbers.enabled ? 'bg-blue-600' : 'bg-[#242424]'}`}
                                    >
                                        <span
                                            className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform duration-150 ${
                                                pageNumbers.enabled ? 'translate-x-4' : 'translate-x-0'
                                            }`}
                                        />
                                    </button>
                                </div>
                                {pageNumbers.enabled && (
                                    <div className="space-y-2 pt-1 text-xs">
                                        <select
                                            value={pageNumbers.position}
                                            onChange={e => setPageNumbers(p => ({ ...p, position: e.target.value as PageNumberPosition }))}
                                            className="w-full bg-[#1b1b1b] rounded-md px-2.5 py-1.5 text-neutral-200 focus:outline-none"
                                        >
                                            <option value="bottom-center">Bottom center</option>
                                            <option value="bottom-right">Bottom right</option>
                                            <option value="bottom-left">Bottom left</option>
                                            <option value="top-center">Top center</option>
                                            <option value="top-right">Top right</option>
                                        </select>
                                        <select
                                            value={pageNumbers.format}
                                            onChange={e => setPageNumbers(p => ({ ...p, format: e.target.value as PageNumberFormat }))}
                                            className="w-full bg-[#1b1b1b] rounded-md px-2.5 py-1.5 text-neutral-200 focus:outline-none"
                                        >
                                            <option value="n">1, 2, 3</option>
                                            <option value="n-of-total">1 / {pages.length}</option>
                                            <option value="page-n-of-total">Page 1 of {pages.length}</option>
                                        </select>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* PROTECT & OPTIMIZE INSPECTOR */}
                    {mode === 'protect' && (
                        <div className="space-y-4">
                            {/* Compress PDF */}
                            <div className="bg-[#141414] rounded-lg p-3.5 space-y-2.5">
                                <div className="text-xs font-medium text-neutral-200">Compress PDF</div>
                                <div className="grid grid-cols-4 gap-1 bg-[#1b1b1b] p-0.5 rounded-md text-[10px]">
                                    {(['none', 'low', 'balanced', 'extreme'] as CompressLevel[]).map(lvl => (
                                        <button
                                            key={lvl}
                                            type="button"
                                            onClick={() => setProtect(p => ({ ...p, compressLevel: lvl }))}
                                            className={`py-1 rounded capitalize transition-none ${
                                                protect.compressLevel === lvl
                                                    ? 'bg-[#2c2c2c] text-white font-medium'
                                                    : 'text-neutral-400 hover:text-neutral-200'
                                            }`}
                                        >
                                            {lvl}
                                        </button>
                                    ))}
                                </div>
                                <p className="text-[10px] text-neutral-500">Applied automatically when you click Export PDF.</p>
                            </div>

                            {/* Password Encrypt (AES-256) */}
                            <div className="bg-[#141414] rounded-lg p-3.5 space-y-2.5">
                                <div className="text-xs font-medium text-neutral-200">Password protect (AES-256)</div>
                                <input
                                    type="password"
                                    value={protect.userPassword}
                                    onChange={e => setProtect(p => ({ ...p, userPassword: e.target.value }))}
                                    placeholder="Open password (optional)"
                                    className="w-full bg-[#1b1b1b] focus:bg-[#222] rounded-md px-2.5 py-1.5 text-xs text-white placeholder-neutral-500 focus:outline-none select-text"
                                />
                                <input
                                    type="password"
                                    value={protect.ownerPassword}
                                    onChange={e => setProtect(p => ({ ...p, ownerPassword: e.target.value }))}
                                    placeholder="Owner password (optional)"
                                    className="w-full bg-[#1b1b1b] focus:bg-[#222] rounded-md px-2.5 py-1.5 text-xs text-white placeholder-neutral-500 focus:outline-none select-text"
                                />
                            </div>

                            {/* Privacy & Flatten Toggles */}
                            <div className="bg-[#141414] rounded-lg p-3.5 space-y-3">
                                <div className="flex items-center justify-between gap-2">
                                    <div>
                                        <div className="text-xs text-neutral-200">Strip metadata</div>
                                        <div className="text-[10px] text-neutral-500">Clear author, title & creator</div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setProtect(p => ({ ...p, stripMetadata: !p.stripMetadata }))}
                                        className={`w-9 h-5 rounded-full relative shrink-0 ${protect.stripMetadata ? 'bg-blue-600' : 'bg-[#242424]'}`}
                                    >
                                        <span
                                            className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform duration-150 ${
                                                protect.stripMetadata ? 'translate-x-4' : 'translate-x-0'
                                            }`}
                                        />
                                    </button>
                                </div>

                                <div className="flex items-center justify-between gap-2">
                                    <div>
                                        <div className="text-xs text-neutral-200">Flatten all pages</div>
                                        <div className="text-[10px] text-neutral-500">Burn every page to non-editable raster</div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => setProtect(p => ({ ...p, flattenAll: !p.flattenAll }))}
                                        className={`w-9 h-5 rounded-full relative shrink-0 ${protect.flattenAll ? 'bg-blue-600' : 'bg-[#242424]'}`}
                                    >
                                        <span
                                            className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform duration-150 ${
                                                protect.flattenAll ? 'translate-x-4' : 'translate-x-0'
                                            }`}
                                        />
                                    </button>
                                </div>
                            </div>

                            {/* Unlock PDF */}
                            <div className="bg-[#141414] rounded-lg p-3.5 space-y-2.5">
                                <div className="text-xs font-medium text-neutral-200">Unlock PDF</div>
                                <input
                                    type="password"
                                    value={unlockPassword}
                                    onChange={e => setUnlockPassword(e.target.value)}
                                    placeholder="Current PDF password"
                                    className="w-full bg-[#1b1b1b] focus:bg-[#222] rounded-md px-2.5 py-1.5 text-xs text-white placeholder-neutral-500 focus:outline-none select-text"
                                />
                                <button
                                    type="button"
                                    onClick={() => void handleUnlockPdf()}
                                    disabled={unlockBusy}
                                    className="w-full py-1.5 px-2.5 rounded bg-[#1c1c1c] hover:bg-[#262626] text-[11px] text-neutral-200 flex items-center justify-center gap-1.5 transition-none"
                                >
                                    {unlockBusy ? <Loader2 size={12} className="animate-spin" /> : <Unlock size={12} />}
                                    <span>Save unlocked copy…</span>
                                </button>
                            </div>
                        </div>
                    )}
                        </motion.div>
                    </AnimatePresence>
                </aside>
            </div>

            {/* Apple-style floating thumbnail preview while dragging */}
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

            {/* Signature Creation Modal */}
            {showSignatureModal && (
                <SignaturePadModal
                    onCreate={dataUrl => {
                        setPendingSignatureUrl(dataUrl)
                        setAnnotateTool('sign')
                        setShowSignatureModal(false)
                    }}
                    onClose={() => setShowSignatureModal(false)}
                />
            )}
        </div>
    )
}
