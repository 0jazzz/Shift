import { FileActions } from './FileTools'
import { memo, useCallback, useState } from 'react'
import {
    FileVideo,
    FileImage,
    FileText,
    FileAudio,
    ArrowRight,
    X,
    Loader2,
    Check,
    AlertTriangle,
    FolderOpen,
    FilePenLine,
    Eye,
} from 'lucide-react'
import SmartDropdown from './SmartDropdown'
import ImagePreview, { isImage, useImageThumbnail } from './ImagePreview'

export interface TaskCardProps {
    id: string
    name: string
    filePath: string
    browserFile?: File
    status: 'ready' | 'converting' | 'done' | 'error'
    progress: number
    targetFormat: string
    originalSize: number
    convertedSize?: number
    outputPath?: string
    availableFormats?: string[]
    conversionError?: string
    onRemove: (id: string) => void
    onFormatChange: (id: string, format: string) => void
    onEditMetadata: (id: string) => void
}

const formatBytes = (bytes: number) => {
    if (!bytes) return '0 B'
    const i = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)))
    return `${Number((bytes / 1024 ** i).toFixed(2))} ${['B', 'KB', 'MB', 'GB', 'TB'][i]}`
}

function getFileVisuals(name: string, image: boolean) {
    if (image) {
        return {
            Icon: FileImage,
            boxClass: 'border-[#282828] bg-[#141414] text-neutral-300 hover:border-[#404040] hover:bg-[#1a1a1a]',
        }
    }
    if (/\.(mp4|mkv|avi|mov|webm|wmv|flv|m4v)$/i.test(name)) {
        return {
            Icon: FileVideo,
            boxClass: 'border-[#282828] bg-[#141414] text-neutral-300',
        }
    }
    if (/\.(mp3|wav|flac|aac|ogg|m4a|opus|wma)$/i.test(name)) {
        return {
            Icon: FileAudio,
            boxClass: 'border-[#282828] bg-[#141414] text-neutral-300',
        }
    }
    return {
        Icon: FileText,
        boxClass: 'border-[#282828] bg-[#141414] text-neutral-300',
    }
}

