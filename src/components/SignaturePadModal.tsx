import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Eraser, PenTool, Type, Upload, X } from 'lucide-react'

type SigTab = 'draw' | 'type' | 'upload'

const INK_COLORS = [
    { label: 'Black', value: '#111111' },
    { label: 'Navy', value: '#1e3a8a' },
    { label: 'Red', value: '#b91c1c' },
]

export default function SignaturePadModal({
    onCreate,
    onClose,
}: {
    onCreate: (dataUrl: string) => void
    onClose: () => void
}) {
    const [tab, setTab] = useState<SigTab>('draw')
    const [inkColor, setInkColor] = useState('#111111')
    const [typedName, setTypedName] = useState('')
    const [uploadedUrl, setUploadedUrl] = useState<string | null>(null)
    const [hasInk, setHasInk] = useState(false)

    const canvasRef = useRef<HTMLCanvasElement>(null)
    const drawingRef = useRef(false)
    const lastPtRef = useRef<{ x: number; y: number } | null>(null)

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
            }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [onClose])

    const clearCanvas = () => {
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
            onCreate(canvasRef.current.toDataURL('image/png'))
            return
        }
        if (tab === 'type' && typedName.trim()) {
            const c = document.createElement('canvas')
            c.width = 640
            c.height = 180
            const ctx = c.getContext('2d')
            if (!ctx) return
            ctx.fillStyle = inkColor
            ctx.font = 'italic 68px Georgia, "Times New Roman", serif'
            ctx.textAlign = 'center'
            ctx.textBaseline = 'middle'
            ctx.fillText(typedName.trim(), c.width / 2, c.height / 2)
            onCreate(c.toDataURL('image/png'))
            return
        }
        if (tab === 'upload' && uploadedUrl) {
            onCreate(uploadedUrl)
        }
    }

    const canSubmit =
        (tab === 'draw' && hasInk) ||
        (tab === 'type' && typedName.trim().length > 0) ||
        (tab === 'upload' && Boolean(uploadedUrl))

    return createPortal(
        <div
            className="fixed inset-0 z-[12500] bg-black/75 flex items-center justify-center p-4 select-none"
            onClick={e => { if (e.target === e.currentTarget) onClose() }}
        >
            <div className="w-full max-w-md bg-[#121212] rounded-xl shadow-2xl overflow-hidden text-neutral-200">
                <header className="px-4 py-3 bg-[#181818] flex items-center justify-between">
                    <h3 className="text-xs font-medium text-neutral-100">Create signature</h3>
                    <button
                        type="button"
                        onClick={onClose}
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
                                        onClick={() => setTab(t.id)}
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

                    {tab === 'draw' && (
                        <div className="space-y-2">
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
                        </div>
                    )}

                    {tab === 'type' && (
                        <div className="space-y-3">
                            <input
                                type="text"
                                value={typedName}
                                onChange={e => setTypedName(e.target.value)}
                                placeholder="Type your full name…"
                                className="w-full bg-[#1a1a1a] focus:bg-[#222] rounded-md px-3 py-2 text-xs text-white placeholder-neutral-500 focus:outline-none select-text"
                            />
                            <div className="h-28 rounded-lg bg-white flex items-center justify-center px-4 overflow-hidden">
                                <span
                                    style={{ color: inkColor, fontFamily: 'Georgia, "Times New Roman", serif' }}
                                    className="italic text-3xl truncate"
                                >
                                    {typedName.trim() || 'Your Signature'}
                                </span>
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
                        onClick={onClose}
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
