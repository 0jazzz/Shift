import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import {
    Check,
    Crop,
    FlipHorizontal2,
    FlipVertical2,
    ImageOff,
    Loader2,
    RotateCcw,
    RotateCw,
    Save,
    Undo2,
    X,
} from 'lucide-react'
import { useImageSource } from './ImagePreview'

export type EditorMode = 'crop' | 'rotate'

interface CropRect {
    x: number // normalized 0..1
    y: number
    w: number
    h: number
}

type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w'

const ASPECT_PRESETS: { label: string; ratio: number | null }[] = [
    { label: 'Free', ratio: null },
    { label: '1:1', ratio: 1 },
    { label: '16:9', ratio: 16 / 9 },
    { label: '4:3', ratio: 4 / 3 },
    { label: '3:2', ratio: 3 / 2 },
    { label: '9:16', ratio: 9 / 16 },
]

const FULL_CROP: CropRect = { x: 0, y: 0, w: 1, h: 1 }
const MIN_FRAC = 0.04

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))

function fileName(path: string) {
    return path.split(/[\\/]/).pop() || path
}

function defaultSaveExt(path: string) {
    const ext = fileName(path).split('.').pop()?.toLowerCase() || ''
    if (ext === 'jpg' || ext === 'jpeg') return 'jpg'
    if (ext === 'webp') return 'webp'
    if (ext === 'bmp') return 'bmp'
    return 'png'
}