function TaskCard({
    id,
    name,
    filePath,
    browserFile,
    status,
    progress,
    targetFormat,
    originalSize,
    convertedSize,
    outputPath,
    availableFormats,
    conversionError,
    onRemove,
    onFormatChange,
    onEditMetadata,
}: TaskCardProps) {
    const [previewOpen, setPreviewOpen] = useState(false)
    const image = isImage(name)
    const thumbUrl = useImageThumbnail(filePath, browserFile, image)
    const ext = name.split('.').pop()?.toUpperCase() || 'FILE'
    const { Icon, boxClass } = getFileVisuals(name, image)
    const formats = availableFormats ?? []
    const isConfigured = targetFormat && targetFormat !== 'Select' && formats.includes(targetFormat)
    const difference =
        originalSize > 0 && convertedSize !== undefined
            ? Math.round(((convertedSize - originalSize) / originalSize) * 100)
            : null

    const handleSelectFormat = useCallback(
        (format: string) => onFormatChange(id, format),
        [id, onFormatChange],
    )

    const statusBadgeClass =
        status === 'done'
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
            : status === 'error'
                ? 'border-red-500/40 bg-red-500/10 text-red-400'
                : status === 'converting'
                    ? 'border-blue-500/40 bg-blue-500/10 text-blue-400'
                    : boxClass

    return (
        <article
            aria-label={name}
            className={`group relative rounded-md border font-mono text-xs overflow-hidden transition-none ${
                status === 'converting'
                    ? 'bg-[#0e131f] border-blue-500/30'
                    : status === 'done'
                        ? 'bg-[#0c120e] border-emerald-500/25'
                        : status === 'error'
                            ? 'bg-[#140c0c] border-red-500/30'
                            : 'bg-[#0d0d0d] hover:bg-[#111111] border-[#1c1c1c] hover:border-[#2a2a2a]'
            }`}
        >
            <div className="flex items-center justify-between gap-3 px-3 py-2 h-[54px]">
                {/* Left: Thumbnail / Icon + Filename & Status */}
                <div className="flex items-center gap-3 min-w-0 flex-1">
                    {image ? (
                        <button
                            type="button"
                            onClick={() => setPreviewOpen(true)}
                            aria-label={`Preview ${name}`}
                            title="Click to preview image"
                            className={`relative w-9 h-9 rounded border flex items-center justify-center shrink-0 overflow-hidden transition-colors ${
                                thumbUrl
                                    ? 'border-[#2c2c2c] hover:border-neutral-400 bg-[#141414]'
                                    : statusBadgeClass
                            }`}
                        >
                            {thumbUrl ? (
                                <>
                                    <img
                                        src={thumbUrl}
                                        alt=""
                                        decoding="async"
                                        className="w-full h-full object-cover"
                                    />
                                    {status !== 'ready' && (
                                        <span className="absolute inset-0 bg-black/60 flex items-center justify-center">
                                            {status === 'converting' ? (
                                                <Loader2 className="w-4 h-4 text-blue-400 animate-spin" />
                                            ) : status === 'done' ? (
                                                <Check className="w-4 h-4 text-emerald-400" />
                                            ) : (
                                                <AlertTriangle className="w-4 h-4 text-red-400" />
                                            )}
                                        </span>
                                    )}
                                </>
                            ) : status === 'converting' ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                            ) : status === 'done' ? (
                                <Check className="w-4 h-4" />
                            ) : status === 'error' ? (
                                <AlertTriangle className="w-4 h-4" />
                            ) : (
                                <Icon className="w-4 h-4" />
                            )}
                        </button>
                    ) : (
                        <div className={`w-9 h-9 rounded border flex items-center justify-center shrink-0 ${statusBadgeClass}`}>
                            {status === 'converting' ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                            ) : status === 'done' ? (
                                <Check className="w-4 h-4" />
                            ) : status === 'error' ? (
                                <AlertTriangle className="w-4 h-4" />
                            ) : (
                                <Icon className="w-4 h-4" />
                            )}
                        </div>
                    )}

                    <div className="min-w-0 flex-1">
                        <div className="text-neutral-200 font-medium truncate text-xs leading-tight" title={name}>
                            {name}
                        </div>

                        <div className="flex items-center gap-2 text-[10px] text-neutral-500 mt-1 truncate">
                            <span className="tabular-nums text-neutral-400">{formatBytes(originalSize)}</span>

                            {status === 'done' && convertedSize !== undefined && (
                                <>
                                    <ArrowRight className="w-2.5 h-2.5 text-neutral-600 shrink-0" />
                                    <span className="tabular-nums text-emerald-400 font-medium">
                                        {formatBytes(convertedSize)}
                                    </span>
                                    {difference !== null && (
                                        <span className="text-neutral-500 tabular-nums">
                                            ({difference > 0 ? '+' : ''}{difference}%)
                                        </span>
                                    )}
                                </>
                            )}

                            <span className="text-neutral-700">•</span>

                            {status === 'done' ? (
                                <span className="text-emerald-400 font-medium">COMPLETE</span>
                            ) : status === 'error' ? (
                                <span className="text-red-400 font-medium truncate" title={conversionError}>
                                    {conversionError || 'FAILED'}
                                </span>
                            ) : status === 'converting' ? (
                                <span className="text-blue-400 font-medium tabular-nums">
                                    CONVERTING {Math.round(progress)}%
                                </span>
                            ) : availableFormats?.length === 0 ? (
                                <span className="text-neutral-400">{ext}</span>
                            ) : isConfigured ? (
                                <span className="text-blue-400/90">READY</span>
                            ) : (
                                <span className="text-neutral-500">Choose a format or action</span>
                            )}
                        </div>
                    </div>
                </div>

                {/* Right: Conversion Format Pipeline & Actions */}
                <div className="flex items-center gap-2 shrink-0">
                    {availableFormats?.length !== 0 && (
                    <div className="flex items-center gap-1.5 bg-[#080808] border border-[#1a1a1a] rounded-md p-1">
                        <span className="h-7 min-w-[44px] px-2 rounded bg-[#131313] border border-[#222] text-[10px] font-semibold text-neutral-400 flex items-center justify-center tracking-wider">
                            {ext}
                        </span>
                        <ArrowRight className="w-3 h-3 text-neutral-600 shrink-0" />
                        <SmartDropdown
                            value={availableFormats === undefined ? 'Loading…' : targetFormat}
                            options={formats}
                            onChange={handleSelectFormat}
                            placeholderText="Convert to"
                            label={`Output format for ${name}`}
                            disabled={!formats.length || status === 'converting' || status === 'done'}
                        />
                    </div>

                    )}
                    {/* Row Actions */}
                    <div className="flex items-center gap-1 pl-1">
                        {image && (
                            <button
                                type="button"
                                onClick={() => setPreviewOpen(true)}
                                title="Preview image"
                                aria-label={`Inspect ${name}`}
                                className="w-7 h-7 rounded bg-[#141414] hover:bg-[#1f1f1f] border border-[#222] hover:border-purple-500/40 text-neutral-400 hover:text-purple-300 flex items-center justify-center transition-colors"
                            >
                                <Eye className="w-3.5 h-3.5" />
                            </button>
                        )}

                        {status === 'done' && outputPath && (
                            <button
                                type="button"
                                onClick={() => window.electron?.send('toMain', { type: 'openFile', path: outputPath })}
                                title="Open output folder"
                                aria-label={`Open output folder for ${name}`}
                                className="h-7 px-2 rounded bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-[10px] font-medium flex items-center gap-1.5 transition-colors"
                            >
                                <FolderOpen className="w-3.5 h-3.5" />
                                <span className="hidden sm:inline">FOLDER</span>
                            </button>
                        )}

                        {status === 'ready' && (
                            <button
                                type="button"
                                onClick={() => onEditMetadata(id)}
                                title="Edit metadata"
                                aria-label={`Edit metadata for ${name}`}
                                className="w-7 h-7 rounded bg-[#141414] hover:bg-[#1f1f1f] border border-[#222] hover:border-blue-500/40 text-neutral-400 hover:text-blue-300 flex items-center justify-center transition-colors"
                            >
                                <FilePenLine className="w-3.5 h-3.5" />
                            </button>
                        )}

                        <button
                            type="button"
                            onClick={() => onRemove(id)}
                            disabled={status === 'converting'}
                            title="Remove file"
                            aria-label={`Remove ${name}`}
                            className="w-7 h-7 rounded bg-[#141414] hover:bg-red-500/15 border border-[#222] hover:border-red-500/40 text-neutral-400 hover:text-red-400 disabled:opacity-35 disabled:pointer-events-none flex items-center justify-center transition-colors"
                        >
                            <X className="w-3.5 h-3.5" />
                        </button>
                    </div>
                </div>
            </div>

            <FileActions path={filePath} />
            {status === 'converting' && (
                <div className="absolute bottom-0 inset-x-0 h-0.5 bg-neutral-900 overflow-hidden">
                    <div
                        className="h-full bg-blue-500 origin-left transition-transform duration-100"
                        style={{ transform: `scaleX(${Math.max(0, Math.min(progress, 100)) / 100})` }}
                    />
                </div>
            )}

            {previewOpen && (
                <ImagePreview
                    name={name}
                    path={filePath}
                    browserFile={browserFile}
                    outputPath={status === 'done' ? outputPath : undefined}
                    onClose={() => setPreviewOpen(false)}
                />
            )}
        </article>
    )
}

export default memo(TaskCard)
