import { memo, useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState, useReducer } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open, save } from '@tauri-apps/plugin-dialog'
import PdfScrollbar from './PdfScrollbar'
import { appliedWebviewPolyfills } from '../pdf/webviewPolyfills'
import * as pdfjsLib from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import polyfilledPdfWorkerUrl from '../pdf/pdfWorker?worker&url'
import {
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    ArrowUpRight,
    Bold,
    Check,
    Circle,
    CopyPlus,
    Download,
    Eraser,
    Eye,
    EyeOff,
    FilePlus2,
    FileWarning,
    Highlighter,
    ImagePlus,
    Italic,
    Layers,
    Loader2,
    Lock,
    MessageSquare,
    Minus,
    MousePointer2,
    PenTool,
    Redo2,
    RotateCcw,
    RotateCw,
    Search,
    Signature,
    Square,
    Stamp,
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
    STAMP_PRESETS,
    formatPageNumberLabel,
    parsePageSelection,
    type AnnotateTool,
    type AnnotationSnapshot,
    type CompressLevel,
    type ImageOverlayItem,
    type PageItem,
    type PageNumberConfig,
    type PageNumberFormat,
    type PageNumberPosition,
    type PageScope,
    type PdfSourceDoc,
    type ProtectConfig,
    type RedactionBox,
    type SearchMatch,
    type ShapeItem,
    type ShapeKind,
    type SignatureItem,
    type StampItem,
    type StickyNoteItem,
    type StrokeItem,
    type StudioMode,
    type TextFontFamily,
    type TextItemBox,
    type TextNoteItem,
    type WatermarkConfig,
} from '../pdf/types'
import { initialPages, pageHistory } from '../pdf/pageHistory'
import { createZoomGesture, type Pinch } from '../pdf/zoomGesture'

pdfjsLib.GlobalWorkerOptions.workerSrc = appliedWebviewPolyfills
    ? polyfilledPdfWorkerUrl
    : pdfWorkerUrl

const PEN_COLORS = ['#111111', '#dc2626', '#2563eb', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#ffffff']
const HIGHLIGHT_COLORS = ['#facc15', '#4ade80', '#f472b6', '#38bdf8', '#fb923c', '#c084fc']
const STICKY_COLORS = ['#fef08a', '#bfdbfe', '#bbf7d0', '#fbcfe8']
const EMPTY_TEXT: TextItemBox[] = []
const EMPTY_MATCHES: SearchMatch[] = []
const EMPTY_REDACTIONS: RedactionBox[] = []
const EMPTY_STROKES: StrokeItem[] = []
const EMPTY_SHAPES: ShapeItem[] = []
const EMPTY_NOTES: TextNoteItem[] = []
const EMPTY_STICKIES: StickyNoteItem[] = []
const EMPTY_STAMPS: StampItem[] = []
const EMPTY_IMAGES: ImageOverlayItem[] = []
const EMPTY_SIGS: SignatureItem[] = []
const EMPTY_ANNOTATIONS: AnnotationSnapshot = {
    strokes: [],
    shapes: [],
    textNotes: [],
    stickyNotes: [],
    stamps: [],
    images: [],
    signatures: [],
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const blob = new Blob([bytes.slice()], { type: mime })
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob)
    })
}

function svgArrowHeadPoints(x1: number, y1: number, x2: number, y2: number, headLen: number): string {
    const angle = Math.atan2(y2 - y1, x2 - x1)
    const lx = x2 - headLen * Math.cos(angle - Math.PI / 6)
    const ly = y2 - headLen * Math.sin(angle - Math.PI / 6)
    const rx = x2 - headLen * Math.cos(angle + Math.PI / 6)
    const ry = y2 - headLen * Math.sin(angle + Math.PI / 6)
    return `${lx},${ly} ${x2},${y2} ${rx},${ry}`
}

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

