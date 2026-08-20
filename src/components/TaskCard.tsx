import { memo, useMemo } from 'react'
import { motion } from 'framer-motion'
import {
    AlertCircle,
    ArrowRight,
    Check,
    FileAudio2,
    FileImage,
    FilePenLine,
    FileText,
    FileVideo2,
    FolderOpen,
    LoaderCircle,
    X,
} from 'lucide-react'
import type { Task } from '../store/appStore'
import SmartDropdown from './SmartDropdown'

interface TaskCardProps {
    task: Task
    onRemove: (id: string) => void
    onFormatChange: (id: string, format: string) => void
    onEditMetadata: (id: string) => void
}

const videoFormats = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'wmv', 'flv']
const audioFormats = ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'wma']
const imageFormats = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'ico', 'svg']

function getFilePresentation(name: string) {
    const extension = name.split('.').pop()?.toLowerCase() || ''
    if (videoFormats.includes(extension)) return { icon: FileVideo2, color: 'text-violet-300', surface: 'bg-violet-500/10 border-violet-400/20' }
    if (audioFormats.includes(extension)) return { icon: FileAudio2, color: 'text-cyan-300', surface: 'bg-cyan-500/10 border-cyan-400/20' }
    if (imageFormats.includes(extension)) return { icon: FileImage, color: 'text-fuchsia-300', surface: 'bg-fuchsia-500/10 border-fuchsia-400/20' }
    return { icon: FileText, color: 'text-amber-300', surface: 'bg-amber-500/10 border-amber-400/20' }
}

function formatBytes(bytes: number) {
    if (!bytes) return 'Size pending'
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB']
    const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), sizes.length - 1)
    return `${(bytes / 1024 ** unit).toFixed(unit === 0 ? 0 : 1)} ${sizes[unit]}`
}

function getSmartFormats(filename: string) {
    const extension = filename.split('.').pop()?.toLowerCase() || ''
    if (videoFormats.includes(extension)) return ['MP4', 'MKV', 'AVI', 'MOV', 'WEBM', 'GIF', 'MP3', 'WAV', 'AAC', 'FLAC']
    if (audioFormats.includes(extension)) return ['MP3', 'WAV', 'AAC', 'FLAC', 'OGG', 'M4A']
    if (imageFormats.includes(extension)) return ['JPG', 'PNG', 'WEBP', 'GIF', 'BMP', 'TIFF', 'ICO', 'SVG']
    if (extension === 'pdf') return ['DOCX', 'TXT', 'PNG', 'JPG']
    if (['docx', 'doc', 'odt', 'rtf', 'txt', 'md', 'html', 'epub'].includes(extension)) {
        return ['PDF', 'DOCX', 'TXT', 'HTML', 'MD', 'ODT', 'RTF', 'EPUB']
    }
    return ['MP4', 'MP3', 'JPG', 'PNG', 'PDF', 'DOCX']
}

const statusDetails = {
    ready: { label: 'Ready', classes: 'text-white/35 bg-white/[0.035] border-white/[0.07]', icon: null },
    converting: { label: 'Converting', classes: 'text-violet-200 bg-violet-500/10 border-violet-400/20', icon: LoaderCircle },
    done: { label: 'Complete', classes: 'text-emerald-300 bg-emerald-500/10 border-emerald-400/20', icon: Check },
    error: { label: 'Needs attention', classes: 'text-rose-300 bg-rose-500/10 border-rose-400/20', icon: AlertCircle },
} as const

