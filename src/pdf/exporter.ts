import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont } from 'pdf-lib'
import {
    formatPageNumberLabel,
    type ImageOverlayItem,
    type PageItem,
    type PageNumberConfig,
    type PdfSourceDoc,
    type RedactionBox,
    type ShapeItem,
    type SignatureItem,
    type StampItem,
    type StickyNoteItem,
    type StrokeItem,
    type TextFontFamily,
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

function canvasFontString(family: TextFontFamily, bold: boolean, italic: boolean, px: number) {
    const cssFamily = family === 'serif' ? 'Georgia, serif' : family === 'mono' ? 'monospace' : 'sans-serif'
    return `${italic ? 'italic ' : ''}${bold ? '700 ' : '500 '}${Math.round(px)}px ${cssFamily}`
}

function drawCanvasShape(ctx: CanvasRenderingContext2D, shape: ShapeItem, cw: number, ch: number) {
    const x1 = shape.x1 * cw
    const y1 = shape.y1 * ch
    const x2 = shape.x2 * cw
    const y2 = shape.y2 * ch
    const left = Math.min(x1, x2)
    const top = Math.min(y1, y2)
    const w = Math.abs(x2 - x1)
    const h = Math.abs(y2 - y1)

    ctx.save()
    ctx.globalAlpha = shape.opacity
    ctx.strokeStyle = shape.color
    ctx.lineWidth = Math.max(2, shape.strokeWidth * cw)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'

    if (shape.kind === 'rect') {
        if (shape.fillColor) {
            ctx.fillStyle = shape.fillColor
            ctx.fillRect(left, top, w, h)
        }
        ctx.strokeRect(left, top, w, h)
    } else if (shape.kind === 'ellipse') {
        ctx.beginPath()
        ctx.ellipse(left + w / 2, top + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2)
        if (shape.fillColor) {
            ctx.fillStyle = shape.fillColor
            ctx.fill()
        }
        ctx.stroke()
    } else if (shape.kind === 'line' || shape.kind === 'arrow') {
        ctx.beginPath()
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
        ctx.stroke()

        if (shape.kind === 'arrow') {
            const angle = Math.atan2(y2 - y1, x2 - x1)
            const headLen = Math.max(12, shape.strokeWidth * cw * 4.5)
            ctx.beginPath()
            ctx.moveTo(x2, y2)
            ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6))
            ctx.moveTo(x2, y2)
            ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6))
            ctx.stroke()
        }
    }
    ctx.restore()
}

export interface ExportPdfParams {
    sources: Map<string, PdfSourceDoc>
    pages: PageItem[]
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
        shapes,
        textNotes,
        stickyNotes,
        stamps,
        images,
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
    const fonts = {
        sans: await outDoc.embedFont(StandardFonts.Helvetica),
        sansBold: await outDoc.embedFont(StandardFonts.HelveticaBold),
        sansItalic: await outDoc.embedFont(StandardFonts.HelveticaOblique),
        sansBoldItalic: await outDoc.embedFont(StandardFonts.HelveticaBoldOblique),
        serif: await outDoc.embedFont(StandardFonts.TimesRoman),
        serifBold: await outDoc.embedFont(StandardFonts.TimesRomanBold),
        serifItalic: await outDoc.embedFont(StandardFonts.TimesRomanItalic),
        serifBoldItalic: await outDoc.embedFont(StandardFonts.TimesRomanBoldItalic),
        mono: await outDoc.embedFont(StandardFonts.Courier),
        monoBold: await outDoc.embedFont(StandardFonts.CourierBold),
        monoItalic: await outDoc.embedFont(StandardFonts.CourierOblique),
        monoBoldItalic: await outDoc.embedFont(StandardFonts.CourierBoldOblique),
    }

