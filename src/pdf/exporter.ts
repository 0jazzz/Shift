import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib'
import {
    formatPageNumberLabel,
    type PageItem,
    type PageNumberConfig,
    type PdfSourceDoc,
    type RedactionBox,
    type SignatureItem,
    type StrokeItem,
    type TextNoteItem,
    type WatermarkConfig,
} from './types'

function hexToRgb(hex: string) {
    const clean = hex.replace('#', '')
    const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean
    const num = parseInt(full, 16)
    if (Number.isNaN(num)) return rgb(0.1, 0.1, 0.1)
    return rgb(((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255)
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image()
        img.onload = () => resolve(img)
        img.onerror = reject
        img.src = dataUrl
    })
}

async function dataUrlToBytes(dataUrl: string): Promise<Uint8Array> {
    const res = await fetch(dataUrl)
    return new Uint8Array(await res.arrayBuffer())
}

export interface ExportPdfParams {
    sources: Map<string, PdfSourceDoc>
    pages: PageItem[]
    redactions: RedactionBox[]
    strokes: StrokeItem[]
    textNotes: TextNoteItem[]
    signatures: SignatureItem[]
    watermark: WatermarkConfig
    pageNumbers: PageNumberConfig
    stripMetadata: boolean
    flattenAll: boolean
    onlyIndices?: number[]
}

/**
 * Builds the exported PDF locally using pdf-lib + pdfjs-dist.
 * - Any page with redactions (or when flattenAll is enabled) is rasterized at high DPI
 *   with black redactions & overlays burned directly into pixels so underlying text is
 *   physically destroyed and unrecoverable.
 * - Unredacted pages preserve full vector quality via pdf-lib page copying.
 */
