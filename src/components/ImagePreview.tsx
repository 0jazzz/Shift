import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { ImageOff, Loader2, Maximize, X, ZoomIn } from 'lucide-react'

export const isImage = (name: string) => /\.(png|jpe?g|gif|webp|bmp|ico|avif|svg|tiff?|heic|heif)$/i.test(name)
const mimeTypes: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    ico: 'image/x-icon',
    avif: 'image/avif',
    svg: 'image/svg+xml',
}

// Persistent session cache for tiny 72x72 row thumbnails so scrolling never re-reads or re-decodes images
const thumbnailCache = new Map<string, string>()
const thumbnailInflight = new Map<string, Promise<string>>()

async function generateThumbnail(path: string, browserFile?: File): Promise<string> {
    const ext = path.split('.').pop()?.toLowerCase() || ''
    const type = mimeTypes[ext]
    if (!type) throw new Error('Unsupported preview format')

    let blob: Blob
    if (browserFile) {
        if (browserFile.size > 32 * 1024 * 1024) throw new Error('Too large')
        blob = browserFile
    } else {
        const bytes = await invoke<ArrayBuffer | number[]>('read_image_preview', { path })
        blob = new Blob([bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes)], { type })
    }

    // For SVG or ICO, or if createImageBitmap fails, fall back to a small object URL
    if (ext === 'svg' || ext === 'ico' || ext === 'gif') {
        return URL.createObjectURL(blob)
    }

    try {
        const bitmap = await createImageBitmap(blob)
        const size = 72
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d')
        if (!ctx) {
            bitmap.close()
            return URL.createObjectURL(blob)
        }
        // Center-crop square thumbnail
        const scale = Math.max(size / bitmap.width, size / bitmap.height)
        const w = bitmap.width * scale
        const h = bitmap.height * scale
        ctx.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h)
        bitmap.close()
        return canvas.toDataURL('image/webp', 0.82)
    } catch {
        return URL.createObjectURL(blob)
    }
}

export function useImageThumbnail(path: string, browserFile?: File, enabled = true) {
    const [url, setUrl] = useState<string | undefined>(() => thumbnailCache.get(path))

    useEffect(() => {
        if (!enabled) return
        const cached = thumbnailCache.get(path)
        if (cached) {
            setUrl(cached)
            return
        }

        let cancelled = false
        let request = thumbnailInflight.get(path)
        if (!request) {
            request = generateThumbnail(path, browserFile)
                .then(result => {
                    thumbnailCache.set(path, result)
                    return result
                })
                .finally(() => {
                    thumbnailInflight.delete(path)
                })
            thumbnailInflight.set(path, request)
        }

        void request
            .then(result => {
                if (!cancelled) setUrl(result)
            })
            .catch(() => {
                if (!cancelled) setUrl(undefined)
            })

        return () => {
            cancelled = true
        }
    }, [path, browserFile, enabled])

    return url
}

export function useImageSource(path: string, browserFile?: File, enabled = true) {
    const [source, setSource] = useState<{ url?: string; error?: string }>({})
    useEffect(() => {
        if (!enabled) { setSource({}); return }
        let cancelled = false
        let objectUrl: string | undefined
        setSource({})
        const load = async () => {
            const type = mimeTypes[path.split('.').pop()?.toLowerCase() || '']
            if (!type) throw new Error('This format cannot be previewed here. You can still convert it.')
            let blob: Blob
            if (browserFile) {
                if (browserFile.size > 32 * 1024 * 1024) throw new Error('Preview is available for images up to 32 MB.')
                blob = browserFile
            } else {
                const bytes = await invoke<ArrayBuffer | number[]>('read_image_preview', { path })
                blob = new Blob([bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes)], { type })
            }
            if (cancelled) return
            objectUrl = URL.createObjectURL(blob)
            setSource({ url: objectUrl })
        }
        void load().catch(error => { if (!cancelled) setSource({ error: error instanceof Error ? error.message : String(error) }) })
        return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl) }
    }, [path, browserFile, enabled])
    return source
}

export default function ImagePreview({ name, path, browserFile, outputPath, onClose }: {
    name: string; path: string; browserFile?: File; outputPath?: string; onClose: () => void
}) {
    const [output, setOutput] = useState(false)
    const [actualSize, setActualSize] = useState(false)
    const [dimensions, setDimensions] = useState('')
    const [decodeError, setDecodeError] = useState(false)
    const selectedPath = output && outputPath ? outputPath : path
    const { url, error } = useImageSource(selectedPath, output ? undefined : browserFile)
    const dialog = useRef<HTMLDivElement>(null)
    const close = useRef<HTMLButtonElement>(null)
    const onCloseRef = useRef(onClose)
    onCloseRef.current = onClose

    useEffect(() => { setDimensions(''); setDecodeError(false); setActualSize(false) }, [selectedPath])
    useEffect(() => {
        const previous = document.activeElement as HTMLElement | null
        close.current?.focus()
        const keydown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { event.preventDefault(); onCloseRef.current() }
            if (event.key === 'Tab') {
                const buttons = [...(dialog.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])]
                const first = buttons[0], last = buttons[buttons.length - 1]
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
            }
        }
        window.addEventListener('keydown', keydown)
        return () => { window.removeEventListener('keydown', keydown); previous?.focus({ preventScroll: true }) }
    }, [])

    return createPortal(
        <div className="image-preview-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
            <div ref={dialog} className="image-preview-dialog" role="dialog" aria-modal="true" aria-label={`Preview ${name}`}>
                <header className="image-preview-header">
                    <div className="min-w-0"><h2 className="truncate text-sm font-medium text-neutral-200" title={name}>{name}</h2><p className="mt-1 text-xs text-neutral-500">{output ? 'Converted image' : 'Original image'}{dimensions && ` · ${dimensions}`}</p></div>
                    <button ref={close} onClick={onClose} className="queue-icon-button" aria-label="Close preview"><X size={19} /></button>
                </header>
                <div className="image-preview-toolbar">
                    <div className="flex gap-1"><button className="preview-tab" aria-pressed={!output} onClick={() => setOutput(false)}>Original</button>{outputPath && isImage(outputPath) && <button className="preview-tab" aria-pressed={output} onClick={() => setOutput(true)}>Converted</button>}</div>
                    <button className="preview-tab flex items-center gap-2" onClick={() => setActualSize(value => !value)} disabled={!url || decodeError} aria-label={actualSize ? 'Fit image to window' : 'View image at actual size'}>{actualSize ? <Maximize size={14} /> : <ZoomIn size={14} />}{actualSize ? 'Fit to window' : 'Actual size'}</button>
                </div>
                <div className={`image-preview-canvas ${actualSize ? 'actual-size' : ''}`}>
                    {error || decodeError ? <div className="preview-message"><ImageOff size={28} /><p>{error || 'This image could not be displayed. You can still convert the file.'}</p></div> : url ? <img key={selectedPath} src={url} alt={name} decoding="async" onError={() => setDecodeError(true)} onLoad={event => setDimensions(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)} /> : <div className="preview-message"><Loader2 className="animate-spin" /><p>Loading preview…</p></div>}
                </div>
                <footer className="px-5 py-3 border-t border-neutral-800 text-[11px] text-neutral-500">{actualSize ? 'Scroll to explore the image' : 'Image fitted to the window'}<span className="float-right">Esc to close</span></footer>
            </div>
        </div>, document.body,
    )
}