    const pickFont = (family: TextFontFamily, bold: boolean, italic: boolean): PDFFont => {
        if (family === 'serif') {
            if (bold && italic) return fonts.serifBoldItalic
            if (bold) return fonts.serifBold
            if (italic) return fonts.serifItalic
            return fonts.serif
        }
        if (family === 'mono') {
            if (bold && italic) return fonts.monoBoldItalic
            if (bold) return fonts.monoBold
            if (italic) return fonts.monoItalic
            return fonts.mono
        }
        if (bold && italic) return fonts.sansBoldItalic
        if (bold) return fonts.sansBold
        if (italic) return fonts.sansItalic
        return fonts.sans
    }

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
        const pageShapes = shapes.filter(s => s.pageKey === pageItem.key)
        const pageNotes = textNotes.filter(n => n.pageKey === pageItem.key)
        const pageStickies = stickyNotes.filter(n => n.pageKey === pageItem.key)
        const pageStamps = stamps.filter(s => s.pageKey === pageItem.key)
        const pageImages = images.filter(img => img.pageKey === pageItem.key)
        const pageSigs = signatures.filter(s => s.pageKey === pageItem.key)
        const mustFlatten = flattenAll || pageRedactions.length > 0

        const pdfjsPage = await src.pdfjsDoc.getPage(pageItem.originalPage)
        const effectiveRot = (pdfjsPage.rotate + pageItem.rotation) % 360
        const baseViewport = pdfjsPage.getViewport({ scale: 1, rotation: effectiveRot })