/** Extracts text bounding boxes in the background yielding between pages, then commits once to avoid re-render storms. */
async function indexPdfTextBackground(
    source: PdfSourceDoc,
    onDone: (items: TextItemBox[]) => void,
    isCancelled: () => boolean,
) {
    const total = source.pdfjsDoc.numPages
    const collected: TextItemBox[] = []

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
                    collected.push({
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
            // Skip unreadable page text
        }
        // Yield 16ms between pages so scrolling & UI stay 100% smooth
        await new Promise(resolve => setTimeout(resolve, 16))
    }

    if (!isCancelled() && collected.length > 0) {
        onDone(collected)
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
    onRotate,
    onMove,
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
    onSelect: (idx: number) => void
    onPointerDownReorder: (idx: number, e: React.PointerEvent<HTMLDivElement>) => void
    onRotate: (idx: number, delta: number) => void
    onMove: (idx: number, delta: number) => void
    onDelete: (idx: number) => void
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
            const rotation = (page.rotate + pageItem.rotation) % 360
            const baseViewport = page.getViewport({ scale: 1, rotation })
            const targetWidth = 128
            const scale = targetWidth / baseViewport.width
            const viewport = page.getViewport({ scale, rotation })
            const canvas = canvasRef.current
            canvas.width = Math.max(1, Math.floor(viewport.width))
            canvas.height = Math.max(1, Math.floor(viewport.height))
            canvas.style.width = `${Math.floor(viewport.width)}px`
            canvas.style.height = `${Math.floor(viewport.height)}px`
            const ctx = canvas.getContext('2d')
            if (!ctx) return
            ctx.setTransform(1, 0, 0, 1, 0, 0)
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
            onClick={() => onSelect(displayIndex)}
            onPointerDown={organizeMode ? e => onPointerDownReorder(displayIndex, e) : undefined}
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
                            onClick={() => onMove(displayIndex, -1)}
                            disabled={!canMoveUp}
                            title="Move up"
                            className="p-1 rounded hover:bg-[#2a2a2a] text-neutral-400 hover:text-white disabled:opacity-25"
                        >
                            <ArrowUp size={11} />
                        </button>
                        <button
                            type="button"
                            onClick={() => onMove(displayIndex, 1)}
                            disabled={!canMoveDown}
                            title="Move down"
                            className="p-1 rounded hover:bg-[#2a2a2a] text-neutral-400 hover:text-white disabled:opacity-25"
                        >
                            <ArrowDown size={11} />
                        </button>
                        <button
                            type="button"
                            onClick={() => onRotate(displayIndex, -90)}
                            title="Rotate -90° (counter-clockwise)"
                            className="p-1 rounded hover:bg-[#2a2a2a] text-neutral-400 hover:text-white"
                        >
                            <RotateCcw size={11} />
                        </button>
                        <button
                            type="button"
                            onClick={() => onRotate(displayIndex, 90)}
                            title="Rotate +90° (clockwise)"
                            className="p-1 rounded hover:bg-[#2a2a2a] text-neutral-400 hover:text-white"
                        >
                            <RotateCw size={11} />
                        </button>
                        <button
                            type="button"
                            onClick={() => onDelete(displayIndex)}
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

interface AnnotateStyleConfig {
    color: string
    fillColor: string | null
    strokeWidth: number // px at 100% scale
    opacity: number // 0.1..1
    textDraft: string
    textSize: number
    textFontFamily: TextFontFamily
    textBold: boolean
    textItalic: boolean
    textBgColor: string | null
    stickyDraft: string
    stickyColor: string
    stampLabel: string
    stampColor: string
    stampRotation: number
    pendingSignatureUrl: string | null
    pendingImageUrl: string | null
}

const PdfPageCanvas = memo(function PdfPageCanvas({
    doc,
    pageItem,
    displayIndex,
    totalPages,
    zoom,
    mode,
    annotateTool,
    annotateStyle,
    solidPreview,
    textItems,
    matches,
    redactions,
    strokes,
    shapes,
    textNotes,
    stickyNotes,
    stamps,
    images,
    signatures,
    watermark,
    pageNumbers,
    onAddMatchRedaction,
    onAddManualRedaction,
    onRemoveRedaction,
    onSnapshotBeforeDrag,
    onAddStroke,
    onRemoveStroke,
    onAddShape,
    onRemoveShape,
    onAddTextNote,
    onMoveTextNote,
    onRemoveTextNote,
    onAddStickyNote,
    onUpdateStickyNote,
    onMoveStickyNote,
    onRemoveStickyNote,
    onAddStamp,
    onMoveStamp,
    onRemoveStamp,
    onPlaceImage,
    onMoveImage,
    onRemoveImage,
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
    annotateStyle: AnnotateStyleConfig
    solidPreview: boolean
    textItems: TextItemBox[]
    matches: SearchMatch[]
    redactions: RedactionBox[]
    strokes: StrokeItem[]
    shapes: ShapeItem[]
    textNotes: TextNoteItem[]
    stickyNotes: StickyNoteItem[]
    stamps: StampItem[]
    images: ImageOverlayItem[]
    signatures: SignatureItem[]
    watermark: WatermarkConfig
    pageNumbers: PageNumberConfig
    onAddMatchRedaction: (m: SearchMatch) => void
    onAddManualRedaction: (pageKey: string, box: { x: number; y: number; w: number; h: number }, label?: string) => void
    onRemoveRedaction: (id: string) => void
    onSnapshotBeforeDrag: () => void
    onAddStroke: (stroke: StrokeItem) => void
    onRemoveStroke: (id: string) => void
    onAddShape: (shape: ShapeItem) => void
    onRemoveShape: (id: string) => void
    onAddTextNote: (note: TextNoteItem) => void
    onMoveTextNote: (id: string, x: number, y: number) => void
    onRemoveTextNote: (id: string) => void
    onAddStickyNote: (note: StickyNoteItem) => void
    onUpdateStickyNote: (id: string, text: string) => void
    onMoveStickyNote: (id: string, x: number, y: number) => void
    onRemoveStickyNote: (id: string) => void
    onAddStamp: (stamp: StampItem) => void
    onMoveStamp: (id: string, x: number, y: number, w?: number, h?: number) => void
    onRemoveStamp: (id: string) => void
    onPlaceImage: (pageKey: string, x: number, y: number) => void
    onMoveImage: (id: string, x: number, y: number, w?: number, h?: number) => void
    onRemoveImage: (id: string) => void
    onPlaceSignature: (pageKey: string, x: number, y: number) => void
    onMoveSignature: (id: string, x: number, y: number, w?: number, h?: number) => void
    onRemoveSignature: (id: string) => void
    registerElement: (idx: number, el: HTMLDivElement | null) => void
}) {
    const wrapperRef = useRef<HTMLDivElement>(null)
    const canvasRef = useRef<HTMLCanvasElement>(null)
    const wrapperRectRef = useRef<DOMRect | null>(null)
    const hoverBoxRef = useRef<HTMLDivElement>(null)
    const hoveredTextRef = useRef<TextItemBox | null>(null)
    const [base, setBase] = useState({ w: 765, h: 990 })
    const dims = { w: Math.floor(base.w * zoom), h: Math.floor(base.h * zoom) }
    const [visible, setVisible] = useState(displayIndex < 3)
    const [draftBox, setDraftBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
    const [draftStroke, setDraftStroke] = useState<{ x: number; y: number }[] | null>(null)
    const [draftShape, setDraftShape] = useState<{ kind: ShapeKind; x1: number; y1: number; x2: number; y2: number } | null>(null)
    const [openStickyId, setOpenStickyId] = useState<string | null>(null)

    useEffect(() => {
        const el = wrapperRef.current
        registerElement(displayIndex, el)
        if (!el) return
        const observer = new IntersectionObserver(
            entries => {
                setVisible(!!entries[0]?.isIntersecting)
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
            const natural = page.getViewport({ scale: 1.25, rotation })
            setBase(prev => prev.w === natural.width && prev.h === natural.height
                ? prev : { w: natural.width, h: natural.height })
            if (!visible || !canvasRef.current) return

            // Keep the last frame visible until the new scale is fully rendered.
            const canvas = document.createElement('canvas')
            const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
            canvas.width = Math.max(1, Math.floor(w * dpr))
            canvas.height = Math.max(1, Math.floor(h * dpr))
            const ctx = canvas.getContext('2d')
            if (!ctx) return
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
            renderTask = page.render({ canvasContext: ctx, viewport, canvas })
            await renderTask.promise
            const output = canvasRef.current
            if (cancelled || !output) return
            output.width = canvas.width
            output.height = canvas.height
            output.getContext('2d')?.drawImage(canvas, 0, 0)
        }

        const timer = window.setTimeout(() => {
            void render().catch(() => { /* ignore cancellation */ })
        }, canvasRef.current?.hasAttribute('width') ? 100 : 0)

        return () => {
            clearTimeout(timer)
            cancelled = true
            try { renderTask?.cancel() } catch { /* ignore */ }
        }
    }, [doc, pageItem.originalPage, pageItem.rotation, zoom, visible])

    // Zero-re-render DOM-direct hover highlight over PDF text
    const updateHoverOverlay = useCallback((item: TextItemBox | null) => {
        hoveredTextRef.current = item
        const el = hoverBoxRef.current
        if (!el) return
        if (!item) {
            el.style.display = 'none'
            return
        }
        el.style.display = 'block'
        el.style.left = `${Math.max(0, item.x - 0.004) * 100}%`
        el.style.top = `${Math.max(0, item.y - 0.003) * 100}%`
        el.style.width = `${Math.min(1, item.w + 0.008) * 100}%`
        el.style.height = `${Math.min(1, item.h + 0.006) * 100}%`
    }, [])

    const handlePointerMoveHover = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (mode !== 'redact' || draftBox || !wrapperRef.current || textItems.length === 0) {
            if (hoveredTextRef.current) updateHoverOverlay(null)
            return
        }
        const rect = wrapperRectRef.current ?? wrapperRef.current.getBoundingClientRect()
        wrapperRectRef.current = rect
        if (rect.width <= 0 || rect.height <= 0) return
        const nx = (e.clientX - rect.left) / rect.width
        const ny = (e.clientY - rect.top) / rect.height

        let found: TextItemBox | null = null
        for (let i = 0; i < textItems.length; i++) {
            const t = textItems[i]
            if (nx >= t.x - 0.004 && nx <= t.x + t.w + 0.004 && ny >= t.y - 0.003 && ny <= t.y + t.h + 0.003) {
                found = t
                break
            }
        }
        if (found !== hoveredTextRef.current) updateHoverOverlay(found)
    }, [mode, draftBox, textItems, updateHoverOverlay])

    const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || !wrapperRef.current) return
        if ((e.target as HTMLElement).closest('button, input, textarea, [data-overlay-item]')) return

        const rect = wrapperRef.current.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return
        const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
        const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))

        // ANNOTATE: Place signature
        if (mode === 'annotate' && annotateTool === 'sign' && annotateStyle.pendingSignatureUrl) {
            e.preventDefault()
            onPlaceSignature(pageItem.key, Math.max(0, Math.min(0.75, nx - 0.12)), Math.max(0, Math.min(0.9, ny - 0.04)))
            return
        }

        // ANNOTATE: Place image
        if (mode === 'annotate' && annotateTool === 'image' && annotateStyle.pendingImageUrl) {
            e.preventDefault()
            onPlaceImage(pageItem.key, Math.max(0, Math.min(0.7, nx - 0.14)), Math.max(0, Math.min(0.75, ny - 0.1)))
            return
        }

        // ANNOTATE: Place stamp
        if (mode === 'annotate' && annotateTool === 'stamp') {
            e.preventDefault()
            const label = annotateStyle.stampLabel.trim() || 'APPROVED'
            const w = 0.24
            const h = 0.068
            onAddStamp({
                id: `stamp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                pageKey: pageItem.key,
                x: Math.max(0, Math.min(1 - w, nx - w / 2)),
                y: Math.max(0, Math.min(1 - h, ny - h / 2)),
                w,
                h,
                label,
                color: annotateStyle.stampColor,
                rotation: annotateStyle.stampRotation,
            })
            return
        }

        // ANNOTATE: Place sticky comment note
        if (mode === 'annotate' && annotateTool === 'sticky') {
            e.preventDefault()
            const id = `sticky-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
            onAddStickyNote({
                id,
                pageKey: pageItem.key,
                x: Math.max(0, Math.min(0.92, nx)),
                y: Math.max(0, Math.min(0.92, ny)),
                text: annotateStyle.stickyDraft.trim() || 'Review note…',
                color: annotateStyle.stickyColor,
            })
            setOpenStickyId(id)
            return
        }

        // ANNOTATE: Place styled text note
        if (mode === 'annotate' && annotateTool === 'text') {
            e.preventDefault()
            const content = annotateStyle.textDraft.trim() || 'Text'
            onAddTextNote({
                id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                pageKey: pageItem.key,
                x: nx,
                y: ny,
                text: content,
                color: annotateStyle.color,
                fontSize: annotateStyle.textSize,
                fontFamily: annotateStyle.textFontFamily,
                bold: annotateStyle.textBold,
                italic: annotateStyle.textItalic,
                bgColor: annotateStyle.textBgColor,
                opacity: annotateStyle.opacity,
            })
            return
        }

        // ANNOTATE: Draw Shapes (Rect / Ellipse / Line / Arrow)
        if (
            mode === 'annotate' &&
            (annotateTool === 'rect' || annotateTool === 'ellipse' || annotateTool === 'line' || annotateTool === 'arrow')
        ) {
            e.preventDefault()
            const pointerId = e.pointerId
            const el = e.currentTarget
            const kind: ShapeKind = annotateTool
            try { el.setPointerCapture(pointerId) } catch { /* ignore */ }
            let latest = { kind, x1: nx, y1: ny, x2: nx, y2: ny }
            setDraftShape(latest)

            const onMove = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return
                const px = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width))
                const py = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height))
                latest = { kind, x1: nx, y1: ny, x2: px, y2: py }
                setDraftShape(latest)
            }
            const onUp = (ev: PointerEvent) => {
                if (ev.pointerId !== pointerId) return
                try { if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId) } catch { /* ignore */ }
                window.removeEventListener('pointermove', onMove)
                window.removeEventListener('pointerup', onUp)
                window.removeEventListener('pointercancel', onUp)
                setDraftShape(null)
                if (Math.hypot(latest.x2 - latest.x1, latest.y2 - latest.y1) > 0.012) {
                    onAddShape({
                        id: `shape-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        pageKey: pageItem.key,
                        kind,
                        x1: latest.x1,
                        y1: latest.y1,
                        x2: latest.x2,
                        y2: latest.y2,
                        color: annotateStyle.color,
                        fillColor: kind === 'rect' || kind === 'ellipse' ? annotateStyle.fillColor : null,
                        strokeWidth: Math.max(0.0015, annotateStyle.strokeWidth / 765),
                        opacity: annotateStyle.opacity,
                    })
                }
            }
            window.addEventListener('pointermove', onMove)
            window.addEventListener('pointerup', onUp)
            window.addEventListener('pointercancel', onUp)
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
                        color: annotateStyle.color,
                        width: Math.max(0.0015, annotateStyle.strokeWidth / 765),
                        opacity: annotateStyle.opacity,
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
        const clickedText = hoveredTextRef.current
        try { el.setPointerCapture(pointerId) } catch { /* ignore */ }

        let dragged = false
        let latest = { x: nx, y: ny, w: 0, h: 0 }

        const onMove = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            if (!dragged && Math.hypot(ev.clientX - startClientX, ev.clientY - startClientY) < 4) return
            dragged = true
            updateHoverOverlay(null)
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
        annotateStyle,
        pageItem.key,
        updateHoverOverlay,
        onAddManualRedaction,
        onAddStroke,
        onAddShape,
        onAddTextNote,
        onAddStickyNote,
        onAddStamp,
        onPlaceImage,
        onPlaceSignature,
    ])

    const startPointDrag = (
        origX: number,
        origY: number,
        onUpdate: (x: number, y: number) => void,
        e: React.PointerEvent<HTMLElement>,
    ) => {
        if (e.button !== 0 || !wrapperRef.current) return
        e.preventDefault()
        e.stopPropagation()
        const rect = wrapperRef.current.getBoundingClientRect()
        const startX = e.clientX
        const startY = e.clientY
        const pointerId = e.pointerId
        let snapshotted = false

        const onMove = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            if (!snapshotted) {
                if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 3) return
                snapshotted = true
                onSnapshotBeforeDrag()
            }
            const dx = (ev.clientX - startX) / rect.width
            const dy = (ev.clientY - startY) / rect.height
            onUpdate(Math.max(0, Math.min(0.95, origX + dx)), Math.max(0, Math.min(0.95, origY + dy)))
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

    const startBoxDrag = (
        orig: { x: number; y: number; w: number; h: number },
        resize: boolean,
        keepAspect: boolean,
        onUpdate: (x: number, y: number, w?: number, h?: number) => void,
        e: React.PointerEvent<HTMLElement>,
    ) => {
        if (e.button !== 0 || !wrapperRef.current) return
        e.preventDefault()
        e.stopPropagation()
        const rect = wrapperRef.current.getBoundingClientRect()
        const startX = e.clientX
        const startY = e.clientY
        const pointerId = e.pointerId
        let snapshotted = false

        const onMove = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            if (!snapshotted) {
                if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 3) return
                snapshotted = true
                onSnapshotBeforeDrag()
            }
            const dx = (ev.clientX - startX) / rect.width
            const dy = (ev.clientY - startY) / rect.height
            if (resize) {
                if (keepAspect) {
                    // Project the pointer onto the diagonal in screen pixels.
                    const w = orig.w * rect.width
                    const h = orig.h * rect.height
                    const scale = 1 + (w * dx * rect.width + h * dy * rect.height) / (w * w + h * h)
                    const limit = Math.min((1 - orig.x) / orig.w, (1 - orig.y) / orig.h)
                    const factor = Math.min(limit, Math.max(0.06 / orig.w, scale))
                    onUpdate(orig.x, orig.y, orig.w * factor, orig.h * factor)
                } else {
                    onUpdate(orig.x, orig.y,
                        Math.min(1 - orig.x, Math.max(0.06, orig.w + dx)),
                        Math.min(1 - orig.y, Math.max(0.03, orig.h + dy)))
                }
            } else {
                onUpdate(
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

    const isEraser = mode === 'annotate' && annotateTool === 'eraser'

    const cursorClass =
        mode === 'redact'
            ? 'cursor-crosshair'
            : mode === 'annotate'
                ? annotateTool === 'text'
                    ? 'cursor-text'
                    : annotateTool === 'select'
                        ? 'cursor-default'
                        : annotateTool === 'eraser'
                            ? 'cursor-pointer'
                            : annotateTool === 'pen' ||
                                annotateTool === 'highlight' ||
                                annotateTool === 'rect' ||
                                annotateTool === 'ellipse' ||
                                annotateTool === 'line' ||
                                annotateTool === 'arrow' ||
                                annotateTool === 'sticky' ||
                                annotateTool === 'stamp' ||
                                (annotateTool === 'image' && annotateStyle.pendingImageUrl) ||
                                (annotateTool === 'sign' && annotateStyle.pendingSignatureUrl)
                                ? 'cursor-crosshair'
                                : ''
                : ''

    const renderSvgShape = (
        s: { kind: ShapeKind; x1: number; y1: number; x2: number; y2: number; color: string; fillColor: string | null; strokeWidth: number; opacity: number },
        key: string,
        onErase?: () => void,
    ) => {
        const x1 = s.x1 * 1000
        const y1 = s.y1 * 1000
        const x2 = s.x2 * 1000
        const y2 = s.y2 * 1000
        const sw = Math.max(1.5, s.strokeWidth * 1000)
        const common = {
            stroke: s.color,
            strokeWidth: sw,
            strokeOpacity: s.opacity,
            fill: s.fillColor ?? 'none',
            fillOpacity: s.fillColor ? s.opacity : 0,
            className: onErase ? 'pointer-events-auto cursor-pointer hover:opacity-50' : undefined,
            onClick: onErase
                ? (e: React.MouseEvent) => {
                      e.stopPropagation()
                      onErase()
                  }
                : undefined,
        }

        if (s.kind === 'rect') {
            return (
                <rect
                    key={key}
                    x={Math.min(x1, x2)}
                    y={Math.min(y1, y2)}
                    width={Math.abs(x2 - x1)}
                    height={Math.abs(y2 - y1)}
                    {...common}
                />
            )
        }
        if (s.kind === 'ellipse') {
            return (
                <ellipse
                    key={key}
                    cx={(x1 + x2) / 2}
                    cy={(y1 + y2) / 2}
                    rx={Math.max(1, Math.abs(x2 - x1) / 2)}
                    ry={Math.max(1, Math.abs(y2 - y1) / 2)}
                    {...common}
                />
            )
        }
        if (s.kind === 'line') {
            return (
                <line
                    key={key}
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    strokeLinecap="round"
                    {...common}
                />
            )
        }
        const headLen = Math.max(14, sw * 4.2)
        return (
            <g key={key} className={common.className} onClick={common.onClick}>
                <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={s.color}
                    strokeWidth={sw}
                    strokeOpacity={s.opacity}
                    strokeLinecap="round"
                />
                <polyline
                    fill="none"
                    stroke={s.color}
                    strokeWidth={sw}
                    strokeOpacity={s.opacity}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={svgArrowHeadPoints(x1, y1, x2, y2, headLen)}
                />
            </g>
        )
    }

    return (
        <div
            ref={wrapperRef}
            data-canvas-page={displayIndex}
            onPointerDown={handlePointerDown}
            onPointerEnter={() => {
                if (mode === 'redact' && wrapperRef.current) {
                    wrapperRectRef.current = wrapperRef.current.getBoundingClientRect()
                }
            }}
            onPointerMove={mode === 'redact' ? handlePointerMoveHover : undefined}
            onPointerLeave={() => {
                wrapperRectRef.current = null
                updateHoverOverlay(null)
            }}
            data-pdf-sheet=""
            style={{ width: dims.w, height: dims.h }}
            className={`relative mx-auto bg-white shadow-md rounded-sm shrink-0 overflow-hidden ${cursorClass}`}
        >
            <canvas ref={canvasRef} className="block w-full h-full" />

            {/* Inserted Images Layer */}
            {images.map(imgItem => (
                <div
                    key={imgItem.id}
                    data-overlay-item="true"
                    onClick={isEraser ? e => { e.stopPropagation(); onRemoveImage(imgItem.id) } : undefined}
                    onPointerDown={!isEraser ? e => startBoxDrag(imgItem, false, true, (x, y, w, h) => onMoveImage(imgItem.id, x, y, w, h), e) : undefined}
                    style={{
                        left: `${imgItem.x * 100}%`,
                        top: `${imgItem.y * 100}%`,
                        width: `${imgItem.w * 100}%`,
                        height: `${imgItem.h * 100}%`,
                        opacity: imgItem.opacity,
                    }}
                    className={`group absolute rounded-sm ${isEraser ? 'cursor-pointer hover:ring-2 hover:ring-red-500' : 'cursor-move hover:ring-1 hover:ring-blue-400'}`}
                >
                    <img src={imgItem.dataUrl} alt="Inserted" draggable={false} className="w-full h-full object-contain pointer-events-none" />
                    <button
                        type="button"
                        onClick={e => { e.stopPropagation(); onRemoveImage(imgItem.id) }}
                        title="Remove image"
                        className="opacity-0 group-hover:opacity-100 absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow"
                    >
                        <X size={11} />
                    </button>
                    {!isEraser && (
                        <div
                            onPointerDown={e => startBoxDrag(imgItem, true, true, (x, y, w, h) => onMoveImage(imgItem.id, x, y, w, h), e)}
                            title="Drag to resize"
                            className="opacity-0 group-hover:opacity-100 absolute -bottom-1 -right-1 w-3 h-3 rounded-sm bg-blue-500 cursor-nwse-resize"
                        />
                    )}
                </div>
            ))}

            {/* Freehand Pen, Highlighter & Vector Shapes SVG Layer */}
            {(strokes.length > 0 || shapes.length > 0 || draftStroke || draftShape) && (
                <svg
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                >
                    {shapes.map(s => renderSvgShape(s, s.id, isEraser ? () => onRemoveShape(s.id) : undefined))}
                    {draftShape &&
                        renderSvgShape(
                            {
                                ...draftShape,
                                color: annotateStyle.color,
                                fillColor: draftShape.kind === 'rect' || draftShape.kind === 'ellipse' ? annotateStyle.fillColor : null,
                                strokeWidth: Math.max(0.0015, annotateStyle.strokeWidth / 765),
                                opacity: annotateStyle.opacity,
                            },
                            'draft-shape',
                        )}
                    {strokes.map(s => (
                        <polyline
                            key={s.id}
                            fill="none"
                            stroke={s.color}
                            strokeWidth={s.width * 1000}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeOpacity={s.opacity ?? (s.tool === 'highlight' ? 0.35 : 0.95)}
                            points={s.points.map(p => `${p.x * 1000},${p.y * 1000}`).join(' ')}
                            className={isEraser ? 'pointer-events-auto cursor-pointer hover:opacity-40' : undefined}
                            onClick={
                                isEraser
                                    ? e => {
                                          e.stopPropagation()
                                          onRemoveStroke(s.id)
                                      }
                                    : undefined
                            }
                        />
                    ))}
                    {draftStroke && draftStroke.length >= 2 && (
                        <polyline
                            fill="none"
                            stroke={annotateStyle.color}
                            strokeWidth={Math.max(0.0015, annotateStyle.strokeWidth / 765) * 1000}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeOpacity={annotateStyle.opacity}
                            points={draftStroke.map(p => `${p.x * 1000},${p.y * 1000}`).join(' ')}
                        />
                    )}
                </svg>
            )}

            {/* Styled Draggable Text Notes Layer */}
            {textNotes.map(note => {
                const familyClass =
                    note.fontFamily === 'serif' ? 'font-serif' : note.fontFamily === 'mono' ? 'font-mono' : 'font-sans'
                return (
                    <div
                        key={note.id}
                        data-overlay-item="true"
                        onClick={isEraser ? e => { e.stopPropagation(); onRemoveTextNote(note.id) } : undefined}
                        onPointerDown={!isEraser ? e => startPointDrag(note.x, note.y, (x, y) => onMoveTextNote(note.id, x, y), e) : undefined}
                        style={{
                            left: `${note.x * 100}%`,
                            top: `${note.y * 100}%`,
                            color: note.color,
                            backgroundColor: note.bgColor ?? undefined,
                            opacity: note.opacity ?? 1,
                            fontSize: `${note.fontSize * 1.25 * zoom}px`,
                        }}
                        className={`group absolute leading-tight whitespace-nowrap rounded-sm ${note.bgColor ? 'px-1.5 py-0.5' : ''} ${familyClass} ${note.bold ? 'font-bold' : 'font-medium'} ${note.italic ? 'italic' : ''} ${isEraser ? 'cursor-pointer hover:ring-2 hover:ring-red-500' : 'cursor-move hover:ring-1 hover:ring-blue-400/70'}`}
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
                )
            })}

            {/* Pinned Sticky Comment Notes Layer */}
            {stickyNotes.map(sticky => {
                const isOpen = openStickyId === sticky.id
                return (
                    <div
                        key={sticky.id}
                        data-overlay-item="true"
                        style={{ left: `${sticky.x * 100}%`, top: `${sticky.y * 100}%` }}
                        className="absolute z-20"
                    >
                        <div
                            onPointerDown={!isEraser ? e => startPointDrag(sticky.x, sticky.y, (x, y) => onMoveStickyNote(sticky.id, x, y), e) : undefined}
                            onClick={e => {
                                e.stopPropagation()
                                if (isEraser) {
                                    onRemoveStickyNote(sticky.id)
                                    return
                                }
                                setOpenStickyId(curr => (curr === sticky.id ? null : sticky.id))
                            }}
                            style={{ backgroundColor: sticky.color }}
                            title={sticky.text}
                            className={`w-6 h-6 rounded-md shadow-md flex items-center justify-center text-neutral-900 ${isEraser ? 'cursor-pointer ring-2 ring-red-500/80' : 'cursor-pointer hover:scale-105'}`}
                        >
                            <MessageSquare size={12} />
                        </div>
                        {isOpen && !isEraser && (
                            <div
                                onClick={e => e.stopPropagation()}
                                style={{ backgroundColor: sticky.color }}
                                className="mt-1 w-48 rounded-md p-2 shadow-xl text-neutral-900 space-y-1.5"
                            >
                                <div className="flex items-center justify-between">
                                    <span className="text-[10px] font-semibold uppercase tracking-wide opacity-70">Note</span>
                                    <div className="flex items-center gap-1">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setOpenStickyId(null)
                                                onRemoveStickyNote(sticky.id)
                                            }}
                                            title="Delete note"
                                            className="p-0.5 rounded hover:bg-black/15 text-red-700"
                                        >
                                            <Trash2 size={11} />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setOpenStickyId(null)}
                                            title="Collapse"
                                            className="p-0.5 rounded hover:bg-black/15"
                                        >
                                            <X size={11} />
                                        </button>
                                    </div>
                                </div>
                                <textarea
                                    rows={3}
                                    value={sticky.text}
                                    onChange={e => onUpdateStickyNote(sticky.id, e.target.value)}
                                    className="w-full bg-white/60 rounded p-1.5 text-[11px] text-neutral-900 focus:outline-none resize-none select-text"
                                />
                            </div>
                        )}
                    </div>
                )
            })}

            {/* Stamps Layer */}
            {stamps.map(stamp => (
                <div
                    key={stamp.id}
                    data-overlay-item="true"
                    onClick={isEraser ? e => { e.stopPropagation(); onRemoveStamp(stamp.id) } : undefined}
                    onPointerDown={!isEraser ? e => startBoxDrag(stamp, false, false, (x, y, w, h) => onMoveStamp(stamp.id, x, y, w, h), e) : undefined}
                    style={{
                        left: `${stamp.x * 100}%`,
                        top: `${stamp.y * 100}%`,
                        width: `${stamp.w * 100}%`,
                        height: `${stamp.h * 100}%`,
                        transform: `rotate(${stamp.rotation}deg)`,
                        borderColor: stamp.color,
                        color: stamp.color,
                    }}
                    className={`group absolute border-2 rounded-sm flex items-center justify-center font-sans font-extrabold uppercase tracking-widest opacity-90 select-none ${isEraser ? 'cursor-pointer hover:opacity-50' : 'cursor-move hover:ring-1 hover:ring-blue-400'}`}
                >
                    <span style={{ fontSize: `${Math.max(10, Math.round(dims.h * stamp.h * 0.42))}px` }} className="truncate px-1.5 pointer-events-none">
                        {stamp.label}
                    </span>
                    <button
                        type="button"
                        onClick={e => { e.stopPropagation(); onRemoveStamp(stamp.id) }}
                        title="Remove stamp"
                        className="opacity-0 group-hover:opacity-100 absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow"
                    >
                        <X size={11} />
                    </button>
                    {!isEraser && (
                        <div
                            onPointerDown={e => startBoxDrag(stamp, true, false, (x, y, w, h) => onMoveStamp(stamp.id, x, y, w, h), e)}
                            title="Drag to resize"
                            className="opacity-0 group-hover:opacity-100 absolute -bottom-1 -right-1 w-3 h-3 rounded-sm bg-blue-500 cursor-nwse-resize"
                        />
                    )}
                </div>
            ))}

            {/* Signatures Layer */}
            {signatures.map(sig => (
                <div
                    key={sig.id}
                    data-overlay-item="true"
                    onClick={isEraser ? e => { e.stopPropagation(); onRemoveSignature(sig.id) } : undefined}
                    onPointerDown={!isEraser ? e => startBoxDrag(sig, false, true, (x, y, w, h) => onMoveSignature(sig.id, x, y, w, h), e) : undefined}
                    style={{
                        left: `${sig.x * 100}%`,
                        top: `${sig.y * 100}%`,
                        width: `${sig.w * 100}%`,
                        height: `${sig.h * 100}%`,
                    }}
                    className={`group absolute rounded-sm ${isEraser ? 'cursor-pointer hover:ring-2 hover:ring-red-500' : 'cursor-move hover:ring-1 hover:ring-blue-400'}`}
                >
                    <img src={sig.dataUrl} alt="Signature" draggable={false} className="w-full h-full object-contain pointer-events-none" />
                    <button
                        type="button"
                        onPointerDown={e => e.stopPropagation()}
                        onClick={e => { e.stopPropagation(); onRemoveSignature(sig.id) }}
                        title="Remove signature"
                        aria-label="Remove placed signature"
                        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center shadow"
                    >
                        <X size={11} />
                    </button>
                    {!isEraser && (
                        <div
                            onPointerDown={e => startBoxDrag(sig, true, true, (x, y, w, h) => onMoveSignature(sig.id, x, y, w, h), e)}
                            title="Drag to resize"
                            className="opacity-0 group-hover:opacity-100 absolute -bottom-1 -right-1 w-3 h-3 rounded-sm bg-blue-500 cursor-nwse-resize"
                        />
                    )}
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

            {/* iLovePDF-style live text hover highlight (DOM-direct, zero React re-renders) */}
            <div
                ref={hoverBoxRef}
                style={{ display: 'none' }}
                className="absolute bg-red-500/25 ring-1 ring-red-400/90 pointer-events-none rounded-[1px]"
            />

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

    const [mode, setMode] = useState<StudioMode>('organize')
    const [organization, dispatchPages] = useReducer(pageHistory, initialPages)
    const { pages, index: activeIndex } = organization
    const setPages = useCallback((update: (pages: PageItem[]) => PageItem[], index?: number) => {
        dispatchPages({ type: 'edit', update, index })
    }, [])
    const [zoom, setZoom] = useState(1.0)

    // Redaction state
    const [textIndex, setTextIndex] = useState<TextItemBox[]>([])
    const indexedSourcesRef = useRef<Set<string>>(new Set())
    const [searchQuery, setSearchQuery] = useState('')
    const [activePattern, setActivePattern] = useState<string | null>(null)
    const [redactions, setRedactions] = useState<RedactionBox[]>([])
    const [solidPreview, setSolidPreview] = useState(true)

    // Organize state
    const [pageScope, setPageScope] = useState<PageScope>('current')
    const [customPagesInput, setCustomPagesInput] = useState('')
    const [confirmRevert, setConfirmRevert] = useState(false)
    const [mergingPdf, setMergingPdf] = useState(false)

    // Annotate & Sign state (unified snapshot with full Undo / Redo + Revert to Original)
    const [annotateTool, setAnnotateTool] = useState<AnnotateTool>('pen')
    const [drawColor, setDrawColor] = useState('#111111')
    const [shapeFillColor, setShapeFillColor] = useState<string | null>(null)
    const [strokeWidth, setStrokeWidth] = useState(3) // px
    const [drawOpacity, setDrawOpacity] = useState(0.95)
    const [textNoteDraft, setTextNoteDraft] = useState('')
    const [textNoteSize, setTextNoteSize] = useState(14)
    const [textFontFamily, setTextFontFamily] = useState<TextFontFamily>('sans')
    const [textBold, setTextBold] = useState(true)
    const [textItalic, setTextItalic] = useState(false)
    const [textBgColor, setTextBgColor] = useState<string | null>(null)
    const [stickyDraft, setStickyDraft] = useState('')
    const [stickyColor, setStickyColor] = useState(STICKY_COLORS[0])
    const [stampLabel, setStampLabel] = useState('APPROVED')
    const [stampColor, setStampColor] = useState('#16a34a')
    const [stampRotation, setStampRotation] = useState(-12)
    const [pendingImageUrl, setPendingImageUrl] = useState<string | null>(null)
    const [pendingSignatureUrl, setPendingSignatureUrl] = useState<string | null>(null)
    const [showSignatureModal, setShowSignatureModal] = useState(false)
    const [deleteSignature, setDeleteSignature] = useState<string | null>(null)
    const [signatureError, setSignatureError] = useState('')
    const [savedSignatures, setSavedSignatures] = useState<string[]>(() => {
        try {
            const value: unknown = JSON.parse(localStorage.getItem('shift.savedSignatures.v1') || '[]')
            return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.startsWith('data:image/png;base64,')).slice(0, 20) : []
        } catch { return [] }
    })
    const [drawingHistory, setDrawingHistory] = useState<string[]>(() => {
        try {
            const read = (key: string): string[] => {
                const value: unknown = JSON.parse(localStorage.getItem(key) || '[]')
                return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.startsWith('data:image/png;base64,')) : []
            }
            return Array.from(new Set([...read('shift.signatureDrawings.v1'), ...read('shift.savedSignatures.v1')]))
        } catch { return [] }
    })
    const keepDrawing = (url: string) => {
        const next = [url, ...drawingHistory.filter(item => item !== url)]
        try {
            localStorage.setItem('shift.signatureDrawings.v1', JSON.stringify(next))
            setDrawingHistory(next)
            return true
        } catch { return false }
    }
    const updateSavedSignatures = (next: string[]) => {
        try {
            localStorage.setItem('shift.savedSignatures.v1', JSON.stringify(next))
            setSavedSignatures(next)
            setSignatureError('')
        } catch { setSignatureError('Could not save signatures on this device. Free up storage and try again.') }
    }
    const [confirmAnnotateRevert, setConfirmAnnotateRevert] = useState(false)
    const [history, updateHistory] = useReducer((state: { current: AnnotationSnapshot; undo: AnnotationSnapshot[]; redo: AnnotationSnapshot[] }, action: { type: 'reset' | 'snapshot' | 'undo' | 'redo' } | { type: 'set' | 'commit'; update: (current: AnnotationSnapshot) => AnnotationSnapshot }) => {
        switch (action.type) {
            case 'reset': return { current: EMPTY_ANNOTATIONS, undo: [], redo: [] }
            case 'snapshot': return { ...state, undo: [...state.undo.slice(-59), state.current], redo: [] }
            case 'commit': return { current: action.update(state.current), undo: [...state.undo.slice(-59), state.current], redo: [] }
            case 'set': return { ...state, current: action.update(state.current) }
            case 'undo': return state.undo.length ? { current: state.undo[state.undo.length - 1], undo: state.undo.slice(0, -1), redo: [...state.redo.slice(-59), state.current] } : state
            case 'redo': return state.redo.length ? { current: state.redo[state.redo.length - 1], undo: [...state.undo.slice(-59), state.current], redo: state.redo.slice(0, -1) } : state
        }
    }, { current: EMPTY_ANNOTATIONS, undo: [], redo: [] })
    const { current: annotations, undo: undoStack, redo: redoStack } = history
    const setAnnotations = useCallback((update: (current: AnnotationSnapshot) => AnnotationSnapshot) => updateHistory({ type: 'set', update }), [])
    const annotationsRef = useRef<AnnotationSnapshot>(EMPTY_ANNOTATIONS)
    annotationsRef.current = annotations
    const { strokes, shapes, textNotes, stickyNotes, stamps, images, signatures } = annotations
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
        dispatchPages({ type: 'open', pages: [] })
        setTextIndex([])
        setRedactions([])
        updateHistory({ type: 'reset' })
        setConfirmAnnotateRevert(false)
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
            dispatchPages({ type: 'open',
                pages: Array.from({ length: source.pdfjsDoc.numPages }, (_, i) => ({
                    key: `primary-${i + 1}`,
                    sourceId: 'primary',
                    originalPage: i + 1,
                    rotation: 0,
                })),
            })
            // Unblock first paint immediately — text indexing is deferred until Redact mode is opened
            setLoading(false)
        }

        void run().catch(err => {
            if (!cancelled) {
                setLoadError(err instanceof Error ? err.message : String(err))
                setLoading(false)
            }
        })

        return () => {
            cancelled = true
            indexedSourcesRef.current.clear()
            sourcesRef.current.forEach(s => { void s.loadingTask.destroy() })
            sourcesRef.current = new Map()
        }
    }, [path])

    // Lazily index PDF text ONLY when the user enters Redact mode (keeps initial open & Organize 100% lag-free)
    useEffect(() => {
        if (mode !== 'redact') return
        let cancelled = false
        sources.forEach((source, id) => {
            if (indexedSourcesRef.current.has(id)) return
            indexedSourcesRef.current.add(id)
            void indexPdfTextBackground(
                source,
                items => {
                    if (!cancelled) setTextIndex(prev => [...prev, ...items])
                },
                () => cancelled,
            )
        })
        return () => {
            cancelled = true
        }
    }, [mode, sources])

    const activePage = pages[activeIndex] ?? null

    const registerPageElement = useCallback((idx: number, el: HTMLDivElement | null) => {
        if (el) pageElsRef.current.set(idx, el)
        else pageElsRef.current.delete(idx)
    }, [])

    const scrollToPage = useCallback((idx: number) => {
        dispatchPages({ type: 'navigate', index: idx })
        const el = pageElsRef.current.get(idx)
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, [])

    // Preserve the reading position as all sheet sizes change together.
    const anchor = useRef<{ page: HTMLElement; x: number; y: number; left: number; top: number } | null>(null)
    const changeZoom = (next: number, clientX?: number, clientY?: number) => {
        if (next === zoom) return
        const view = centerScrollRef.current?.getBoundingClientRect()
        const hovered = clientX != null && clientY != null
            ? document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-pdf-sheet]')
            : null
        const page = hovered ?? pageElsRef.current.get(activeIndex)
        if (view && page) {
            const rect = page.getBoundingClientRect()
            const left = clientX ?? view.left + view.width / 2
            const top = clientY ?? view.top + view.height / 2
            anchor.current = { page, left, top,
                x: (left - rect.left) / rect.width,
                y: (top - rect.top) / rect.height,
            }
        }
        setZoom(next)
    }
    const zoomState = useRef({ zoom, changeZoom })
    useLayoutEffect(() => { zoomState.current = { zoom, changeZoom } })
    useEffect(() => {
        const view = centerScrollRef.current
        if (!view || showSignatureModal) return
        const gesture = createZoomGesture()
        let disposed = false
        const magnify = (factor: number, x: number, y: number) => {
            if (disposed || !view.contains(document.elementFromPoint(x, y))) return
            const current = zoomState.current
            const next = Math.min(2.2, Math.max(0.5, current.zoom * factor))
            current.changeZoom(next, x, y)
            current.zoom = next
        }
        const wheel = (event: WheelEvent) => {
            const action = gesture.wheel(event.ctrlKey || event.metaKey, performance.now())
            if (action === 'scroll') return
            event.preventDefault()
            if (action === 'ignore') return
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1
            const delta = Math.max(-100, Math.min(100, event.deltaY * unit))
            magnify(Math.exp(-delta * 0.0012), event.clientX, event.clientY)
        }
        view.addEventListener('wheel', wheel, { passive: false, capture: true })
        window.addEventListener('blur', gesture.reset)
        const unsubscribe = '__TAURI_INTERNALS__' in window
            ? listen<Pinch>('pdf-pinch', ({ payload }) => {
                if (payload[0] === 'begin' && !view.contains(document.elementFromPoint(payload[2], payload[3]))) return
                const step = gesture.pinch(payload, performance.now())
                if (step) magnify(step.factor, step.x, step.y)
            })
                .catch(() => undefined)
            : undefined
        return () => {
            disposed = true
            view.removeEventListener('wheel', wheel, true)
            window.removeEventListener('blur', gesture.reset)
            void unsubscribe?.then(stop => stop?.())
        }
    }, [showSignatureModal])
    useLayoutEffect(() => {
        const point = anchor.current
        anchor.current = null
        const container = centerScrollRef.current
        if (!point || !container) return
        const rect = point.page.getBoundingClientRect()
        container.scrollBy(rect.left + rect.width * point.x - point.left,
            rect.top + rect.height * point.y - point.top)
    }, [zoom])

    const scrollRafRef = useRef<number | null>(null)
    const handleCenterScroll = useCallback(() => {
        if (scrollRafRef.current !== null) return
        scrollRafRef.current = requestAnimationFrame(() => {
            scrollRafRef.current = null
            const container = centerScrollRef.current
            if (!container || pageElsRef.current.size === 0) return
            const containerRect = container.getBoundingClientRect()
            const midY = containerRect.top + containerRect.height * 0.35
            let bestIdx = 0
            let bestDist = Infinity
            pageElsRef.current.forEach((el, idx) => {
                const rect = el.getBoundingClientRect()
                const dist = Math.max(rect.top - midY, midY - rect.bottom, 0)
                if (dist < bestDist) {
                    bestDist = dist
                    bestIdx = idx
                }
            })
            dispatchPages({ type: 'navigate', index: bestIdx })
        })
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

    // Annotate history + handlers (full multi-step Undo / Redo + Revert to Original)
    const commitAnnotations = useCallback(
        (updater: (prev: AnnotationSnapshot) => AnnotationSnapshot) => {
            updateHistory({ type: 'commit', update: updater })
        },
        [],
    )

    const snapshotBeforeDrag = useCallback(() => {
        updateHistory({ type: 'snapshot' })
    }, [])

    const undoAnnotations = useCallback(() => {
        updateHistory({ type: 'undo' })
    }, [])

    const redoAnnotations = useCallback(() => {
        updateHistory({ type: 'redo' })
    }, [])

    const revertAnnotationsToOriginal = useCallback(() => {
        const hasItems =
            annotationsRef.current.strokes.length > 0 ||
            annotationsRef.current.shapes.length > 0 ||
            annotationsRef.current.textNotes.length > 0 ||
            annotationsRef.current.stickyNotes.length > 0 ||
            annotationsRef.current.stamps.length > 0 ||
            annotationsRef.current.images.length > 0 ||
            annotationsRef.current.signatures.length > 0
        if (hasItems) {
            updateHistory({ type: 'commit', update: () => EMPTY_ANNOTATIONS })
        }
        setWatermark(w => ({ ...w, enabled: false }))
        setPageNumbers(p => ({ ...p, enabled: false }))
        setConfirmAnnotateRevert(false)
    }, [])

    // Keep the selected sheet in view after structural changes, without
    // moving the viewport for edits that leave the sheet in place.
    const previousPages = useRef({ pages, activeIndex })
    useEffect(() => {
        const previous = previousPages.current
        previousPages.current = { pages, activeIndex }
        if (!previous.pages.length || previous.pages === pages) return
        if (previous.activeIndex === activeIndex && previous.pages[activeIndex]?.key === activePage?.key) return
        pageElsRef.current.get(activeIndex)?.scrollIntoView({ block: 'start', inline: 'nearest' })
    }, [pages, activeIndex, activePage])

    useEffect(() => {
        if (!dragReorder) {
            railRef.current?.querySelector(`[data-page-idx="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' })
        }
    }, [activeIndex, dragReorder])

    useEffect(() => {
        if (showSignatureModal || dragReorder || (mode !== 'annotate' && mode !== 'organize')) return
        const onKeyDown = (e: KeyboardEvent) => {
            const tag = (e.target as HTMLElement | null)?.tagName
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
            const mod = e.ctrlKey || e.metaKey
            if (!mod) return
            const k = e.key.toLowerCase()
            if (k === 'z' && !e.shiftKey) {
                e.preventDefault()
                if (mode === 'organize') dispatchPages({ type: 'undo' })
                else undoAnnotations()
            } else if ((k === 'z' && e.shiftKey) || k === 'y') {
                e.preventDefault()
                if (mode === 'organize') dispatchPages({ type: 'redo' })
                else redoAnnotations()
            }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [mode, showSignatureModal, dragReorder, undoAnnotations, redoAnnotations])

    const addStroke = useCallback((stroke: StrokeItem) => {
        commitAnnotations(prev => ({ ...prev, strokes: [...prev.strokes, stroke] }))
    }, [commitAnnotations])

    const removeStroke = useCallback((id: string) => {
        commitAnnotations(prev => ({ ...prev, strokes: prev.strokes.filter(s => s.id !== id) }))
    }, [commitAnnotations])

    const addShape = useCallback((shape: ShapeItem) => {
        commitAnnotations(prev => ({ ...prev, shapes: [...prev.shapes, shape] }))
    }, [commitAnnotations])

    const removeShape = useCallback((id: string) => {
        commitAnnotations(prev => ({ ...prev, shapes: prev.shapes.filter(s => s.id !== id) }))
    }, [commitAnnotations])

    const addTextNote = useCallback((note: TextNoteItem) => {
        commitAnnotations(prev => ({ ...prev, textNotes: [...prev.textNotes, note] }))
    }, [commitAnnotations])

    const moveTextNote = useCallback((id: string, x: number, y: number) => {
        setAnnotations(prev => ({
            ...prev,
            textNotes: prev.textNotes.map(n => (n.id === id ? { ...n, x, y } : n)),
        }))
    }, [])

    const removeTextNote = useCallback((id: string) => {
        commitAnnotations(prev => ({ ...prev, textNotes: prev.textNotes.filter(n => n.id !== id) }))
    }, [commitAnnotations])

    const addStickyNote = useCallback((note: StickyNoteItem) => {
        commitAnnotations(prev => ({ ...prev, stickyNotes: [...prev.stickyNotes, note] }))
    }, [commitAnnotations])

    const updateStickyNote = useCallback((id: string, text: string) => {
        setAnnotations(prev => ({
            ...prev,
            stickyNotes: prev.stickyNotes.map(n => (n.id === id ? { ...n, text } : n)),
        }))
    }, [])

    const moveStickyNote = useCallback((id: string, x: number, y: number) => {
        setAnnotations(prev => ({
            ...prev,
            stickyNotes: prev.stickyNotes.map(n => (n.id === id ? { ...n, x, y } : n)),
        }))
    }, [])

    const removeStickyNote = useCallback((id: string) => {
        commitAnnotations(prev => ({ ...prev, stickyNotes: prev.stickyNotes.filter(n => n.id !== id) }))
    }, [commitAnnotations])

    const addStamp = useCallback((stamp: StampItem) => {
        commitAnnotations(prev => ({ ...prev, stamps: [...prev.stamps, stamp] }))
    }, [commitAnnotations])

    const moveStamp = useCallback((id: string, x: number, y: number, w?: number, h?: number) => {
        setAnnotations(prev => ({
            ...prev,
            stamps: prev.stamps.map(s => (s.id === id ? { ...s, x, y, w: w ?? s.w, h: h ?? s.h } : s)),
        }))
    }, [])

    const removeStamp = useCallback((id: string) => {
        commitAnnotations(prev => ({ ...prev, stamps: prev.stamps.filter(s => s.id !== id) }))
    }, [commitAnnotations])

    const handlePickInsertImage = useCallback(async () => {
        try {
            const picked = await open({
                multiple: false,
                filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
            })
            if (!picked || Array.isArray(picked)) return
            const raw = await invoke<ArrayBuffer | number[]>('read_image_preview', { path: picked })
            const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw)
            const lower = picked.toLowerCase()
            const mime = lower.endsWith('.png') ? 'image/png' : lower.endsWith('.webp') ? 'image/webp' : 'image/jpeg'
            const dataUrl = await bytesToDataUrl(bytes, mime)
            if (dataUrl) {
                setPendingImageUrl(dataUrl)
                setAnnotateTool('image')
            }
        } catch (err) {
            setExportNotice({ type: 'err', message: String(err) })
        }
    }, [])

    const placeImage = useCallback((pageKey: string, x: number, y: number) => {
        if (!pendingImageUrl) return
        commitAnnotations(prev => ({
            ...prev,
            images: [
                ...prev.images,
                {
                    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    pageKey,
                    x,
                    y,
                    w: 0.28,
                    h: 0.2,
                    dataUrl: pendingImageUrl,
                    opacity: drawOpacity,
                },
            ],
        }))
    }, [pendingImageUrl, drawOpacity, commitAnnotations])

    const moveImage = useCallback((id: string, x: number, y: number, w?: number, h?: number) => {
        setAnnotations(prev => ({
            ...prev,
            images: prev.images.map(im => (im.id === id ? { ...im, x, y, w: w ?? im.w, h: h ?? im.h } : im)),
        }))
    }, [])

    const removeImage = useCallback((id: string) => {
        commitAnnotations(prev => ({ ...prev, images: prev.images.filter(im => im.id !== id) }))
    }, [commitAnnotations])

    const placeSignature = useCallback((pageKey: string, x: number, y: number) => {
        if (!pendingSignatureUrl) return
        commitAnnotations(prev => ({
            ...prev,
            signatures: [
                ...prev.signatures,
                {
                    id: `sig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    pageKey,
                    x,
                    y,
                    w: 0.24,
                    h: 0.08,
                    dataUrl: pendingSignatureUrl,
                },
            ],
        }))
    }, [pendingSignatureUrl, commitAnnotations])

    const moveSignature = useCallback((id: string, x: number, y: number, w?: number, h?: number) => {
        setAnnotations(prev => ({
            ...prev,
            signatures: prev.signatures.map(s => (s.id === id ? { ...s, x, y, w: w ?? s.w, h: h ?? s.h } : s)),
        }))
    }, [])

    const removeSignature = useCallback((id: string) => {
        commitAnnotations(prev => ({ ...prev, signatures: prev.signatures.filter(s => s.id !== id) }))
    }, [commitAnnotations])

    // Organize handlers (stable callbacks so React.memo on PageThumbnail skips unchanged rows)
    const rotatePage = useCallback((idx: number, delta: number) => {
        setPages(prev => prev.map((p, i) => (i === idx ? { ...p, rotation: (p.rotation + delta + 360) % 360 } : p)))
    }, [])
    const movePage = useCallback((idx: number, delta: number) => {
        setPages(prev => {
            const nextIdx = idx + delta
            if (nextIdx < 0 || nextIdx >= prev.length) return prev
            const copy = prev.slice()
            const [item] = copy.splice(idx, 1)
            copy.splice(nextIdx, 0, item)
            return copy
        }, idx + delta)
    }, [])
    const deletePage = useCallback((idx: number) => {
        setPages(prev => {
            if (prev.length <= 1) return prev
            return prev.filter((_, i) => i !== idx)
        })
    }, [])
    const reversePages = () => {
        setPages(prev => prev.slice().reverse())
    }
    const resetOrganize = () => {
        if (!primarySource) return
        setPages(() =>
            Array.from({ length: primarySource.pdfjsDoc.numPages }, (_, i) => ({
                key: `primary-${i + 1}`,
                sourceId: 'primary',
                originalPage: i + 1,
                rotation: 0,
            })),
            0,
        )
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

    const duplicateBatch = useRef(0)
    const applyDuplicateSelection = () => {
        if (pageSelection.indices.length === 0) return
        const targetSet = new Set(pageSelection.indices)
        const batch = ++duplicateBatch.current
        setPages(prev => {
            const next: PageItem[] = []
            prev.forEach((p, i) => {
                next.push(p)
                if (targetSet.has(i)) {
                    next.push({
                        ...p,
                        key: `dup-${batch}-${i}`,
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
            const img = sourceCard.querySelector('img')
            if (img?.src) return img.src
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

        const onUp = (ev?: Event) => {
            if (ev instanceof PointerEvent && ev.pointerId !== pointerId) return
            if (rafId !== null) cancelAnimationFrame(rafId)
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onUp)
            window.removeEventListener('blur', onUp)
            setDragReorder(null)
            if (!active || currentOver === fromIdx || ev?.type !== 'pointerup') return
            setPages(prev => {
                const copy = prev.slice()
                const [moved] = copy.splice(fromIdx, 1)
                copy.splice(currentOver, 0, moved)
                return copy
            }, currentOver)
        }

        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
        window.addEventListener('blur', onUp)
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
                shapes,
                textNotes,
                stickyNotes,
                stamps,
                images,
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

    const shapesByPageKey = useMemo(() => {
        const map = new Map<string, ShapeItem[]>()
        for (const s of shapes) {
            const arr = map.get(s.pageKey)
            if (arr) arr.push(s)
            else map.set(s.pageKey, [s])
        }
        return map
    }, [shapes])

    const stickiesByPageKey = useMemo(() => {
        const map = new Map<string, StickyNoteItem[]>()
        for (const n of stickyNotes) {
            const arr = map.get(n.pageKey)
            if (arr) arr.push(n)
            else map.set(n.pageKey, [n])
        }
        return map
    }, [stickyNotes])

    const stampsByPageKey = useMemo(() => {
        const map = new Map<string, StampItem[]>()
        for (const s of stamps) {
            const arr = map.get(s.pageKey)
            if (arr) arr.push(s)
            else map.set(s.pageKey, [s])
        }
        return map
    }, [stamps])

    const imagesByPageKey = useMemo(() => {
        const map = new Map<string, ImageOverlayItem[]>()
        for (const im of images) {
            const arr = map.get(im.pageKey)
            if (arr) arr.push(im)
            else map.set(im.pageKey, [im])
        }
        return map
    }, [images])

    const annotateStyle = useMemo<AnnotateStyleConfig>(
        () => ({
            color: drawColor,
            fillColor: shapeFillColor,
            strokeWidth,
            opacity: drawOpacity,
            textDraft: textNoteDraft,
            textSize: textNoteSize,
            textFontFamily,
            textBold,
            textItalic,
            textBgColor,
            stickyDraft,
            stickyColor,
            stampLabel,
            stampColor,
            stampRotation,
            pendingSignatureUrl,
            pendingImageUrl,
        }),
        [
            drawColor,
            shapeFillColor,
            strokeWidth,
            drawOpacity,
            textNoteDraft,
            textNoteSize,
            textFontFamily,
            textBold,
            textItalic,
            textBgColor,
            stickyDraft,
            stickyColor,
            stampLabel,
            stampColor,
            stampRotation,
            pendingSignatureUrl,
            pendingImageUrl,
        ],
    )

    const totalAnnotationsCount =
        strokes.length +
        shapes.length +
        textNotes.length +
        stickyNotes.length +
        stamps.length +
        images.length +
        signatures.length

    const annotateModified = totalAnnotationsCount > 0 || watermark.enabled || pageNumbers.enabled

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
                                { id: 'organize', label: 'Organize', icon: Layers },
                                { id: 'annotate', label: 'Annotate', icon: Highlighter },
                                { id: 'protect', label: 'Protect', icon: Lock },
                                { id: 'redact', label: 'Redact', icon: EyeOff },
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

                {/* Right: Status Toast + File Name + Page Counter + Zoom + Export */}
                <div className="flex items-center gap-2.5 shrink-0">
                    {exportNotice && (
                        <div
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
                        </div>
                    )}

                    {primarySource && (
                        <>
                            <StudioFileName text={primarySource.name} />
                            <span className="text-[11px] font-mono text-neutral-500 tabular-nums shrink-0">
                                <input key={activeIndex} aria-label="Go to page" title="Go to page (Enter)"
                                    defaultValue={activeIndex + 1} inputMode="numeric"
                                    style={{ width: `${Math.max(2, String(pages.length).length)}ch` }}
                                    className="bg-transparent text-right text-neutral-300 hover:bg-neutral-800 focus:bg-neutral-800"
                                    onFocus={e => e.currentTarget.select()}
                                    onBlur={e => { e.currentTarget.value = String(activeIndex + 1) }}
                                    onKeyDown={e => {
                                        if (e.key === 'Escape') e.currentTarget.blur()
                                        if (e.key !== 'Enter') return
                                        const page = Number(e.currentTarget.value)
                                        if (!Number.isInteger(page) || page < 1 || page > pages.length) {
                                            e.currentTarget.select()
                                            return
                                        }
                                        e.currentTarget.blur()
                                        scrollToPage(page - 1)
                                    }}
                                /> / {pages.length}
                            </span>
                        </>
                    )}

                    <div className="hidden sm:flex items-center gap-0.5 bg-[#161616] rounded p-0.5 font-mono text-[11px]">
                        <button
                            type="button"
                            onClick={() => changeZoom(Math.max(0.5, +(zoom - 0.15).toFixed(2)))}
                            className="p-1 rounded hover:bg-[#242424] text-neutral-400 hover:text-white"
                            title="Zoom out"
                        >
                            <ZoomOut size={13} />
                        </button>
                        <button
                            type="button"
                            onClick={() => changeZoom(1)}
                            className="px-1.5 text-neutral-300 tabular-nums hover:text-white"
                            title="Reset zoom"
                        >
                            {Math.round(zoom * 100)}%
                        </button>
                        <button
                            type="button"
                            onClick={() => changeZoom(Math.min(2.2, +(zoom + 0.15).toFixed(2)))}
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
                        className="h-7 px-3 rounded shift-action disabled:bg-[#1a1a1a] disabled:text-neutral-500 text-xs font-medium flex items-center gap-1.5 transition-none"
                    >
                        {exporting ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
                        <span>{exporting ? 'Exporting…' : 'Export PDF'}</span>
                    </button>
                </div>
            </div>

            {/* 3-Pane Body */}
            <div className="flex-1 min-h-0 flex overflow-hidden">
                {/* Left Pane: Page Thumbnails */}
                <div className="pdf-scrollbar-container w-44 shrink-0">
                <aside ref={railRef} className="h-full bg-[#0c0c0c] overflow-y-auto pdf-scrollbar p-3 space-y-3">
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
                                onSelect={scrollToPage}
                                onPointerDownReorder={startThumbnailDrag}
                                onRotate={rotatePage}
                                onMove={movePage}
                                onDelete={deletePage}
                            />
                        )
                    })}
                </aside>
                <PdfScrollbar target={railRef} />
                </div>

                {/* Center Pane: Continuous Scrollable PDF Document */}
                <div className="pdf-scrollbar-container flex-1 min-w-0">
                <main
                    ref={centerScrollRef}
                    onScroll={handleCenterScroll}
                    className="h-full min-w-0 bg-[#080808] overflow-auto pdf-scrollbar flex flex-col items-start gap-6 p-6 pb-12"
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
                                    annotateStyle={annotateStyle}
                                    solidPreview={solidPreview}
                                    textItems={textBySourcePage.get(`${pageItem.sourceId}:${pageItem.originalPage}`) ?? EMPTY_TEXT}
                                    matches={matchesByPageKey.get(pageItem.key) ?? EMPTY_MATCHES}
                                    redactions={redactionsByPageKey.get(pageItem.key) ?? EMPTY_REDACTIONS}
                                    strokes={strokesByPageKey.get(pageItem.key) ?? EMPTY_STROKES}
                                    shapes={shapesByPageKey.get(pageItem.key) ?? EMPTY_SHAPES}
                                    textNotes={notesByPageKey.get(pageItem.key) ?? EMPTY_NOTES}
                                    stickyNotes={stickiesByPageKey.get(pageItem.key) ?? EMPTY_STICKIES}
                                    stamps={stampsByPageKey.get(pageItem.key) ?? EMPTY_STAMPS}
                                    images={imagesByPageKey.get(pageItem.key) ?? EMPTY_IMAGES}
                                    signatures={sigsByPageKey.get(pageItem.key) ?? EMPTY_SIGS}
                                    watermark={watermark}
                                    pageNumbers={pageNumbers}
                                    onAddMatchRedaction={addRedactionFromMatch}
                                    onAddManualRedaction={addManualRedaction}
                                    onRemoveRedaction={removeRedaction}
                                    onSnapshotBeforeDrag={snapshotBeforeDrag}
                                    onAddStroke={addStroke}
                                    onRemoveStroke={removeStroke}
                                    onAddShape={addShape}
                                    onRemoveShape={removeShape}
                                    onAddTextNote={addTextNote}
                                    onMoveTextNote={moveTextNote}
                                    onRemoveTextNote={removeTextNote}
                                    onAddStickyNote={addStickyNote}
                                    onUpdateStickyNote={updateStickyNote}
                                    onMoveStickyNote={moveStickyNote}
                                    onRemoveStickyNote={removeStickyNote}
                                    onAddStamp={addStamp}
                                    onMoveStamp={moveStamp}
                                    onRemoveStamp={removeStamp}
                                    onPlaceImage={placeImage}
                                    onMoveImage={moveImage}
                                    onRemoveImage={removeImage}
                                    onPlaceSignature={placeSignature}
                                    onMoveSignature={moveSignature}
                                    onRemoveSignature={removeSignature}
                                    registerElement={registerPageElement}
                                />
                            )
                        })
                    )}
                </main>
                <PdfScrollbar target={centerScrollRef} />
                </div>

                {/* Right Pane: Contextual Tool Inspector */}
                <aside className="w-72 shrink-0 bg-[#0e0e0e] overflow-y-auto custom-scrollbar p-4 flex flex-col gap-4">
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
                                                    ? 'shift-action'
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
                            <div className="grid grid-cols-2 gap-1.5">
                                {(['undo', 'redo'] as const).map(type => (
                                    <button key={type} type="button"
                                        disabled={!organization[type].length}
                                        onClick={() => dispatchPages({ type })}
                                        title={type === 'undo' ? 'Undo (Ctrl+Z)' : 'Redo (Ctrl+Shift+Z)'}
                                        className="py-1.5 rounded-lg bg-[#141414] hover:bg-[#1c1c1c] disabled:opacity-35 text-xs flex items-center justify-center gap-1.5">
                                        {type === 'undo' ? <><Undo2 size={13} /> Undo</> : <><Redo2 size={13} /> Redo</>}
                                        {!!organization[type].length && <span className="text-[10px] font-mono text-neutral-500">({organization[type].length})</span>}
                                    </button>
                                ))}
                            </div>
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
                        <div className="space-y-3.5">
                            {/* Undo / Redo + Revert to Original */}
                            <div className="space-y-2">
                                <div className="grid grid-cols-2 gap-1.5">
                                    <button
                                        type="button"
                                        onClick={undoAnnotations}
                                        disabled={undoStack.length === 0}
                                        title="Undo (Ctrl+Z)"
                                        className="py-1.5 px-2.5 rounded-lg bg-[#141414] hover:bg-[#1c1c1c] disabled:opacity-35 text-xs text-neutral-200 flex items-center justify-center gap-1.5 transition-none"
                                    >
                                        <Undo2 size={13} />
                                        <span>Undo</span>
                                        {undoStack.length > 0 && (
                                            <span className="text-[10px] font-mono text-neutral-500 tabular-nums">({undoStack.length})</span>
                                        )}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={redoAnnotations}
                                        disabled={redoStack.length === 0}
                                        title="Redo (Ctrl+Shift+Z)"
                                        className="py-1.5 px-2.5 rounded-lg bg-[#141414] hover:bg-[#1c1c1c] disabled:opacity-35 text-xs text-neutral-200 flex items-center justify-center gap-1.5 transition-none"
                                    >
                                        <Redo2 size={13} />
                                        <span>Redo</span>
                                        {redoStack.length > 0 && (
                                            <span className="text-[10px] font-mono text-neutral-500 tabular-nums">({redoStack.length})</span>
                                        )}
                                    </button>
                                </div>

                                {!confirmAnnotateRevert ? (
                                    <button
                                        type="button"
                                        onClick={() => setConfirmAnnotateRevert(true)}
                                        disabled={!annotateModified}
                                        className="w-full py-2 px-3 rounded-lg bg-[#141414] hover:bg-[#1c1c1c] disabled:opacity-35 text-xs text-neutral-300 hover:text-white flex items-center justify-center gap-1.5 transition-none"
                                    >
                                        <Undo2 size={13} />
                                        <span>Revert to original</span>
                                    </button>
                                ) : (
                                    <div className="rounded-lg bg-[#1c1313] p-2.5 space-y-2">
                                        <p className="text-[11px] text-neutral-200 text-center">
                                            Are you sure? All annotations will be cleared.
                                        </p>
                                        <div className="grid grid-cols-2 gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => setConfirmAnnotateRevert(false)}
                                                className="py-1.5 rounded bg-[#1f1f1f] hover:bg-[#2a2a2a] text-[11px] text-neutral-300 transition-none"
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                type="button"
                                                onClick={revertAnnotationsToOriginal}
                                                className="py-1.5 rounded bg-red-600/85 hover:bg-red-500 text-[11px] text-white font-medium transition-none"
                                            >
                                                Yes, revert
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Advanced Tool Palette */}
                            <div className="bg-[#141414] rounded-lg p-3.5 space-y-3">
                                <div className="flex items-center justify-between">
                                    <span className="text-[11px] font-medium text-neutral-400">Tools</span>
                                    {totalAnnotationsCount > 0 && (
                                        <span className="text-[10px] font-mono text-neutral-500 tabular-nums">
                                            {totalAnnotationsCount} {totalAnnotationsCount === 1 ? 'item' : 'items'}
                                        </span>
                                    )}
                                </div>

                                <div className="grid grid-cols-4 gap-1.5">
                                    {(
                                        [
                                            { id: 'select', label: 'Move', icon: MousePointer2 },
                                            { id: 'pen', label: 'Pen', icon: PenTool },
                                            { id: 'highlight', label: 'Mark', icon: Highlighter },
                                            { id: 'eraser', label: 'Erase', icon: Eraser },
                                            { id: 'rect', label: 'Rect', icon: Square },
                                            { id: 'ellipse', label: 'Circle', icon: Circle },
                                            { id: 'line', label: 'Line', icon: Minus },
                                            { id: 'arrow', label: 'Arrow', icon: ArrowUpRight },
                                            { id: 'text', label: 'Text', icon: Type },
                                            { id: 'sticky', label: 'Note', icon: MessageSquare },
                                            { id: 'stamp', label: 'Stamp', icon: Stamp },
                                            { id: 'image', label: 'Image', icon: ImagePlus },
                                        ] as const
                                    ).map(t => {
                                        const Icon = t.icon
                                        return (
                                            <button
                                                key={t.id}
                                                type="button"
                                                onClick={() => {
                                                    setAnnotateTool(t.id)
                                                    if (t.id === 'highlight') {
                                                        if (!HIGHLIGHT_COLORS.includes(drawColor)) setDrawColor(HIGHLIGHT_COLORS[0])
                                                        setStrokeWidth(w => (w < 10 ? 18 : w))
                                                        setDrawOpacity(o => (o > 0.5 ? 0.35 : o))
                                                    } else if (t.id === 'pen' || t.id === 'rect' || t.id === 'ellipse' || t.id === 'line' || t.id === 'arrow' || t.id === 'text') {
                                                        if (HIGHLIGHT_COLORS.includes(drawColor) && !PEN_COLORS.includes(drawColor)) {
                                                            setDrawColor(PEN_COLORS[0])
                                                        }
                                                        if (strokeWidth > 14) setStrokeWidth(3)
                                                        if (drawOpacity < 0.5) setDrawOpacity(0.95)
                                                    }
                                                    if (t.id === 'image' && !pendingImageUrl) {
                                                        void handlePickInsertImage()
                                                    }
                                                }}
                                                className={`py-2 rounded flex flex-col items-center gap-1 text-[10px] transition-none ${
                                                    annotateTool === t.id
                                                        ? 'bg-[#2a2a2a] text-white font-medium'
                                                        : 'bg-[#1c1c1c] hover:bg-[#242424] text-neutral-400'
                                                }`}
                                            >
                                                <Icon size={13} />
                                                <span>{t.label}</span>
                                            </button>
                                        )
                                    })}
                                </div>

                                {annotateTool === 'select' && (
                                    <p className="text-[10px] text-neutral-500 leading-relaxed pt-0.5">
                                        Drag any text, sticky note, stamp, image, or signature to reposition. Drag blue corners to resize.
                                    </p>
                                )}

                                {annotateTool === 'eraser' && (
                                    <p className="text-[10px] text-neutral-500 leading-relaxed pt-0.5">
                                        Click any stroke, shape, text, sticky note, stamp, image, or signature on a page to erase it.
                                    </p>
                                )}

                                {/* Color Swatches + Custom Color Picker */}
                                {(annotateTool === 'pen' ||
                                    annotateTool === 'highlight' ||
                                    annotateTool === 'rect' ||
                                    annotateTool === 'ellipse' ||
                                    annotateTool === 'line' ||
                                    annotateTool === 'arrow' ||
                                    annotateTool === 'text') && (
                                    <div className="space-y-2 pt-1">
                                        <div className="flex items-center justify-between">
                                            <span className="text-[11px] text-neutral-400">Color</span>
                                            <div className="flex items-center gap-1.5 flex-wrap justify-end">
                                                {(annotateTool === 'highlight' ? HIGHLIGHT_COLORS : PEN_COLORS).map(c => (
                                                    <button
                                                        key={c}
                                                        type="button"
                                                        onClick={() => setDrawColor(c)}
                                                        style={{ backgroundColor: c }}
                                                        className={`w-4 h-4 rounded-full ${
                                                            drawColor === c ? 'ring-2 ring-white ring-offset-1 ring-offset-[#141414]' : ''
                                                        }`}
                                                    />
                                                ))}
                                                <label
                                                    title="Custom color"
                                                    className="w-4 h-4 rounded-full bg-gradient-to-tr from-red-500 via-emerald-400 to-blue-500 cursor-pointer overflow-hidden flex items-center justify-center"
                                                >
                                                    <input
                                                        type="color"
                                                        value={drawColor}
                                                        onChange={e => setDrawColor(e.target.value)}
                                                        className="opacity-0 w-0 h-0"
                                                    />
                                                </label>
                                            </div>
                                        </div>

                                        {/* Fill Toggle for Rect / Circle */}
                                        {(annotateTool === 'rect' || annotateTool === 'ellipse') && (
                                            <div className="flex items-center justify-between">
                                                <span className="text-[11px] text-neutral-400">Fill</span>
                                                <div className="flex items-center gap-1.5">
                                                    <button
                                                        type="button"
                                                        onClick={() => setShapeFillColor(null)}
                                                        className={`px-2 py-0.5 rounded text-[10px] ${
                                                            shapeFillColor === null ? 'bg-[#2a2a2a] text-white' : 'bg-[#1c1c1c] text-neutral-400'
                                                        }`}
                                                    >
                                                        None
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => setShapeFillColor(drawColor)}
                                                        className={`px-2 py-0.5 rounded text-[10px] ${
                                                            shapeFillColor !== null ? 'bg-[#2a2a2a] text-white' : 'bg-[#1c1c1c] text-neutral-400'
                                                        }`}
                                                    >
                                                        Solid
                                                    </button>
                                                    {shapeFillColor !== null && (
                                                        <input
                                                            type="color"
                                                            value={shapeFillColor}
                                                            onChange={e => setShapeFillColor(e.target.value)}
                                                            className="w-5 h-5 rounded bg-transparent cursor-pointer"
                                                        />
                                                    )}
                                                </div>
                                            </div>
                                        )}

                                        {/* Stroke Width */}
                                        {(annotateTool === 'pen' ||
                                            annotateTool === 'highlight' ||
                                            annotateTool === 'rect' ||
                                            annotateTool === 'ellipse' ||
                                            annotateTool === 'line' ||
                                            annotateTool === 'arrow') && (
                                            <div className="flex items-center justify-between text-[11px] text-neutral-400">
                                                <span>Thickness ({strokeWidth}px)</span>
                                                <input
                                                    type="range"
                                                    min={annotateTool === 'highlight' ? 8 : 1}
                                                    max={annotateTool === 'highlight' ? 36 : 14}
                                                    value={strokeWidth}
                                                    onChange={e => setStrokeWidth(Number(e.target.value))}
                                                    className="w-24 accent-blue-400"
                                                />
                                            </div>
                                        )}

                                        {/* Opacity */}
                                        <div className="flex items-center justify-between text-[11px] text-neutral-400">
                                            <span>Opacity ({Math.round(drawOpacity * 100)}%)</span>
                                            <input
                                                type="range"
                                                min={0.1}
                                                max={1}
                                                step={0.05}
                                                value={drawOpacity}
                                                onChange={e => setDrawOpacity(Number(e.target.value))}
                                                className="w-24 accent-blue-400"
                                            />
                                        </div>
                                    </div>
                                )}

                                {/* Advanced Text Controls */}
                                {annotateTool === 'text' && (
                                    <div className="space-y-2 pt-1">
                                        <input
                                            type="text"
                                            value={textNoteDraft}
                                            onChange={e => setTextNoteDraft(e.target.value)}
                                            placeholder="Type text, then click on page…"
                                            className="w-full bg-[#1b1b1b] focus:bg-[#222] rounded-md px-2.5 py-1.5 text-xs text-white placeholder-neutral-500 focus:outline-none select-text"
                                        />
                                        <div className="flex items-center gap-1">
                                            {(['sans', 'serif', 'mono'] as const).map(fam => (
                                                <button
                                                    key={fam}
                                                    type="button"
                                                    onClick={() => setTextFontFamily(fam)}
                                                    className={`flex-1 py-1 rounded text-[10px] capitalize ${
                                                        textFontFamily === fam ? 'bg-[#2a2a2a] text-white' : 'bg-[#1c1c1c] text-neutral-400'
                                                    }`}
                                                >
                                                    {fam}
                                                </button>
                                            ))}
                                            <button
                                                type="button"
                                                onClick={() => setTextBold(b => !b)}
                                                title="Bold"
                                                className={`p-1.5 rounded ${textBold ? 'bg-[#2a2a2a] text-white' : 'bg-[#1c1c1c] text-neutral-400'}`}
                                            >
                                                <Bold size={11} />
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setTextItalic(i => !i)}
                                                title="Italic"
                                                className={`p-1.5 rounded ${textItalic ? 'bg-[#2a2a2a] text-white' : 'bg-[#1c1c1c] text-neutral-400'}`}
                                            >
                                                <Italic size={11} />
                                            </button>
                                        </div>
                                        <div className="flex items-center justify-between text-[11px] text-neutral-400">
                                            <span>Size ({textNoteSize}pt)</span>
                                            <input
                                                type="range"
                                                min={8}
                                                max={48}
                                                value={textNoteSize}
                                                onChange={e => setTextNoteSize(Number(e.target.value))}
                                                className="w-24 accent-blue-400"
                                            />
                                        </div>
                                        <div className="flex items-center justify-between text-[11px] text-neutral-400">
                                            <span>Backdrop</span>
                                            <div className="flex items-center gap-1">
                                                {(
                                                    [
                                                        { label: 'None', value: null },
                                                        { label: 'White', value: '#ffffff' },
                                                        { label: 'Yellow', value: '#fef08a' },
                                                        { label: 'Dark', value: '#18181b' },
                                                    ] as const
                                                ).map(bg => (
                                                    <button
                                                        key={bg.label}
                                                        type="button"
                                                        onClick={() => setTextBgColor(bg.value)}
                                                        className={`px-1.5 py-0.5 rounded text-[10px] ${
                                                            textBgColor === bg.value ? 'bg-[#2a2a2a] text-white' : 'bg-[#1c1c1c] text-neutral-400'
                                                        }`}
                                                    >
                                                        {bg.label}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* Sticky Note Controls */}
                                {annotateTool === 'sticky' && (
                                    <div className="space-y-2 pt-1">
                                        <textarea
                                            rows={2}
                                            value={stickyDraft}
                                            onChange={e => setStickyDraft(e.target.value)}
                                            placeholder="Note text, then click page to pin…"
                                            className="w-full bg-[#1b1b1b] focus:bg-[#222] rounded-md px-2.5 py-1.5 text-xs text-white placeholder-neutral-500 focus:outline-none resize-none select-text"
                                        />
                                        <div className="flex items-center justify-between">
                                            <span className="text-[11px] text-neutral-400">Note color</span>
                                            <div className="flex items-center gap-1.5">
                                                {STICKY_COLORS.map(c => (
                                                    <button
                                                        key={c}
                                                        type="button"
                                                        onClick={() => setStickyColor(c)}
                                                        style={{ backgroundColor: c }}
                                                        className={`w-5 h-5 rounded-full ${
                                                            stickyColor === c ? 'ring-2 ring-white ring-offset-1 ring-offset-[#141414]' : ''
                                                        }`}
                                                    />
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                )}

                                {/* Stamp Controls */}
                                {annotateTool === 'stamp' && (
                                    <div className="space-y-2.5 pt-1">
                                        <div className="flex flex-wrap gap-1">
                                            {STAMP_PRESETS.map(preset => (
                                                <button
                                                    key={preset.label}
                                                    type="button"
                                                    onClick={() => {
                                                        setStampLabel(preset.label)
                                                        setStampColor(preset.color)
                                                    }}
                                                    style={{ color: preset.color }}
                                                    className={`px-2 py-1 rounded text-[10px] font-bold tracking-wider ${
                                                        stampLabel === preset.label ? 'bg-[#2a2a2a]' : 'bg-[#1c1c1c] hover:bg-[#242424]'
                                                    }`}
                                                >
                                                    {preset.label}
                                                </button>
                                            ))}
                                        </div>
                                        <input
                                            type="text"
                                            value={stampLabel}
                                            onChange={e => setStampLabel(e.target.value)}
                                            placeholder="Custom stamp label…"
                                            className="w-full bg-[#1b1b1b] focus:bg-[#222] rounded-md px-2.5 py-1.5 text-xs text-white uppercase placeholder-neutral-500 focus:outline-none select-text"
                                        />
                                        <div className="flex items-center justify-between text-[11px] text-neutral-400">
                                            <span>Angle ({stampRotation}°)</span>
                                            <input
                                                type="range"
                                                min={-30}
                                                max={30}
                                                step={2}
                                                value={stampRotation}
                                                onChange={e => setStampRotation(Number(e.target.value))}
                                                className="w-24 accent-blue-400"
                                            />
                                        </div>
                                        <p className="text-[10px] text-neutral-500">Click anywhere on a page to stamp, then drag or resize.</p>
                                    </div>
                                )}

                                {/* Insert Image Controls */}
                                {annotateTool === 'image' && (
                                    <div className="space-y-2 pt-1">
                                        {pendingImageUrl && (
                                            <div className="h-16 rounded bg-[#0c0c0c] p-1.5 flex items-center justify-center">
                                                <img src={pendingImageUrl} alt="Selected" className="max-h-full max-w-full object-contain" />
                                            </div>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => void handlePickInsertImage()}
                                            className="w-full py-1.5 px-2.5 rounded bg-[#1c1c1c] hover:bg-[#262626] text-[11px] text-neutral-200"
                                        >
                                            {pendingImageUrl ? 'Choose another image…' : 'Pick image from disk…'}
                                        </button>
                                        {pendingImageUrl && (
                                            <div className="space-y-1.5">
                                                <div className="flex items-center justify-between text-[11px] text-neutral-400">
                                                    <span>Opacity ({Math.round(drawOpacity * 100)}%)</span>
                                                    <input
                                                        type="range"
                                                        min={0.15}
                                                        max={1}
                                                        step={0.05}
                                                        value={drawOpacity}
                                                        onChange={e => setDrawOpacity(Number(e.target.value))}
                                                        className="w-24 accent-blue-400"
                                                    />
                                                </div>
                                                <p className="text-[10px] text-neutral-500">Click anywhere on a page to place, then drag or resize.</p>
                                            </div>
                                        )}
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
                                        className={`w-9 h-5 rounded-full relative ${watermark.enabled ? 'shift-action [&>span]:bg-blue-300' : 'bg-[#242424]'}`}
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
                                        className={`w-9 h-5 rounded-full relative ${pageNumbers.enabled ? 'shift-action [&>span]:bg-blue-300' : 'bg-[#242424]'}`}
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

                    {mode === 'annotate' && (
                        <div className="bg-[#141414] rounded-lg p-3.5 mt-4 space-y-2.5">
                            <div className="flex items-center gap-2 text-xs font-medium text-neutral-200"><Signature size={14} /> Signatures</div>
                            <button type="button" onClick={() => { setDeleteSignature(null); setShowSignatureModal(true) }} className="w-full py-2 rounded bg-[#222] hover:bg-[#2b2b2b] text-xs text-neutral-200">Create signature…</button>
                            {savedSignatures.length > 0 && <div className="space-y-2 max-h-40 overflow-y-auto custom-scrollbar pr-1">
                                <p className="text-[10px] text-neutral-400">Saved on this device</p>
                                {savedSignatures.map((url, index) => <div key={`${index}-${url.slice(-24)}`} className="group flex items-center gap-2">
                                    <button type="button" onClick={() => { setPendingSignatureUrl(url); setAnnotateTool('sign') }} aria-label={`Use saved signature ${index + 1}`} aria-pressed={annotateTool === 'sign' && pendingSignatureUrl === url} className={`flex-1 h-12 bg-white rounded p-1 ${annotateTool === 'sign' && pendingSignatureUrl === url ? 'ring-2 ring-blue-400' : ''}`}>
                                        <img src={url} alt="" className="w-full h-full object-contain" />
                                    </button>
                                    <button type="button" title="Hide signature from this list" aria-label={`Hide signature ${index + 1}`} onClick={() => { if (!keepDrawing(url)) { setSignatureError('Could not preserve this drawing. Free up device storage and try again.'); return } updateSavedSignatures(savedSignatures.filter((_, i) => i !== index)); if (pendingSignatureUrl === url) { setPendingSignatureUrl(null); setAnnotateTool('select') } }} className="p-2 rounded text-neutral-400 hover:text-white hover:bg-[#262626] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-[768px]:opacity-100"><X size={14}/></button>
                                    <button type="button" title="Delete signature permanently" aria-label={`Delete saved signature ${index + 1}`} onClick={() => { setDeleteSignature(url); setShowSignatureModal(true) }} className="p-2 rounded text-neutral-400 hover:text-red-300 hover:bg-[#262626] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-[768px]:opacity-100"><Trash2 size={14}/></button>
                                </div>)}
                            </div>}
                            {signatureError && <p role="alert" className="text-xs text-red-300">{signatureError}</p>}
                            {pendingSignatureUrl && <div className="space-y-2">
                                {!savedSignatures.includes(pendingSignatureUrl) && <div className="group flex items-center gap-2"><div className="flex-1 h-12 rounded bg-white p-1"><img src={pendingSignatureUrl} alt="Selected signature" className="w-full h-full object-contain"/></div><button type="button" aria-label="Hide selected signature" title="Hide selected signature" onClick={() => { setPendingSignatureUrl(null); setAnnotateTool('select') }} className="p-2 rounded text-neutral-400 hover:text-white hover:bg-[#262626] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-[768px]:opacity-100"><X size={14}/></button></div>}
                                <button type="button" onClick={() => setAnnotateTool('sign')} aria-pressed={annotateTool === 'sign'} className={`w-full py-2 rounded text-xs ${annotateTool === 'sign' ? 'bg-blue-900/40 text-blue-200' : 'bg-[#222] text-neutral-200'}`}>Place signature</button>
                                {annotateTool === 'sign' && <p className="text-[11px] text-neutral-400">Click a page to place it. Drag to move or resize.</p>}
                            </div>}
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
                                        className={`w-9 h-5 rounded-full relative shrink-0 ${protect.stripMetadata ? 'shift-action [&>span]:bg-blue-300' : 'bg-[#242424]'}`}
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
                                        className={`w-9 h-5 rounded-full relative shrink-0 ${protect.flattenAll ? 'shift-action [&>span]:bg-blue-300' : 'bg-[#242424]'}`}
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
                </aside>
            </div>

            {/* Apple-style floating thumbnail preview while dragging */}
            {dragReorder && (
                <div
                    ref={dragGhostRef}
                    style={{
                        transform: `translate3d(${dragReorder.startX + 14}px, ${dragReorder.startY - 24}px, 0)`,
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
                    history={drawingHistory}
                    initialDelete={deleteSignature}
                    onKeepDrawing={keepDrawing}
                    onDeleteDrawing={url => {
                        const oldHistory = localStorage.getItem('shift.signatureDrawings.v1')
                        const oldSaved = localStorage.getItem('shift.savedSignatures.v1')
                        const nextHistory = drawingHistory.filter(item => item !== url)
                        const nextSaved = savedSignatures.filter(item => item !== url)
                        try {
                            localStorage.setItem('shift.signatureDrawings.v1', JSON.stringify(nextHistory))
                            localStorage.setItem('shift.savedSignatures.v1', JSON.stringify(nextSaved))
                        } catch {
                            try {
                                if (oldHistory === null) localStorage.removeItem('shift.signatureDrawings.v1')
                                else localStorage.setItem('shift.signatureDrawings.v1', oldHistory)
                                if (oldSaved === null) localStorage.removeItem('shift.savedSignatures.v1')
                                else localStorage.setItem('shift.savedSignatures.v1', oldSaved)
                            } catch { /* Storage may be unavailable. */ }
                            return false
                        }
                        setDrawingHistory(nextHistory)
                        setSavedSignatures(nextSaved)
                        if (pendingSignatureUrl === url) { setPendingSignatureUrl(null); setAnnotateTool('select') }
                        return true
                    }}
                    onCreate={(dataUrl, saveDrawing) => {
                        if (saveDrawing) {
                            if (savedSignatures.includes(dataUrl)) setSignatureError('')
                            else if (savedSignatures.length >= 20) setSignatureError('You can show up to 20 drawings. Hide one to make room.')
                            else updateSavedSignatures([...savedSignatures, dataUrl])
                        }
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
