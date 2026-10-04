import { memo, useEffect, useRef, useState } from 'react'
import { FileVideo, FileImage, FileText, FileAudio, ArrowRight, X, Loader2, Check, AlertTriangle, FolderOpen, FilePenLine, Scan } from 'lucide-react'
import SmartDropdown from './SmartDropdown'
import ImagePreview, { isImage, useImageSource } from './ImagePreview'

interface TaskCardProps {
    id: string; name: string; filePath: string; browserFile?: File
    status: 'ready' | 'converting' | 'done' | 'error'
    progress: number; targetFormat: string; originalSize: number
    convertedSize?: number; outputPath?: string; availableFormats?: string[]
    onRemove: () => void; onFormatChange: (format: string) => void; onEditMetadata: () => void
}
const formatBytes = (bytes: number) => {
    if (!bytes) return '0 B'
    const i = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)))
    return `${Number((bytes / 1024 ** i).toFixed(2))} ${['B', 'KB', 'MB', 'GB', 'TB'][i]}`
}
const getSmartFormats = (name: string) => {
    const ext = name.split('.').pop()?.toLowerCase() || ''
    if (['mp4', 'mkv', 'avi', 'mov', 'webm', 'wmv', 'flv'].includes(ext)) return ['MP4', 'MKV', 'AVI', 'MOV', 'WEBM', 'WMV', 'FLV', 'GIF', 'MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A']
    if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma'].includes(ext)) return ['MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A']
    if (isImage(name)) return ['JPG', 'PNG', 'WEBP', 'GIF', 'BMP', 'TIFF', 'ICO', 'SVG']
    if (ext === 'pdf') return ['DOCX', 'TXT', 'PNG', 'JPG']
    if (['docx', 'doc', 'odt', 'rtf', 'txt', 'md', 'html', 'epub'].includes(ext)) return ['PDF', 'DOCX', 'TXT', 'HTML', 'MD', 'ODT', 'RTF', 'EPUB']
    return ['MP4', 'MP3', 'JPG', 'PNG', 'PDF', 'DOCX']
}

function TaskCard({ name, filePath, browserFile, status, progress, targetFormat, originalSize, convertedSize, outputPath, availableFormats, onRemove, onFormatChange, onEditMetadata }: TaskCardProps) {
    const [previewOpen, setPreviewOpen] = useState(false)
    const [visible, setVisible] = useState(false)
    const [imageFailed, setImageFailed] = useState(false)
    const row = useRef<HTMLElement>(null)
    const image = isImage(name)
    const { url, error } = useImageSource(filePath, browserFile, image && (visible || previewOpen))
    useEffect(() => {
        const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: '100px' })
        if (row.current) observer.observe(row.current)
        return () => observer.disconnect()
    }, [])
    useEffect(() => setImageFailed(false), [url])
    const ext = name.split('.').pop()?.toUpperCase() || 'FILE'
    const Icon = image ? FileImage : /\.(mp4|mkv|avi|mov|webm)$/i.test(name) ? FileVideo : /\.(mp3|wav|flac|aac|ogg|m4a)$/i.test(name) ? FileAudio : FileText
    const formats = availableFormats?.length ? availableFormats : getSmartFormats(name)
    const difference = originalSize > 0 && convertedSize !== undefined ? Math.round((convertedSize - originalSize) / originalSize * 100) : null
    return (
        <article ref={row} className="queue-card" aria-label={name}>
            <div className="queue-card-row">
                <div className="queue-file">
                    {image ? <button className="queue-thumbnail" onClick={() => setPreviewOpen(true)} aria-label={`Preview ${name}`} title="Preview image">
                        {url && !imageFailed ? <img src={url} alt="" decoding="async" onError={() => setImageFailed(true)} /> : <FileImage size={24} />}
                        <span className="thumbnail-preview-hint"><Scan size={15} /></span>
                    </button> : <div className="queue-thumbnail"><Icon size={24} /></div>}
                    <div className="min-w-0">
                        <div className="queue-filename" title={name}>{name}</div>
                        <div className="queue-file-details">
                            <span>{formatBytes(originalSize)}</span>
                            {status === 'done' && convertedSize !== undefined && <><ArrowRight size={12} /><span>{formatBytes(convertedSize)}</span>{difference !== null && <span className="text-neutral-500">({difference > 0 ? '+' : ''}{difference}%)</span>}</>}
                            <span className={`queue-status status-${status}`}>
                                {status === 'done' ? <Check size={12} /> : status === 'error' ? <AlertTriangle size={12} /> : status === 'converting' ? <Loader2 size={12} className="animate-spin" /> : null}
                                {status === 'done' ? 'Complete' : status === 'error' ? 'Failed' : status === 'converting' ? `Converting ${Math.round(progress)}%` : 'Ready'}
                            </span>
                        </div>
                        {image && (error || imageFailed) && <p className="mt-1 text-[11px] text-neutral-500">Preview unavailable · conversion is still available</p>}
                    </div>
                </div>
                <div className="queue-controls">
                    <div className="queue-format"><span className="source-format">{ext}</span><ArrowRight size={14} className="text-neutral-600 shrink-0" /><SmartDropdown value={targetFormat} options={formats} onChange={onFormatChange} label={`Output format for ${name}`} disabled={status === 'converting' || status === 'done'} /></div>
                    <div className="queue-actions">
                        {status === 'done' && outputPath && <button className="queue-folder-button" onClick={() => window.electron?.send('toMain', { type: 'openFile', path: outputPath })} title="Open output folder" aria-label={`Open output folder for ${name}`}><FolderOpen size={18} /><span>Open folder</span></button>}
                        {status === 'ready' && <button className="queue-icon-button" onClick={onEditMetadata} title="Edit metadata" aria-label={`Edit metadata for ${name}`}><FilePenLine size={18} /></button>}
                        <button className="queue-icon-button remove-file" onClick={onRemove} disabled={status === 'converting'} title="Remove file" aria-label={`Remove ${name}`}><X size={18} /></button>
                    </div>
                </div>
            </div>
            {status === 'converting' && <div className="h-0.5 bg-neutral-900 overflow-hidden"><div className="h-full bg-blue-500 origin-left transition-transform duration-100" style={{ transform: `scaleX(${Math.max(0, Math.min(progress, 100)) / 100})` }} /></div>}
            {previewOpen && <ImagePreview name={name} path={filePath} browserFile={browserFile} outputPath={status === 'done' ? outputPath : undefined} onClose={() => setPreviewOpen(false)} />}
        </article>
    )
}

export default memo(TaskCard)