        if (mustFlatten) {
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

            // 1. Inserted images
            for (const overlay of pageImages) {
                try {
                    const img = await loadImage(overlay.dataUrl)
                    ctx.save()
                    ctx.globalAlpha = overlay.opacity
                    ctx.drawImage(
                        img,
                        overlay.x * canvas.width,
                        overlay.y * canvas.height,
                        overlay.w * canvas.width,
                        overlay.h * canvas.height,
                    )
                    ctx.restore()
                } catch { /* skip broken image */ }
            }

            // 2. Shapes
            for (const shape of pageShapes) {
                drawCanvasShape(ctx, shape, canvas.width, canvas.height)
            }

            // 3. Freehand strokes & highlights
            for (const stroke of pageStrokes) {
                if (stroke.points.length < 2) continue
                ctx.save()
                ctx.strokeStyle = stroke.color
                ctx.lineWidth = Math.max(2, stroke.width * canvas.width)
                ctx.lineCap = 'round'
                ctx.lineJoin = 'round'
                ctx.globalAlpha = stroke.opacity ?? (stroke.tool === 'highlight' ? 0.35 : 0.95)
                ctx.beginPath()
                ctx.moveTo(stroke.points[0].x * canvas.width, stroke.points[0].y * canvas.height)
                for (let i = 1; i < stroke.points.length; i++) {
                    ctx.lineTo(stroke.points[i].x * canvas.width, stroke.points[i].y * canvas.height)
                }
                ctx.stroke()
                ctx.restore()
            }

            // 4. Styled text notes
            for (const note of pageNotes) {
                ctx.save()
                ctx.globalAlpha = note.opacity ?? 1
                const fontPx = note.fontSize * renderScale
                ctx.font = canvasFontString(note.fontFamily || 'sans', note.bold ?? true, note.italic ?? false, fontPx)
                ctx.textBaseline = 'top'
                const tx = note.x * canvas.width
                const ty = note.y * canvas.height
                if (note.bgColor) {
                    const metrics = ctx.measureText(note.text)
                    const padX = 4 * renderScale
                    const padY = 2 * renderScale
                    ctx.fillStyle = note.bgColor
                    ctx.fillRect(tx - padX, ty - padY, metrics.width + padX * 2, fontPx * 1.2 + padY * 2)
                }
                ctx.fillStyle = note.color
                ctx.fillText(note.text, tx, ty)
                ctx.restore()
            }

            // 5. Sticky notes (clean note card callout)
            for (const sticky of pageStickies) {
                const sx = sticky.x * canvas.width
                const sy = sticky.y * canvas.height
                const cardW = 140 * renderScale
                const pad = 6 * renderScale
                const fontPx = 9.5 * renderScale
                ctx.save()
                ctx.font = `500 ${Math.round(fontPx)}px sans-serif`
                ctx.fillStyle = sticky.color
                ctx.fillRect(sx, sy, cardW, Math.max(28 * renderScale, fontPx * 2.4))
                ctx.fillStyle = '#111111'
                ctx.textBaseline = 'top'
                ctx.fillText(sticky.text.slice(0, 42), sx + pad, sy + pad, cardW - pad * 2)
                ctx.restore()
            }

            // 6. Stamps
            for (const stamp of pageStamps) {
                const sx = stamp.x * canvas.width
                const sy = stamp.y * canvas.height
                const sw = stamp.w * canvas.width
                const sh = stamp.h * canvas.height
                ctx.save()
                ctx.translate(sx + sw / 2, sy + sh / 2)
                ctx.rotate((stamp.rotation * Math.PI) / 180)
                ctx.globalAlpha = 0.88
                ctx.strokeStyle = stamp.color
                ctx.lineWidth = Math.max(3, 2.5 * renderScale)
                ctx.strokeRect(-sw / 2, -sh / 2, sw, sh)
                ctx.fillStyle = stamp.color
                ctx.font = `800 ${Math.round(sh * 0.44)}px sans-serif`
                ctx.textAlign = 'center'
                ctx.textBaseline = 'middle'
                ctx.fillText(stamp.label.toUpperCase(), 0, 1, sw * 0.88)
                ctx.restore()
            }

            // 7. Signatures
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

            // 8. Watermark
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

            // 9. Page numbers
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

            // 10. Solid black redactions LAST so nothing ever bleeds on top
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

            // 1. Inserted images
            for (const overlay of pageImages) {
                try {
                    const imgBytes = await dataUrlToBytes(overlay.dataUrl)
                    const isPng = overlay.dataUrl.startsWith('data:image/png')
                    const embedded = isPng ? await outDoc.embedPng(imgBytes) : await outDoc.embedJpg(imgBytes)
                    outPage.drawImage(embedded, {
                        x: overlay.x * pw,
                        y: ph - (overlay.y + overlay.h) * ph,
                        width: overlay.w * pw,
                        height: overlay.h * ph,
                        opacity: overlay.opacity,
                    })
                } catch { /* skip unsupported image */ }
            }

            // 2. Vector shapes
            for (const shape of pageShapes) {
                const x1 = shape.x1 * pw
                const y1 = ph - shape.y1 * ph
                const x2 = shape.x2 * pw
                const y2 = ph - shape.y2 * ph
                const col = hexToRgb(shape.color)
                const thickness = Math.max(1, shape.strokeWidth * pw)

                if (shape.kind === 'rect') {
                    outPage.drawRectangle({
                        x: Math.min(x1, x2),
                        y: Math.min(y1, y2),
                        width: Math.abs(x2 - x1),
                        height: Math.abs(y2 - y1),
                        borderColor: col,
                        borderWidth: thickness,
                        borderOpacity: shape.opacity,
                        color: shape.fillColor ? hexToRgb(shape.fillColor) : undefined,
                        opacity: shape.fillColor ? shape.opacity : undefined,
                    })
                } else if (shape.kind === 'ellipse') {
                    outPage.drawEllipse({
                        x: (x1 + x2) / 2,
                        y: (y1 + y2) / 2,
                        xScale: Math.max(1, Math.abs(x2 - x1) / 2),
                        yScale: Math.max(1, Math.abs(y2 - y1) / 2),
                        borderColor: col,
                        borderWidth: thickness,
                        borderOpacity: shape.opacity,
                        color: shape.fillColor ? hexToRgb(shape.fillColor) : undefined,
                        opacity: shape.fillColor ? shape.opacity : undefined,
                    })
                } else if (shape.kind === 'line' || shape.kind === 'arrow') {
                    outPage.drawLine({
                        start: { x: x1, y: y1 },
                        end: { x: x2, y: y2 },
                        thickness,
                        color: col,
                        opacity: shape.opacity,
                    })
                    if (shape.kind === 'arrow') {
                        const angle = Math.atan2(y2 - y1, x2 - x1)
                        const headLen = Math.max(8, thickness * 4.2)
                        outPage.drawLine({
                            start: { x: x2, y: y2 },
                            end: {
                                x: x2 - headLen * Math.cos(angle - Math.PI / 6),
                                y: y2 - headLen * Math.sin(angle - Math.PI / 6),
                            },
                            thickness,
                            color: col,
                            opacity: shape.opacity,
                        })
                        outPage.drawLine({
                            start: { x: x2, y: y2 },
                            end: {
                                x: x2 - headLen * Math.cos(angle + Math.PI / 6),
                                y: y2 - headLen * Math.sin(angle + Math.PI / 6),
                            },
                            thickness,
                            color: col,
                            opacity: shape.opacity,
                        })
                    }
                }
            }

            // 3. Vector strokes
            for (const stroke of pageStrokes) {
                if (stroke.points.length < 2) continue
                const col = hexToRgb(stroke.color)
                const thickness = Math.max(1.2, stroke.width * pw)
                const opacity = stroke.opacity ?? (stroke.tool === 'highlight' ? 0.35 : 0.95)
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

            // 4. Styled text notes
            for (const note of pageNotes) {
                const font = pickFont(note.fontFamily || 'sans', note.bold ?? true, note.italic ?? false)
                const tx = note.x * pw
                const ty = ph - note.y * ph - note.fontSize
                if (note.bgColor) {
                    const tw = font.widthOfTextAtSize(note.text, note.fontSize)
                    outPage.drawRectangle({
                        x: tx - 4,
                        y: ty - 3,
                        width: tw + 8,
                        height: note.fontSize * 1.3 + 4,
                        color: hexToRgb(note.bgColor),
                        opacity: note.opacity ?? 1,
                    })
                }
                outPage.drawText(note.text, {
                    x: tx,
                    y: ty,
                    size: note.fontSize,
                    font,
                    color: hexToRgb(note.color),
                    opacity: note.opacity ?? 1,
                })
            }

            // 5. Sticky notes
            for (const sticky of pageStickies) {
                const sx = sticky.x * pw
                const sy = ph - sticky.y * ph - 32
                outPage.drawRectangle({
                    x: sx,
                    y: sy,
                    width: 140,
                    height: 32,
                    color: hexToRgb(sticky.color),
                    opacity: 0.95,
                })
                outPage.drawText(sticky.text.slice(0, 34), {
                    x: sx + 6,
                    y: sy + 11,
                    size: 9,
                    font: fonts.sans,
                    color: rgb(0.1, 0.1, 0.1),
                })
            }

            // 6. Stamps
            for (const stamp of pageStamps) {
                const sw = stamp.w * pw
                const sh = stamp.h * ph
                const sx = stamp.x * pw
                const sy = ph - (stamp.y + stamp.h) * ph
                const col = hexToRgb(stamp.color)
                const fontSize = Math.max(9, Math.min(26, sh * 0.44))
                const label = stamp.label.toUpperCase()
                const tw = fonts.sansBold.widthOfTextAtSize(label, fontSize)
                outPage.drawRectangle({
                    x: sx,
                    y: sy,
                    width: sw,
                    height: sh,
                    borderColor: col,
                    borderWidth: 2.2,
                    borderOpacity: 0.88,
                    rotate: degrees(-stamp.rotation),
                })
                outPage.drawText(label, {
                    x: sx + Math.max(4, (sw - tw) / 2),
                    y: sy + (sh - fontSize * 0.72) / 2,
                    size: fontSize,
                    font: fonts.sansBold,
                    color: col,
                    opacity: 0.88,
                    rotate: degrees(-stamp.rotation),
                })
            }

            // 7. Signatures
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

            // 8. Watermark
            if (watermark.enabled && watermark.text.trim()) {
                const textWidth = fonts.sansBold.widthOfTextAtSize(watermark.text, watermark.fontSize)
                outPage.drawText(watermark.text, {
                    x: (pw - textWidth) / 2,
                    y: ph / 2,
                    size: watermark.fontSize,
                    font: fonts.sansBold,
                    color: hexToRgb(watermark.color),
                    opacity: watermark.opacity,
                    rotate: degrees(-watermark.angle),
                })
            }

            // 9. Page numbers
            if (pageNumbers.enabled) {
                const label = formatPageNumberLabel(pageNumbers.format, pageNumbers.startAt + idx, totalOut)
                const fontSize = 11
                const tw = fonts.sans.widthOfTextAtSize(label, fontSize)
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
                    font: fonts.sans,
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
        outDoc.setProducer('')
        outDoc.setCreator('')
    }

    return outDoc.save()
}
