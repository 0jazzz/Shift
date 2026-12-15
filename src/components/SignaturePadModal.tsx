import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Eraser, PenTool, Trash2, Type, Upload, X } from 'lucide-react'

type SigTab = 'draw' | 'type' | 'upload'

const INK_COLORS = [
    { label: 'Black', value: '#111111' },
    { label: 'Navy', value: '#1e3a8a' },
    { label: 'Red', value: '#b91c1c' },
]

const TYPE_STYLES = [
    { name: 'Script', font: 'italic 68px cursive' },
    { name: 'Classic', font: 'italic 68px Georgia, serif' },
    { name: 'Modern', font: '500 60px sans-serif' },
    { name: 'Typewriter', font: '54px monospace' },
]

export default function SignaturePadModal({
    onCreate,
    onClose,
    history,
    onKeepDrawing,
    onDeleteDrawing,
    initialDelete,
}: {
    onCreate: (dataUrl: string, saveDrawing: boolean) => void
    onClose: () => void
    history: string[]
    onKeepDrawing: (dataUrl: string) => boolean
    onDeleteDrawing: (dataUrl: string) => boolean
    initialDelete?: string | null
}) {
    const [tab, setTab] = useState<SigTab>('draw')
    const [inkColor, setInkColor] = useState('#111111')
    const [typedName, setTypedName] = useState('')
    const [uploadedUrl, setUploadedUrl] = useState<string | null>(null)
    const [hasInk, setHasInk] = useState(false)
    const [typeStyle, setTypeStyle] = useState(0)

    const canvasRef = useRef<HTMLCanvasElement>(null)
    const drawingRef = useRef(false)
    const lastPtRef = useRef<{ x: number; y: number } | null>(null)
    const [historyError, setHistoryError] = useState('')
    const [confirmDelete, setConfirmDelete] = useState<string | null>(initialDelete ?? null)

    const keepCurrentDrawing = () => {
        if (!hasInk || !canvasRef.current) return true
        if (onKeepDrawing(canvasRef.current.toDataURL('image/png'))) {
            setHistoryError('')
            return true
        }
        setHistoryError('Could not keep this drawing. Free up device storage and try again.')
        return false
    }

    const close = () => { if (keepCurrentDrawing()) onClose() }

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault()
                if (confirmDelete) setConfirmDelete(null)
                else close()
            }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    })

    const clearCanvas = () => {
        if (!keepCurrentDrawing()) return
        const canvas = canvasRef.current
        if (!canvas) return
        const ctx = canvas.getContext('2d')
        ctx?.clearRect(0, 0, canvas.width, canvas.height)
        setHasInk(false)
    }

    const getCanvasPos = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const canvas = canvasRef.current!
        const rect = canvas.getBoundingClientRect()
        return {
            x: ((e.clientX - rect.left) / rect.width) * canvas.width,
            y: ((e.clientY - rect.top) / rect.height) * canvas.height,
        }
    }

    const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (e.button !== 0 || !canvasRef.current) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        drawingRef.current = true
        lastPtRef.current = getCanvasPos(e)
    }

    const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        if (!drawingRef.current || !canvasRef.current || !lastPtRef.current) return
        const ctx = canvasRef.current.getContext('2d')
        if (!ctx) return
        const next = getCanvasPos(e)
        ctx.strokeStyle = inkColor
        ctx.lineWidth = 4
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
        ctx.beginPath()
        ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y)
        ctx.lineTo(next.x, next.y)
        ctx.stroke()
        lastPtRef.current = next
        if (!hasInk) setHasInk(true)
    }

    const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
        drawingRef.current = false
        lastPtRef.current = null
        try {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId)
            }
        } catch { /* ignore */ }
    }

    const handleConfirm = () => {
        if (tab === 'draw' && canvasRef.current && hasInk) {
            if (!keepCurrentDrawing()) return
            onCreate(canvasRef.current.toDataURL('image/png'), true)
            return
        }
        if (tab === 'type' && typedName.trim()) {
            if (!keepCurrentDrawing()) return
            const c = document.createElement('canvas')
            c.width = 640
            c.height = 180
            const ctx = c.getContext('2d')
            if (!ctx) return
            ctx.fillStyle = inkColor
            ctx.font = TYPE_STYLES[typeStyle].font
            ctx.textAlign = 'center'
            ctx.textBaseline = 'middle'
            ctx.fillText(typedName.trim(), c.width / 2, c.height / 2, c.width - 32)
            onCreate(c.toDataURL('image/png'), false)
            return
        }
        if (tab === 'upload' && uploadedUrl) {
            if (!keepCurrentDrawing()) return
            onCreate(uploadedUrl, false)
        }
    }

    const canSubmit =
        (tab === 'draw' && hasInk) ||
        (tab === 'type' && typedName.trim().length > 0) ||
        (tab === 'upload' && Boolean(uploadedUrl))

    return createPortal(
        <div
            className="fixed inset-0 z-[12500] bg-black/75 flex items-center justify-center p-4 select-none"
            onClick={e => { if (e.target === e.currentTarget) close() }}
        >
            <div className="w-full max-w-md bg-[#121212] rounded-xl shadow-2xl overflow-hidden text-neutral-200">
                <header className="px-4 py-3 bg-[#181818] flex items-center justify-between">
                    <h3 className="text-xs font-medium text-neutral-100">Create signature</h3>
                    <button
                        type="button"
                        onClick={close}
                        className="p-1 rounded hover:bg-[#262626] text-neutral-400 hover:text-white"
                    >
                        <X size={15} />
                    </button>
                </header>

                <div className="p-4 space-y-4">
                    {/* Tabs + Ink Colors */}
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1 bg-[#1a1a1a] p-0.5 rounded-md text-xs">
                            {(
                                [
                                    { id: 'draw', label: 'Draw', icon: PenTool },
                                    { id: 'type', label: 'Type', icon: Type },
                                    { id: 'upload', label: 'Image', icon: Upload },
                                ] as const
                            ).map(t => {
                                const Icon = t.icon
                                return (
                                    <button
                                        key={t.id}
                                        type="button"
                                        onClick={() => { if (tab !== 'draw' || t.id === 'draw' || keepCurrentDrawing()) setTab(t.id) }}
                                        className={`px-2.5 py-1 rounded flex items-center gap-1.5 transition-none ${
                                            tab === t.id ? 'bg-[#2a2a2a] text-white' : 'text-neutral-400 hover:text-neutral-200'
                                        }`}
                                    >
                                        <Icon size={12} />
                                        <span>{t.label}</span>
                                    </button>
                                )
                            })}
                        </div>

                        {tab !== 'upload' && (
                            <div className="flex items-center gap-1.5">
                                {INK_COLORS.map(c => (
                                    <button
                                        key={c.value}
                                        type="button"
                                        title={c.label}
                                        onClick={() => setInkColor(c.value)}
                                        style={{ backgroundColor: c.value }}
                                        className={`w-5 h-5 rounded-full transition-none ${
                                            inkColor === c.value ? 'ring-2 ring-white ring-offset-2 ring-offset-[#121212]' : ''
                                        }`}
                                    />
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="space-y-2" hidden={tab !== 'draw'}>
                            <div className="relative rounded-lg overflow-hidden bg-white">
                                <canvas
                                    ref={canvasRef}
                                    width={640}
                                    height={200}
                                    onPointerDown={onPointerDown}
                                    onPointerMove={onPointerMove}
                                    onPointerUp={onPointerUp}
                                    className="w-full h-36 block cursor-crosshair touch-none"
                                />
                                {!hasInk && (
                                    <span className="absolute inset-0 flex items-center justify-center text-xs text-neutral-400 pointer-events-none">
                                        Draw your signature here
                                    </span>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={clearCanvas}
                                className="text-[11px] text-neutral-400 hover:text-white flex items-center gap-1"
                            >
                                <Eraser size={12} />
                                <span>Clear pad</span>
                            </button>
                            {history.length > 0 && <div className="space-y-1.5">
                                <p className="text-xs text-neutral-400">Previous drawings · select to use again</p>
                                <div className="max-h-28 overflow-y-auto custom-scrollbar grid grid-cols-2 gap-2 pr-1">
                                    {history.map((url, index) => <div key={`${index}-${url.slice(-24)}`} className="group relative min-w-0">
                                    <button type="button" aria-label={`Restore drawing ${index + 1}`} onClick={() => {
                                        if (!keepCurrentDrawing()) return
                                        onCreate(url, true)
                                    }} className="w-full h-12 bg-white rounded p-1 hover:ring-2 hover:ring-neutral-400">
                                        <img src={url} alt="" className="w-full h-full object-contain" />
                                    </button>
                                    <button type="button" aria-label={`Delete drawing ${index + 1}`} title="Delete saved drawing" onClick={() => setConfirmDelete(url)} className="absolute right-1 top-1 p-1 rounded bg-[#202020] text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-[768px]:opacity-100"><Trash2 size={13}/></button>
                                    </div>)}
                                </div>
                            </div>}
                            {historyError && <p role="alert" className="text-xs text-red-300">{historyError}</p>}
                            {confirmDelete && <div role="alertdialog" aria-modal="true" aria-labelledby="delete-drawing-title" aria-describedby="delete-drawing-description" className="rounded-lg bg-[#202020] p-3 space-y-2">
                                <p id="delete-drawing-title" className="text-xs font-medium text-white">Are you sure?</p>
                                <p id="delete-drawing-description" className="text-xs text-neutral-400">This permanently removes the drawing from your saved signatures and history. Signatures already placed in a PDF stay there.</p>
                                <div className="flex justify-end gap-2">
                                    <button type="button" onClick={() => setConfirmDelete(null)} className="px-3 py-1.5 rounded bg-[#303030] text-xs">Cancel</button>
                                    <button type="button" onClick={() => { if (onDeleteDrawing(confirmDelete)) { if (hasInk && canvasRef.current?.toDataURL('image/png') === confirmDelete) { canvasRef.current.getContext('2d')?.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height); setHasInk(false) } setConfirmDelete(null); setHistoryError('') } else setHistoryError('Could not delete the drawing. Please try again.') }} className="px-3 py-1.5 rounded bg-red-800 hover:bg-red-700 text-xs text-white">Delete</button>
                                </div>
                            </div>}
                        </div>

                    {tab === 'type' && (
                        <div className="space-y-3">
                            <input
                                type="text"
                                value={typedName}
                                onChange={e => setTypedName(e.target.value)}
                                placeholder="Type your full name…"
                                className="w-full bg-[#1a1a1a] focus:bg-[#222] rounded-md px-3 py-2 text-xs text-white placeholder-neutral-500 focus:outline-none select-text"
                            />
                            <div className="grid grid-cols-2 gap-2" aria-label="Signature style">
                                {TYPE_STYLES.map((style, index) => (
                                    <button key={style.name} type="button" aria-pressed={typeStyle === index} onClick={() => setTypeStyle(index)}
                                        className={`min-w-0 rounded-lg bg-white px-3 py-2 text-left ${typeStyle === index ? 'ring-2 ring-blue-400' : ''}`}>
                                        <span className="block truncate text-2xl" style={{ color: inkColor, font: style.font.replace(/\d+px/, '24px') }}>{typedName.trim() || 'Your Signature'}</span>
                                        <span className="block text-[10px] text-neutral-500 mt-1">{style.name}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {tab === 'upload' && (
                        <div className="space-y-3">
                            <label className="block w-full py-6 px-4 rounded-lg bg-[#1a1a1a] hover:bg-[#222] text-center text-xs text-neutral-300 cursor-pointer">
                                <input
                                    type="file"
                                    accept="image/png,image/jpeg,image/webp"
                                    className="hidden"
                                    onChange={e => {
                                        const file = e.target.files?.[0]
                                        if (!file) return
                                        const reader = new FileReader()
                                        reader.onload = () => setUploadedUrl(String(reader.result))
                                        reader.readAsDataURL(file)
                                    }}
                                />
                                Click to choose a PNG or JPG signature image
                            </label>
                            {uploadedUrl && (
                                <div className="h-28 rounded-lg bg-white p-3 flex items-center justify-center">
                                    <img src={uploadedUrl} alt="Signature preview" className="max-h-full max-w-full object-contain" />
                                </div>
                            )}
                        </div>
                    )}
                </div>

                <footer className="px-4 py-3 bg-[#161616] flex items-center justify-end gap-2">
                    <button
                        type="button"
                        onClick={close}
                        className="px-3 py-1.5 rounded bg-[#222] hover:bg-[#2a2a2a] text-xs text-neutral-300"
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        disabled={!canSubmit}
                        onClick={handleConfirm}
                        className="px-3.5 py-1.5 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-xs font-medium text-white"
                    >
                        Use signature
                    </button>
                </footer>
            </div>
        </div>,
        document.body,
    )
}