export async function buildExportedPdf(params: ExportPdfParams): Promise<Uint8Array> {
    const {
        sources,
        pages,
        redactions,
        strokes,
        textNotes,
        signatures,
        watermark,
        pageNumbers,
        stripMetadata,
        flattenAll,
        onlyIndices,
    } = params

    const targetPages = onlyIndices
        ? onlyIndices.map(i => pages[i]).filter((p): p is PageItem => Boolean(p))
        : pages

    if (targetPages.length === 0) {
        throw new Error('No pages selected to export.')
    }

    const outDoc = await PDFDocument.create()
    const helvetica = await outDoc.embedFont(StandardFonts.Helvetica)
    const helveticaBold = await outDoc.embedFont(StandardFonts.HelveticaBold)

    // Lazily load pdf-lib source documents only for vector-copied pages
    const libDocs = new Map<string, PDFDocument>()
    const getLibDoc = async (sourceId: string) => {
        const cached = libDocs.get(sourceId)
        if (cached) return cached
        const src = sources.get(sourceId)
        if (!src) throw new Error('Missing source PDF document.')
        const loaded = await PDFDocument.load(src.bytes, { ignoreEncryption: true })
        libDocs.set(sourceId, loaded)
        return loaded
    }

    const totalOut = targetPages.length

    for (let idx = 0; idx < targetPages.length; idx++) {
        const pageItem = targetPages[idx]
        const src = sources.get(pageItem.sourceId)
        if (!src) continue

        const pageRedactions = redactions.filter(r => r.pageKey === pageItem.key)
        const pageStrokes = strokes.filter(s => s.pageKey === pageItem.key)
        const pageNotes = textNotes.filter(n => n.pageKey === pageItem.key)
        const pageSigs = signatures.filter(s => s.pageKey === pageItem.key)
        const mustFlatten = flattenAll || pageRedactions.length > 0

        const pdfjsPage = await src.pdfjsDoc.getPage(pageItem.originalPage)
        const effectiveRot = (pdfjsPage.rotate + pageItem.rotation) % 360
        const baseViewport = pdfjsPage.getViewport({ scale: 1, rotation: effectiveRot })

        if (mustFlatten) {
            // Render page to offscreen HiDPI canvas (~180 DPI) and permanently burn in all redactions & annotations
            const renderScale = 2.5
            const viewport = pdfjsPage.getViewport({ scale: renderScale, rotation: effectiveRot })
            const canvas = document.createElement('canvas')
            canvas.width = Math.max(1, Math.floor(viewport.width))
            canvas.height = Math.max(1, Math.floor(viewport.height))
            const ctx = canvas.getContext('2d')
            if (!ctx) throw new Error('Could not initialize canvas context for flattening.')

            ctx.fillStyle = '#ffffff'
            ctx.fillRect(0, 0, canvas.width, canvas.height)
            await pdfjsPage.render({ canvasContext: ctx, viewport, canvas }).promise

            // 1. Burn freehand strokes & highlights
            for (const stroke of pageStrokes) {
                if (stroke.points.length < 2) continue
                ctx.save()
                ctx.strokeStyle = stroke.color
                ctx.lineWidth = Math.max(2, stroke.width * canvas.width)
                ctx.lineCap = 'round'
                ctx.lineJoin = 'round'
                ctx.globalAlpha = stroke.tool === 'highlight' ? 0.35 : 0.95
                ctx.beginPath()
                ctx.moveTo(stroke.points[0].x * canvas.width, stroke.points[0].y * canvas.height)
                for (let i = 1; i < stroke.points.length; i++) {
                    ctx.lineTo(stroke.points[i].x * canvas.width, stroke.points[i].y * canvas.height)
                }
                ctx.stroke()
                ctx.restore()
            }

            // 2. Burn text notes
            for (const note of pageNotes) {
                ctx.save()
                ctx.fillStyle = note.color
                ctx.font = `600 ${Math.round(note.fontSize * renderScale)}px sans-serif`
                ctx.textBaseline = 'top'
                ctx.fillText(note.text, note.x * canvas.width, note.y * canvas.height)
                ctx.restore()
            }

            // 3. Burn signatures
            for (const sig of pageSigs) {
                try {
                    const img = await loadImage(sig.dataUrl)
                    ctx.drawImage(
                        img,
                        sig.x * canvas.width,
                        sig.y * canvas.height,
                        sig.w * canvas.width,
                        sig.h * canvas.height,
                    )
                } catch { /* skip broken signature */ }
            }

            // 4. Burn watermark
            if (watermark.enabled && watermark.text.trim()) {
                ctx.save()
                ctx.translate(canvas.width / 2, canvas.height / 2)
                ctx.rotate((watermark.angle * Math.PI) / 180)
                ctx.globalAlpha = watermark.opacity
                ctx.fillStyle = watermark.color
                ctx.font = `700 ${Math.round(watermark.fontSize * renderScale)}px sans-serif`
                ctx.textAlign = 'center'
                ctx.textBaseline = 'middle'
                ctx.fillText(watermark.text, 0, 0)
                ctx.restore()
            }

            // 5. Burn page numbers
            if (pageNumbers.enabled) {
                const label = formatPageNumberLabel(pageNumbers.format, pageNumbers.startAt + idx, totalOut)
                const pad = 24 * renderScale
                ctx.save()
                ctx.fillStyle = '#333333'
                ctx.font = `500 ${Math.round(11 * renderScale)}px sans-serif`
                ctx.textBaseline = 'middle'
                let x = canvas.width / 2
                let y = canvas.height - pad
                ctx.textAlign = 'center'
                if (pageNumbers.position === 'bottom-left') { x = pad; ctx.textAlign = 'left' }
                else if (pageNumbers.position === 'bottom-right') { x = canvas.width - pad; ctx.textAlign = 'right' }
                else if (pageNumbers.position === 'top-center') { y = pad }
                else if (pageNumbers.position === 'top-right') { x = canvas.width - pad; y = pad; ctx.textAlign = 'right' }
                ctx.fillText(label, x, y)
                ctx.restore()
            }

            // 6. Burn solid black redactions LAST so nothing ever bleeds on top
            ctx.fillStyle = '#000000'
            for (const box of pageRedactions) {
                ctx.fillRect(
                    box.x * canvas.width,
                    box.y * canvas.height,
                    box.w * canvas.width,
                    box.h * canvas.height,
                )
            }

            const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.92)
            const jpegBytes = await dataUrlToBytes(jpegDataUrl)
            const embedded = await outDoc.embedJpg(jpegBytes)
            const outPage = outDoc.addPage([baseViewport.width, baseViewport.height])
            outPage.drawImage(embedded, {
                x: 0,
                y: 0,
                width: baseViewport.width,
                height: baseViewport.height,
            })
        } else {
            // Preserve crisp vector page via pdf-lib copyPages
            const srcLib = await getLibDoc(pageItem.sourceId)
            const [copied] = await outDoc.copyPages(srcLib, [pageItem.originalPage - 1])
            if (pageItem.rotation !== 0) {
                const existing = copied.getRotation().angle
                copied.setRotation(degrees((existing + pageItem.rotation) % 360))
            }
            const outPage = outDoc.addPage(copied)
            const { width: pw, height: ph } = outPage.getSize()

            // Draw strokes
            for (const stroke of pageStrokes) {
                if (stroke.points.length < 2) continue
                const col = hexToRgb(stroke.color)
                const thickness = Math.max(1.2, stroke.width * pw)
                const opacity = stroke.tool === 'highlight' ? 0.35 : 0.95
                for (let i = 1; i < stroke.points.length; i++) {
                    const p1 = stroke.points[i - 1]
                    const p2 = stroke.points[i]
                    outPage.drawLine({
                        start: { x: p1.x * pw, y: ph - p1.y * ph },
                        end: { x: p2.x * pw, y: ph - p2.y * ph },
                        thickness,
                        color: col,
                        opacity,
                    })
                }
            }

            // Draw text notes
            for (const note of pageNotes) {
                outPage.drawText(note.text, {
                    x: note.x * pw,
                    y: ph - note.y * ph - note.fontSize,
                    size: note.fontSize,
                    font: helveticaBold,
                    color: hexToRgb(note.color),
                })
            }

            // Draw signatures
            for (const sig of pageSigs) {
                try {
                    const imgBytes = await dataUrlToBytes(sig.dataUrl)
                    const isPng = sig.dataUrl.startsWith('data:image/png')
                    const embedded = isPng ? await outDoc.embedPng(imgBytes) : await outDoc.embedJpg(imgBytes)
                    outPage.drawImage(embedded, {
                        x: sig.x * pw,
                        y: ph - (sig.y + sig.h) * ph,
                        width: sig.w * pw,
                        height: sig.h * ph,
                    })
                } catch { /* skip broken signature */ }
            }

            // Draw watermark
            if (watermark.enabled && watermark.text.trim()) {
                const textWidth = helveticaBold.widthOfTextAtSize(watermark.text, watermark.fontSize)
                outPage.drawText(watermark.text, {
                    x: (pw - textWidth) / 2,
                    y: ph / 2,
                    size: watermark.fontSize,
                    font: helveticaBold,
                    color: hexToRgb(watermark.color),
                    opacity: watermark.opacity,
                    rotate: degrees(-watermark.angle),
                })
            }

            // Draw page numbers
            if (pageNumbers.enabled) {
                const label = formatPageNumberLabel(pageNumbers.format, pageNumbers.startAt + idx, totalOut)
                const fontSize = 11
                const tw = helvetica.widthOfTextAtSize(label, fontSize)
                const pad = 24
                let x = (pw - tw) / 2
                let y = pad
                if (pageNumbers.position === 'bottom-left') x = pad
                else if (pageNumbers.position === 'bottom-right') x = pw - pad - tw
                else if (pageNumbers.position === 'top-center') y = ph - pad
                else if (pageNumbers.position === 'top-right') { x = pw - pad - tw; y = ph - pad }
                outPage.drawText(label, {
                    x,
                    y,
                    size: fontSize,
                    font: helvetica,
                    color: rgb(0.2, 0.2, 0.2),
                })
            }
        }
    }

    if (stripMetadata) {
        outDoc.setTitle('')
        outDoc.setAuthor('')
        outDoc.setSubject('')
        outDoc.setKeywords([])
        outDoc.setCreator('')
        outDoc.setProducer('')
    }

    return outDoc.save()
}