export default function ImageEditorModal({
    path,
    initialMode,
    onClose,
}: {
    path: string
    initialMode: EditorMode
    onClose: () => void
}) {
    const name = fileName(path)
    const { url, error: loadError } = useImageSource(path)

    const [mode, setMode] = useState<EditorMode>(initialMode)
    const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
    const [decodeError, setDecodeError] = useState(false)

    // Crop state (normalized 0..1)
    const [crop, setCrop] = useState<CropRect>(FULL_CROP)
    const [aspect, setAspect] = useState<number | null>(null)
    const imgContainerRef = useRef<HTMLDivElement>(null)

    // Rotate / flip state
    const [angle, setAngle] = useState(0) // 0, 90, 180, 270
    const [flipH, setFlipH] = useState(false)
    const [flipV, setFlipV] = useState(false)
    const rotateCanvasRef = useRef<HTMLCanvasElement>(null)
    const loadedImgRef = useRef<HTMLImageElement | null>(null)

    // Save state
    const [busy, setBusy] = useState(false)
    const [saveError, setSaveError] = useState<string | null>(null)
    const [savedPath, setSavedPath] = useState<string | null>(null)

    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !busy) {
                e.preventDefault()
                onCloseRef.current()
            }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [busy])

    // Load an HTMLImageElement for the rotate canvas preview
    useEffect(() => {
        if (!url) {
            loadedImgRef.current = null
            setNatural(null)
            return
        }
        setDecodeError(false)
        const img = new Image()
        img.onload = () => {
            loadedImgRef.current = img
            setNatural({ w: img.naturalWidth, h: img.naturalHeight })
        }
        img.onerror = () => setDecodeError(true)
        img.src = url
    }, [url])

    // Render rotated / flipped image onto preview canvas when in Rotate mode
    useEffect(() => {
        if (mode !== 'rotate') return
        const canvas = rotateCanvasRef.current
        const img = loadedImgRef.current
        if (!canvas || !img || !natural) return

        const swapped = angle === 90 || angle === 270
        const targetW = swapped ? natural.h : natural.w
        const targetH = swapped ? natural.w : natural.h

        // Cap internal canvas resolution for snappy 60fps preview redraws
        const maxSide = 1600
        const scale = Math.min(1, maxSide / Math.max(targetW, targetH))
        canvas.width = Math.max(1, Math.round(targetW * scale))
        canvas.height = Math.max(1, Math.round(targetH * scale))

        const ctx = canvas.getContext('2d')
        if (!ctx) return
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        ctx.save()
        ctx.translate(canvas.width / 2, canvas.height / 2)
        ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1)
        ctx.rotate((angle * Math.PI) / 180)
        const drawW = natural.w * scale
        const drawH = natural.h * scale
        ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH)
        ctx.restore()
    }, [mode, natural, angle, flipH, flipV])

    const applyAspectPreset = useCallback((ratio: number | null) => {
        setAspect(ratio)
        setSavedPath(null)
        setSaveError(null)
        if (!ratio || !natural) return
        const imgRatio = natural.w / natural.h
        let w = 1
        let h = 1
        if (ratio > imgRatio) {
            w = 0.9
            h = (w * imgRatio) / ratio
        } else {
            h = 0.9
            w = (h * ratio) / imgRatio
        }
        setCrop({ x: (1 - w) / 2, y: (1 - h) / 2, w, h })
    }, [natural])

    const startCropDrag = useCallback((handle: Handle, e: React.PointerEvent<HTMLElement>) => {
        if (e.button !== 0 || !imgContainerRef.current) return
        e.preventDefault()
        e.stopPropagation()

        const bounds = imgContainerRef.current.getBoundingClientRect()
        if (bounds.width <= 0 || bounds.height <= 0) return

        const startX = e.clientX
        const startY = e.clientY
        const start = { ...crop }
        const imgRatio = natural ? natural.w / natural.h : bounds.width / bounds.height
        const targetEl = e.currentTarget
        const pointerId = e.pointerId
        try { targetEl.setPointerCapture(pointerId) } catch { /* ignore */ }

        setSavedPath(null)
        setSaveError(null)

        const onMove = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            const dx = (ev.clientX - startX) / bounds.width
            const dy = (ev.clientY - startY) / bounds.height

            if (handle === 'move') {
                setCrop({
                    x: clamp(start.x + dx, 0, 1 - start.w),
                    y: clamp(start.y + dy, 0, 1 - start.h),
                    w: start.w,
                    h: start.h,
                })
                return
            }

            let left = start.x
            let top = start.y
            let right = start.x + start.w
            let bottom = start.y + start.h

            if (handle.includes('w')) left = clamp(start.x + dx, 0, right - MIN_FRAC)
            if (handle.includes('e')) right = clamp(start.x + start.w + dx, left + MIN_FRAC, 1)
            if (handle.includes('n')) top = clamp(start.y + dy, 0, bottom - MIN_FRAC)
            if (handle.includes('s')) bottom = clamp(start.y + start.h + dy, top + MIN_FRAC, 1)

            if (aspect) {
                // Convert aspect ratio (pixel W/H) into normalized coordinate ratio: (w * imgW) / (h * imgH) = aspect => w / h = aspect / imgRatio
                const normRatio = aspect / imgRatio
                const anchorLeft = !handle.includes('w')
                const anchorTop = !handle.includes('n')

                let w = right - left
                let h = bottom - top

                if (handle === 'n' || handle === 's') {
                    w = h * normRatio
                } else {
                    h = w / normRatio
                }

                // Clamp within 0..1 while maintaining aspect ratio
                const maxW = anchorLeft ? 1 - left : right
                const maxH = anchorTop ? 1 - top : bottom
                if (w > maxW) {
                    w = maxW
                    h = w / normRatio
                }
                if (h > maxH) {
                    h = maxH
                    w = h * normRatio
                }
                if (w < MIN_FRAC) {
                    w = MIN_FRAC
                    h = w / normRatio
                }

                left = anchorLeft ? left : right - w
                top = anchorTop ? top : bottom - h
                right = left + w
                bottom = top + h
            }

            setCrop({
                x: clamp(left, 0, 1 - MIN_FRAC),
                y: clamp(top, 0, 1 - MIN_FRAC),
                w: clamp(right - left, MIN_FRAC, 1),
                h: clamp(bottom - top, MIN_FRAC, 1),
            })
        }

        const onUp = (ev: PointerEvent) => {
            if (ev.pointerId !== pointerId) return
            try { if (targetEl.hasPointerCapture(pointerId)) targetEl.releasePointerCapture(pointerId) } catch { /* ignore */ }
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onUp)
        }

        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
    }, [crop, aspect, natural])

    const cropPixels = natural
        ? {
            x: Math.round(crop.x * natural.w),
            y: Math.round(crop.y * natural.h),
            w: Math.max(1, Math.round(crop.w * natural.w)),
            h: Math.max(1, Math.round(crop.h * natural.h)),
        }
        : null

    const rotateDirty = angle !== 0 || flipH || flipV
    const cropDirty = crop.x > 0.001 || crop.y > 0.001 || crop.w < 0.999 || crop.h < 0.999

    const handleReset = () => {
        setSavedPath(null)
        setSaveError(null)
        if (mode === 'crop') {
            setCrop(FULL_CROP)
            setAspect(null)
        } else {
            setAngle(0)
            setFlipH(false)
            setFlipV(false)
        }
    }

    const handleSave = async () => {
        if (!natural || busy) return
        setSaveError(null)
        setSavedPath(null)
        setBusy(true)
        try {
            const ext = defaultSaveExt(path)
            const stem = name.replace(/\.[^.]+$/, '')
            const suffix = mode === 'crop' ? '-cropped' : '-rotated'
            const destination = await save({
                defaultPath: `${stem}${suffix}.${ext}`,
                filters: [
                    { name: ext.toUpperCase(), extensions: [ext] },
                    { name: 'Images', extensions: ['png', 'jpg', 'webp', 'bmp'] },
                ],
            })
            if (!destination) return

            if (mode === 'crop' && cropPixels) {
                const option = `${cropPixels.x},${cropPixels.y},${cropPixels.w},${cropPixels.h}`
                await invoke<string>('run_tool', {
                    tool: 'imgcroprect',
                    files: [path],
                    option,
                    destination,
                })
            } else {
                const option = `${angle},${flipH ? 1 : 0},${flipV ? 1 : 0}`
                await invoke<string>('run_tool', {
                    tool: 'imgtransform',
                    files: [path],
                    option,
                    destination,
                })
            }
            setSavedPath(destination)
        } catch (err) {
            setSaveError(String(err))
        } finally {
            setBusy(false)
        }
    }

    const rotateSummary = () => {
        const parts: string[] = []
        if (angle !== 0) parts.push(`${angle}°`)
        if (flipH) parts.push('Flipped H')
        if (flipV) parts.push('Flipped V')
        return parts.length ? parts.join(' · ') : 'Original orientation'
    }

    return createPortal(
        <div
            className="image-preview-backdrop"
            onClick={(e) => {
                if (e.target === e.currentTarget && !busy) onClose()
            }}
        >
            <div
                className="image-preview-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={`${mode === 'crop' ? 'Crop' : 'Rotate'} ${name}`}
            >
                {/* Header */}
                <header className="image-preview-header">
                    <div className="min-w-0">
                        <h2 className="truncate text-sm font-medium text-neutral-200" title={name}>
                            {name}
                        </h2>
                        <p className="mt-0.5 text-xs text-neutral-500">
                            {mode === 'crop' ? 'Crop image' : 'Rotate & flip'}
                            {natural && ` · ${natural.w} × ${natural.h} px`}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={busy}
                        className="queue-icon-button"
                        aria-label="Close editor"
                    >
                        <X size={19} />
                    </button>
                </header>

                {/* Toolbar */}
                <div className="image-preview-toolbar flex-wrap">
                    <div className="flex items-center gap-1">
                        <button
                            type="button"
                            className="preview-tab flex items-center gap-1.5"
                            aria-pressed={mode === 'crop'}
                            onClick={() => { setMode('crop'); setSavedPath(null); setSaveError(null) }}
                            disabled={busy}
                        >
                            <Crop size={13} />
                            <span>Crop</span>
                        </button>
                        <button
                            type="button"
                            className="preview-tab flex items-center gap-1.5"
                            aria-pressed={mode === 'rotate'}
                            onClick={() => { setMode('rotate'); setSavedPath(null); setSaveError(null) }}
                            disabled={busy}
                        >
                            <RotateCw size={13} />
                            <span>Rotate</span>
                        </button>
                    </div>

                    {mode === 'crop' ? (
                        <div className="flex items-center gap-1 flex-wrap">
                            {ASPECT_PRESETS.map(preset => (
                                <button
                                    key={preset.label}
                                    type="button"
                                    className="preview-tab"
                                    aria-pressed={aspect === preset.ratio}
                                    onClick={() => applyAspectPreset(preset.ratio)}
                                    disabled={!natural || busy}
                                >
                                    {preset.label}
                                </button>
                            ))}
                            <div className="h-4 w-px bg-[#262626] mx-1" />
                            <button
                                type="button"
                                className="preview-tab flex items-center gap-1.5"
                                onClick={handleReset}
                                disabled={!cropDirty && aspect === null}
                                title="Reset crop"
                            >
                                <Undo2 size={13} />
                                <span>Reset</span>
                            </button>
                        </div>
                    ) : (
                        <div className="flex items-center gap-1 flex-wrap">
                            <button
                                type="button"
                                className="preview-tab flex items-center gap-1.5"
                                onClick={() => { setAngle(a => (a + 270) % 360); setSavedPath(null); setSaveError(null) }}
                                disabled={!natural || busy}
                                title="Rotate 90° counter-clockwise"
                            >
                                <RotateCcw size={13} />
                                <span>-90°</span>
                            </button>
                            <button
                                type="button"
                                className="preview-tab flex items-center gap-1.5"
                                onClick={() => { setAngle(a => (a + 90) % 360); setSavedPath(null); setSaveError(null) }}
                                disabled={!natural || busy}
                                title="Rotate 90° clockwise"
                            >
                                <RotateCw size={13} />
                                <span>+90°</span>
                            </button>
                            <div className="h-4 w-px bg-[#262626] mx-1" />
                            <button
                                type="button"
                                className="preview-tab flex items-center gap-1.5"
                                aria-pressed={flipH}
                                onClick={() => { setFlipH(v => !v); setSavedPath(null); setSaveError(null) }}
                                disabled={!natural || busy}
                                title="Flip horizontally"
                            >
                                <FlipHorizontal2 size={13} />
                                <span>Flip H</span>
                            </button>
                            <button
                                type="button"
                                className="preview-tab flex items-center gap-1.5"
                                aria-pressed={flipV}
                                onClick={() => { setFlipV(v => !v); setSavedPath(null); setSaveError(null) }}
                                disabled={!natural || busy}
                                title="Flip vertically"
                            >
                                <FlipVertical2 size={13} />
                                <span>Flip V</span>
                            </button>
                            <div className="h-4 w-px bg-[#262626] mx-1" />
                            <button
                                type="button"
                                className="preview-tab flex items-center gap-1.5"
                                onClick={handleReset}
                                disabled={!rotateDirty || busy}
                                title="Reset rotation and flips"
                            >
                                <Undo2 size={13} />
                                <span>Reset</span>
                            </button>
                        </div>
                    )}
                </div>

                {/* Canvas */}
                <div className="image-preview-canvas relative overflow-hidden">
                    {loadError || decodeError ? (
                        <div className="preview-message">
                            <ImageOff size={28} />
                            <p>{loadError || 'This image could not be displayed.'}</p>
                        </div>
                    ) : !url || !natural ? (
                        <div className="preview-message">
                            <Loader2 className="animate-spin" />
                            <p>Loading preview…</p>
                        </div>
                    ) : mode === 'rotate' ? (
                        <canvas
                            ref={rotateCanvasRef}
                            className="max-w-full max-h-full object-contain shadow-lg"
                        />
                    ) : (
                        <div
                            ref={imgContainerRef}
                            className="relative inline-flex max-w-full max-h-full select-none leading-none"
                        >
                            <img
                                src={url}
                                alt={name}
                                draggable={false}
                                className="block max-w-full max-h-[calc(850px-190px)] object-contain pointer-events-none"
                                style={{ maxHeight: 'calc(100vh - 250px)' }}
                            />
                            {/* Clipped dimmed overlay outside crop selection */}
                            <div className="absolute inset-0 overflow-hidden pointer-events-none">
                                <div
                                    style={{
                                        left: `${crop.x * 100}%`,
                                        top: `${crop.y * 100}%`,
                                        width: `${crop.w * 100}%`,
                                        height: `${crop.h * 100}%`,
                                        boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.62)',
                                    }}
                                    className="absolute"
                                />
                            </div>
                            {/* Interactive Crop Box & Handles (unclipped so all 4 corners always show) */}
                            <div
                                onPointerDown={e => startCropDrag('move', e)}
                                style={{
                                    left: `${crop.x * 100}%`,
                                    top: `${crop.y * 100}%`,
                                    width: `${crop.w * 100}%`,
                                    height: `${crop.h * 100}%`,
                                }}
                                className="absolute border border-white/90 cursor-move touch-none"
                            >
                                {/* Rule-of-thirds guides */}
                                <div className="absolute inset-0 pointer-events-none">
                                    <div className="absolute left-1/3 top-0 bottom-0 w-px bg-white/25" />
                                    <div className="absolute left-2/3 top-0 bottom-0 w-px bg-white/25" />
                                    <div className="absolute top-1/3 left-0 right-0 h-px bg-white/25" />
                                    <div className="absolute top-2/3 left-0 right-0 h-px bg-white/25" />
                                </div>

                                {/* Corner handles */}
                                <div onPointerDown={e => startCropDrag('nw', e)} className="absolute -top-1 -left-1 w-4 h-4 border-t-[2.5px] border-l-[2.5px] border-blue-400 cursor-nwse-resize" />
                                <div onPointerDown={e => startCropDrag('ne', e)} className="absolute -top-1 -right-1 w-4 h-4 border-t-[2.5px] border-r-[2.5px] border-blue-400 cursor-nesw-resize" />
                                <div onPointerDown={e => startCropDrag('sw', e)} className="absolute -bottom-1 -left-1 w-4 h-4 border-b-[2.5px] border-l-[2.5px] border-blue-400 cursor-nesw-resize" />
                                <div onPointerDown={e => startCropDrag('se', e)} className="absolute -bottom-1 -right-1 w-4 h-4 border-b-[2.5px] border-r-[2.5px] border-blue-400 cursor-nwse-resize" />

                                {/* Edge handles */}
                                <div onPointerDown={e => startCropDrag('n', e)} className="absolute -top-1.5 left-4 right-4 h-3 cursor-ns-resize" />
                                <div onPointerDown={e => startCropDrag('s', e)} className="absolute -bottom-1.5 left-4 right-4 h-3 cursor-ns-resize" />
                                <div onPointerDown={e => startCropDrag('w', e)} className="absolute top-4 bottom-4 -left-1.5 w-3 cursor-ew-resize" />
                                <div onPointerDown={e => startCropDrag('e', e)} className="absolute top-4 bottom-4 -right-1.5 w-3 cursor-ew-resize" />
                            </div>
                        </div>
                    )}
                </div>

                {/* Footer */}
                <footer className="px-5 py-3 border-t border-neutral-800 bg-[#0d0d0d] flex items-center justify-between gap-4 text-xs">
                    <div className="min-w-0 flex items-center gap-3">
                        {saveError ? (
                            <span role="alert" className="text-red-400 truncate">{saveError}</span>
                        ) : savedPath ? (
                            <div className="flex items-center gap-2.5 text-emerald-400">
                                <Check size={14} />
                                <span>Saved</span>
                                <button
                                    type="button"
                                    onClick={() => window.electron.send('toMain', { type: 'openFile', path: savedPath })}
                                    className="px-2 py-0.5 rounded bg-[#1a1a1a] hover:bg-[#242424] border border-[#2c2c2c] text-neutral-200 text-[11px]"
                                >
                                    Show in folder
                                </button>
                            </div>
                        ) : mode === 'crop' && cropPixels ? (
                            <span className="text-neutral-400 tabular-nums">
                                Selection: <span className="text-neutral-200">{cropPixels.w} × {cropPixels.h} px</span>
                                <span className="text-neutral-600 ml-2">({cropPixels.x}, {cropPixels.y})</span>
                            </span>
                        ) : (
                            <span className="text-neutral-400">{rotateSummary()}</span>
                        )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        <button
                            type="button"
                            onClick={onClose}
                            disabled={busy}
                            className="px-3 py-1.5 rounded bg-[#181818] hover:bg-[#222] border border-[#2a2a2a] text-neutral-300 text-xs"
                        >
                            Close
                        </button>
                        <button
                            type="button"
                            onClick={handleSave}
                            disabled={!natural || busy}
                            className="px-3.5 py-1.5 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-white font-medium text-xs flex items-center gap-1.5"
                        >
                            {busy ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
                            <span>{busy ? 'Saving…' : 'Save as…'}</span>
                        </button>
                    </div>
                </footer>
            </div>
        </div>,
        document.body,
    )
}
