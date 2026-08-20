import { useCallback, useRef, useState } from 'react'
import { FileAudio2, FileImage, FileText, FileVideo2, FolderOpen, Plus, UploadCloud } from 'lucide-react'

interface HeroDropZoneProps {
    onFileDrop?: (files: FileList) => void | Promise<void>
    compact?: boolean
}

const formatGroups = [
    { label: 'Video', icon: FileVideo2, color: 'text-violet-300' },
    { label: 'Audio', icon: FileAudio2, color: 'text-cyan-300' },
    { label: 'Images', icon: FileImage, color: 'text-fuchsia-300' },
    { label: 'Docs', icon: FileText, color: 'text-amber-300' },
]

export default function HeroDropZone({ onFileDrop, compact = false }: HeroDropZoneProps) {
    const [isDragging, setIsDragging] = useState(false)
    const inputRef = useRef<HTMLInputElement>(null)
    const dragDepth = useRef(0)

    const handleDragEnter = useCallback((event: React.DragEvent) => {
        event.preventDefault()
        dragDepth.current += 1
        setIsDragging(true)
    }, [])

    const handleDragOver = useCallback((event: React.DragEvent) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
    }, [])

    const handleDragLeave = useCallback((event: React.DragEvent) => {
        event.preventDefault()
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setIsDragging(false)
    }, [])

    const handleDrop = useCallback((event: React.DragEvent) => {
        event.preventDefault()
        dragDepth.current = 0
        setIsDragging(false)
        if (!window.electron && event.dataTransfer.files.length > 0) {
            void onFileDrop?.(event.dataTransfer.files)
        }
    }, [onFileDrop])

    const browseFiles = useCallback(async () => {
        if (window.electron?.invoke) {
            try {
                const paths = await window.electron.invoke<string[]>('selectFiles')
                if (Array.isArray(paths) && paths.length > 0) {
                    const selected = paths.map(path => ({
                        name: path.split('/').pop()?.split('\\').pop() || path,
                        path,
                        size: 0,
                    }))
                    void onFileDrop?.(selected as unknown as FileList)
                    return
                }
                inputRef.current?.click()
                return
            } catch (error) {
                console.error('Failed to open file picker:', error)
            }
        }
        inputRef.current?.click()
    }, [onFileDrop])

    return (
        <section
            id="tour-dropzone"
            onClick={browseFiles}
            onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    void browseFiles()
                }
            }}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            role="button"
            tabIndex={0}
            aria-label="Choose files to convert or drop files here"
            className={`drop-surface group relative shrink-0 cursor-pointer overflow-hidden rounded-2xl border outline-none transition-[height,border-color,background-color,box-shadow] duration-200 ${
                isDragging
                    ? 'border-violet-400/70 bg-violet-500/[0.12] shadow-[0_0_0_4px_rgba(124,92,255,0.1),0_20px_70px_rgba(53,35,112,0.28)]'
                    : 'border-white/[0.09] bg-white/[0.035] hover:border-white/[0.16] hover:bg-white/[0.052]'
            } ${compact ? 'h-[88px]' : 'min-h-[250px] flex-1'}`}
        >
            <input
                ref={inputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(event) => {
                    if (event.target.files?.length) void onFileDrop?.(event.target.files)
                    event.target.value = ''
                }}
            />

            <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_0%,rgba(124,92,255,0.13),transparent_48%)] opacity-70 transition-opacity group-hover:opacity-100" />
            <div className="drop-grid absolute inset-0 opacity-[0.16]" />

            {compact ? (
                <div className="relative flex h-full items-center gap-4 px-5 sm:px-6">
                    <div className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl border transition-colors ${isDragging ? 'border-violet-300/50 bg-violet-400/20' : 'border-white/[0.09] bg-black/20 group-hover:border-violet-400/30'}`}>
                        {isDragging ? <UploadCloud className="h-5 w-5 text-violet-200" /> : <Plus className="h-5 w-5 text-violet-300" />}
                    </div>
                    <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-white/90">{isDragging ? 'Release to add files' : 'Add more files'}</p>
                        <p className="mt-0.5 truncate text-xs text-white/35">Drop anywhere here or open the file picker</p>
                    </div>
                    <div className="hidden items-center gap-1.5 sm:flex">
                        {formatGroups.map(({ label, icon: Icon, color }) => (
                            <span key={label} className="grid h-8 w-8 place-items-center rounded-lg border border-white/[0.07] bg-black/15" title={label}>
                                <Icon className={`h-3.5 w-3.5 ${color} opacity-60`} />
                            </span>
                        ))}
                    </div>
                    <div className="hidden items-center gap-2 rounded-lg border border-white/[0.09] bg-white/[0.045] px-3 py-2 text-xs font-medium text-white/65 transition-colors group-hover:bg-white/[0.075] lg:flex">
                        <FolderOpen className="h-3.5 w-3.5" />
                        Browse
                    </div>
                </div>
            ) : (
                <div className="relative flex h-full min-h-[250px] flex-col items-center justify-center px-8 py-10 text-center">
                    <div className={`mb-5 grid h-16 w-16 place-items-center rounded-2xl border transition-all duration-200 ${isDragging ? 'scale-105 border-violet-300/55 bg-violet-400/20 shadow-[0_0_36px_rgba(124,92,255,0.26)]' : 'border-white/[0.1] bg-black/25 shadow-xl group-hover:-translate-y-0.5 group-hover:border-violet-400/35'}`}>
                        <UploadCloud className={`h-7 w-7 ${isDragging ? 'text-violet-100' : 'text-violet-300'}`} />
                    </div>
                    <h1 className="text-balance text-[clamp(1.35rem,2.8vw,2rem)] font-semibold tracking-[-0.035em] text-white">
                        {isDragging ? 'Drop to start your queue' : 'Bring any file. Shift the format.'}
                    </h1>
                    <p className="mt-2 max-w-lg text-sm leading-6 text-white/40">
                        Drag files here or click to browse. Conversion stays local, fast, and private.
                    </p>

                    <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                        {formatGroups.map(({ label, icon: Icon, color }) => (
                            <span key={label} className="flex items-center gap-1.5 rounded-lg border border-white/[0.075] bg-black/20 px-2.5 py-1.5 text-[11px] text-white/45">
                                <Icon className={`h-3.5 w-3.5 ${color}`} />
                                {label}
                            </span>
                        ))}
                        <span className="rounded-lg border border-white/[0.075] bg-black/20 px-2.5 py-1.5 text-[11px] text-white/35">50+ formats</span>
                    </div>
                </div>
            )}

            {isDragging && <div className="pointer-events-none absolute inset-1 rounded-[13px] border border-dashed border-violet-300/45" />}
        </section>
    )
}
