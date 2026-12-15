import type * as pdfjsLib from 'pdfjs-dist'

export type StudioMode = 'redact' | 'organize' | 'annotate' | 'protect'
export type PageScope = 'current' | 'all' | 'odd' | 'even' | 'custom'
export type AnnotateTool =
    | 'select'
    | 'pen'
    | 'highlight'
    | 'rect'
    | 'ellipse'
    | 'line'
    | 'arrow'
    | 'text'
    | 'sticky'
    | 'stamp'
    | 'image'
    | 'sign'
    | 'eraser'
export type ShapeKind = 'rect' | 'ellipse' | 'line' | 'arrow'
export type TextFontFamily = 'sans' | 'serif' | 'mono'
export type CompressLevel = 'none' | 'low' | 'balanced' | 'extreme'
export type PageNumberPosition =
    | 'bottom-center'
    | 'bottom-right'
    | 'bottom-left'
    | 'top-center'
    | 'top-right'
export type PageNumberFormat = 'n' | 'n-of-total' | 'page-n-of-total'

export interface PdfSourceDoc {
    id: string
    path: string
    name: string
    bytes: Uint8Array
    pdfjsDoc: pdfjsLib.PDFDocumentProxy
    loadingTask: pdfjsLib.PDFDocumentLoadingTask
}

export interface PageItem {
    key: string
    sourceId: string
    originalPage: number // 1-based page number in source PDF
    rotation: number // additional degrees: 0, 90, 180, 270
}

export interface RedactionBox {
    id: string
    pageKey: string
    x: number // normalized 0..1 relative to rendered page viewport
    y: number
    w: number
    h: number
    label?: string
}

export interface TextItemBox {
    sourceId: string
    originalPage: number
    text: string
    x: number
    y: number
    w: number
    h: number
}

export interface SearchMatch {
    id: string
    pageKey: string
    displayPage: number // 1-based display index
    text: string
    x: number
    y: number
    w: number
    h: number
}

export interface StrokeItem {
    id: string
    pageKey: string
    tool: 'pen' | 'highlight'
    color: string
    width: number // normalized fraction of page width (~0.003 for pen, ~0.022 for highlight)
    opacity: number // 0.1..1
    points: { x: number; y: number }[]
}

export interface ShapeItem {
    id: string
    pageKey: string
    kind: ShapeKind
    x1: number // normalized 0..1
    y1: number
    x2: number
    y2: number
    color: string
    fillColor: string | null
    strokeWidth: number // normalized fraction of page width (~0.002..0.015)
    opacity: number // 0.1..1
}

export interface TextNoteItem {
    id: string
    pageKey: string
    x: number
    y: number
    text: string
    color: string
    fontSize: number // pt
    fontFamily: TextFontFamily
    bold: boolean
    italic: boolean
    bgColor: string | null
    opacity: number
}

export interface StickyNoteItem {
    id: string
    pageKey: string
    x: number
    y: number
    text: string
    color: string
}

export interface StampItem {
    id: string
    pageKey: string
    x: number
    y: number
    w: number
    h: number
    label: string
    color: string
    rotation: number // degrees, e.g. -12
}

export interface ImageOverlayItem {
    id: string
    pageKey: string
    x: number
    y: number
    w: number
    h: number
    dataUrl: string
    opacity: number
}

export interface SignatureItem {
    id: string
    pageKey: string
    x: number
    y: number
    w: number
    h: number
    dataUrl: string
}

export interface AnnotationSnapshot {
    strokes: StrokeItem[]
    shapes: ShapeItem[]
    textNotes: TextNoteItem[]
    stickyNotes: StickyNoteItem[]
    stamps: StampItem[]
    images: ImageOverlayItem[]
    signatures: SignatureItem[]
}

export interface WatermarkConfig {
    enabled: boolean
    text: string
    opacity: number // 0.05..0.6
    fontSize: number // 24..96
    angle: number // -60..60
    color: string
}

export interface PageNumberConfig {
    enabled: boolean
    position: PageNumberPosition
    format: PageNumberFormat
    startAt: number
}

export interface ProtectConfig {
    userPassword: string
    ownerPassword: string
    compressLevel: CompressLevel
    stripMetadata: boolean
    flattenAll: boolean
}

export const STAMP_PRESETS: { label: string; color: string }[] = [
    { label: 'APPROVED', color: '#16a34a' },
    { label: 'CONFIDENTIAL', color: '#dc2626' },
    { label: 'DRAFT', color: '#2563eb' },
    { label: 'FINAL', color: '#059669' },
    { label: 'REVIEWED', color: '#7c3aed' },
    { label: 'URGENT', color: '#ea580c' },
    { label: 'VOID', color: '#525252' },
]

export const PRIVACY_PATTERNS: { id: string; label: string; regex: RegExp }[] = [
    { id: 'ssn', label: 'SSN', regex: /\b\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/ },
    { id: 'email', label: 'Email', regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
    { id: 'phone', label: 'Phone', regex: /\b(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]?\d{3}[-.\s]?\d{4}\b/ },
    { id: 'card', label: 'Card #', regex: /\b(?:\d{4}[-\s]?){3}\d{4}\b/ },
]

export function parsePageSelection(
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

export function formatPageNumberLabel(
    format: PageNumberFormat,
    pageNum: number,
    total: number,
): string {
    switch (format) {
        case 'n':
            return String(pageNum)
        case 'n-of-total':
            return `${pageNum} / ${total}`
        case 'page-n-of-total':
            return `Page ${pageNum} of ${total}`
    }
}