function TaskCard({ task, onRemove, onFormatChange, onEditMetadata }: TaskCardProps) {
    const { id, file, status, progress, targetFormat, originalSize, convertedSize, outputPath, availableFormats } = task
    const extension = file.name.split('.').pop()?.toUpperCase() || 'FILE'
    const presentation = getFilePresentation(file.name)
    const Icon = presentation.icon
    const statusInfo = statusDetails[status]
    const StatusIcon = statusInfo.icon
    const formats = useMemo(
        () => availableFormats?.length ? availableFormats : getSmartFormats(file.name),
        [availableFormats, file.name],
    )

    const sizeLabel = status === 'done' && convertedSize
        ? `${formatBytes(originalSize)} → ${formatBytes(convertedSize)}`
        : formatBytes(originalSize)

    return (
        <motion.article
            layout="position"
            initial={{ opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.99 }}
            transition={{ duration: 0.14, ease: 'easeOut' }}
            className={`queue-row group relative overflow-hidden rounded-xl border bg-white/[0.026] transition-colors ${
                status === 'converting'
                    ? 'border-violet-400/20 bg-violet-500/[0.045]'
                    : status === 'error'
                        ? 'border-rose-400/20'
                        : 'border-white/[0.065] hover:border-white/[0.11] hover:bg-white/[0.04]'
            }`}
        >
            <div className="flex min-h-[68px] items-center gap-3 px-3 py-2.5 sm:px-4">
                <div className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border ${presentation.surface}`}>
                    <Icon className={`h-[18px] w-[18px] ${presentation.color}`} />
                </div>

                <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                        <p className="truncate text-[13px] font-medium text-white/85" title={file.name}>{file.name}</p>
                        <span className="hidden shrink-0 rounded-md border border-white/[0.06] bg-black/20 px-1.5 py-0.5 font-mono text-[9px] text-white/30 xl:inline">{extension}</span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[10px] text-white/30">
                        <span>{sizeLabel}</span>
                        <span className="h-0.5 w-0.5 rounded-full bg-white/25" />
                        <span className="hidden font-mono lg:inline">{id.slice(0, 8)}</span>
                        {status === 'converting' && <span className="font-medium tabular-nums text-violet-300">{Math.round(progress)}%</span>}
                    </div>
                </div>

                <div className="flex shrink-0 items-center gap-2 sm:gap-3">
                    <div className="hidden items-center gap-2 sm:flex">
                        <span className="font-mono text-[10px] text-white/25">TO</span>
                        <ArrowRight className="h-3 w-3 text-white/20" />
                    </div>
                    <SmartDropdown
                        compact
                        value={targetFormat}
                        options={formats}
                        onChange={format => onFormatChange(id, format)}
                        align="right"
                    />

                    <div className={`hidden items-center gap-1.5 rounded-lg border px-2 py-1.5 text-[10px] font-medium md:flex ${statusInfo.classes}`}>
                        {StatusIcon && <StatusIcon className={`h-3 w-3 ${status === 'converting' ? 'animate-spin' : ''}`} />}
                        <span>{statusInfo.label}</span>
                    </div>

                    <div className="flex items-center gap-0.5 border-l border-white/[0.07] pl-2">
                        {status === 'done' && outputPath && (
                            <button
                                type="button"
                                onClick={() => window.electron?.send?.('toMain', { type: 'openFile', path: outputPath })}
                                className="icon-button hover:text-cyan-300"
                                title="Show converted file"
                                aria-label="Show converted file"
                            >
                                <FolderOpen className="h-3.5 w-3.5" />
                            </button>
                        )}
                        {status === 'ready' && (
                            <button
                                type="button"
                                onClick={() => onEditMetadata(id)}
                                className="icon-button hover:text-violet-300"
                                title="Edit metadata"
                                aria-label={`Edit metadata for ${file.name}`}
                            >
                                <FilePenLine className="h-3.5 w-3.5" />
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => onRemove(id)}
                            className="icon-button hover:bg-rose-500/10 hover:text-rose-300"
                            title="Remove from queue"
                            aria-label={`Remove ${file.name}`}
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            </div>

            {status === 'converting' && (
                <div className="absolute inset-x-0 bottom-0 h-0.5 bg-violet-500/10">
                    <div
                        className="h-full origin-left bg-gradient-to-r from-violet-500 via-fuchsia-400 to-cyan-300 transition-transform duration-100 ease-linear"
                        style={{ transform: `scaleX(${Math.max(0, Math.min(progress, 100)) / 100})` }}
                    />
                </div>
            )}
        </motion.article>
    )
}

export default memo(TaskCard)
