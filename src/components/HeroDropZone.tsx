import { useState, useCallback, useRef } from 'react'
import { motion } from 'framer-motion'
import { Upload, Info, Shield, X } from 'lucide-react'

interface HeroDropZoneProps {
    onFileDrop?: (files: FileList) => void
    compact?: boolean
    scanning?: boolean
}

const SUPPORTED_GROUPS = [
    { label: 'Video', formats: 'MP4, MKV, MOV, AVI, WEBM, GIF' },
    { label: 'Audio', formats: 'MP3, WAV, FLAC, AAC, OGG, M4A' },
    { label: 'Images', formats: 'PNG, JPG, WEBP, AVIF, BMP, TIFF, ICO, SVG' },
    { label: 'Documents', formats: 'PDF, DOCX, DOC, TXT, MD, HTML, ODT, RTF, EPUB' },
    { label: 'Data & Archives', formats: 'JSON, CSV, TSV, YAML, JSONL, ZIP' },
]

export default function HeroDropZone({ onFileDrop, compact = false, scanning = false }: HeroDropZoneProps) {
    const [isDragging, setIsDragging] = useState(false)
    const [showFormats, setShowFormats] = useState(false)
    const inputRef = useRef<HTMLInputElement>(null)
    const pickerOpenRef = useRef(false)

    const handleDragOver = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        setIsDragging(true)
    }, [])

    const handleDragLeave = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        setIsDragging(false)
    }, [])

    const handleDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault()
        setIsDragging(false)
        // Handled by native window listener in App.tsx to avoid duplicate entries in desktop.
        // Keep fallback only for browser-only environments to pass compilation checks.
        if (!('__TAURI_INTERNALS__' in window) && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            onFileDrop?.(e.dataTransfer.files)
        }
    }, [onFileDrop])

    const handleClick = useCallback(async () => {
        if (pickerOpenRef.current) return
        pickerOpenRef.current = true

        try {
            if (window.electron?.invoke) {
                const paths = await window.electron.invoke<string[]>('selectFiles')
                if (Array.isArray(paths) && paths.length > 0) {
                    const selected = paths.map(path => ({
                        name: path.split('/').pop()?.split('\\').pop() || path,
                        path,
                        size: 0,
                    }))
                    void onFileDrop?.(selected as unknown as FileList)
                } else if (!('__TAURI_INTERNALS__' in window)) {
                    inputRef.current?.click()
                }
            } else {
                inputRef.current?.click()
            }
        } catch (error) {
            console.error('Failed to open file picker:', error)
        } finally {
            // Some Linux window managers replay the closing pointer event to the
            // webview. Keep the picker locked briefly so that cannot reopen it.
            window.setTimeout(() => { pickerOpenRef.current = false }, 400)
        }
    }, [onFileDrop])

    if (compact) {
        return (
            <div
                id="tour-dropzone"
                onClick={handleClick}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                className={`dropzone shrink-0 relative rounded-md font-mono overflow-hidden cursor-pointer transition-colors duration-100 ${
                    isDragging
                        ? 'bg-blue-500/10'
                        : 'bg-[#0e0e0e] hover:bg-[#131313]'
                }`}
            >
                <input
                    ref={inputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onClick={event => event.stopPropagation()}
                    onChange={(event) => {
                        if (event.target.files?.length) void onFileDrop?.(event.target.files)
                        event.target.value = ''
                    }}
                />
                <div className="h-11 px-3.5 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                        <div className={`w-7 h-7 rounded flex items-center justify-center shrink-0 transition-none ${
                            isDragging
                                ? 'bg-blue-500/15 text-blue-400'
                                : 'bg-[#181818] text-neutral-400'
                        }`}>
                            <Upload className="w-3.5 h-3.5" />
                        </div>
                        <span className="text-xs font-bold tracking-wider text-neutral-300 shrink-0">Add files</span>
                        <div className="h-3.5 w-px bg-[#222] shrink-0 hidden sm:block" />
                        <span className="text-xs text-neutral-400 truncate hidden sm:inline">
                            {isDragging ? 'Release to add files' : 'Drop more files or click to browse'}
                        </span>
                    </div>


                </div>
            </div>
        )
    }

    return (
        <motion.div
            id="tour-dropzone"
            onClick={handleClick}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={`dropzone relative rounded-xl font-mono overflow-hidden cursor-pointer transition-colors duration-100
        ${isDragging
                    ? 'bg-blue-500/5'
                    : 'bg-[#111]'}`}
        >
            <input
                ref={inputRef}
                type="file"
                multiple
                className="hidden"
                onClick={event => event.stopPropagation()}
                onChange={(event) => {
                    if (event.target.files?.length) void onFileDrop?.(event.target.files)
                    event.target.value = ''
                }}
            />
            {!scanning && <button
                type="button"
                aria-label="Supported file formats"
                title="Supported file formats"
                onClick={(e) => {
                    e.stopPropagation()
                    setShowFormats(true)
                }}
                className="absolute top-3 right-3 z-10 p-1.5 rounded-full text-neutral-500 hover:text-neutral-200 hover:bg-[#1e1e1e] transition-none"
            >
                <Info className="w-4 h-4" />
            </button>}

            <button type="button" className="w-full flex flex-col items-center justify-center py-16 gap-2 font-sans bg-[#111] hover:bg-[#141414]">
                {scanning ? <Shield size={25} strokeWidth={1.5} className="mb-2 text-blue-300"/> : <Upload size={25} strokeWidth={1.5} className="mb-2 text-blue-300"/>}
                <span className="text-base tracking-tight font-medium">{scanning
                    ? isDragging ? 'Release to scan' : 'Drop files to scan or browse'
                    : isDragging ? 'Release to import' : 'Drop files here or browse'}</span>
                <span className="text-xs text-neutral-400">{scanning ? 'Scan locally with ClamAV without previews' : 'Choose a file to see what you can do with it'}</span>
            </button>

            {showFormats && (
                <dialog
                    ref={node => { if (node && !node.open) node.showModal() }}
                    onClose={() => setShowFormats(false)}
                    onClick={(e) => {
                        e.stopPropagation()
                        if (e.target === e.currentTarget) setShowFormats(false)
                    }}
                    aria-label="Supported file formats"
                    className="file-tools custom-scrollbar cursor-default !max-w-[460px] !p-5"
                >
                    <header className="pb-3 border-b border-[#242424]">
                        <h2 className="!text-[14px] !font-medium text-neutral-100">Supported formats</h2>
                        <button
                            type="button"
                            aria-label="Close"
                            onClick={(e) => {
                                e.stopPropagation()
                                setShowFormats(false)
                            }}
                        >
                            <X size={15} />
                        </button>
                    </header>
                    <dl className="divide-y divide-[#1f1f1f] mt-1">
                        {SUPPORTED_GROUPS.map(group => {
                            const items = group.formats.split(', ')
                            return (
                                <div key={group.label} className="py-3">
                                    <dt className="text-[11px] font-medium text-neutral-500 mb-1.5">{group.label}</dt>
                                    <dd className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px] text-neutral-200 leading-relaxed">
                                        {items.map((fmt, idx) => (
                                            <span key={fmt} className="inline-flex items-center gap-2">
                                                <span>{fmt}</span>
                                                {idx < items.length - 1 && (
                                                    <span className="text-neutral-600 select-none" aria-hidden="true">·</span>
                                                )}
                                            </span>
                                        ))}
                                    </dd>
                                </div>
                            )
                        })}
                        <div className="pt-3 pb-1">
                            <dt className="text-[11px] font-medium text-neutral-500 mb-1.5">Any file</dt>
                            <dd className="flex flex-wrap items-center gap-x-2 gap-y-1 font-sans text-[12px] text-neutral-300 leading-relaxed">
                                {['Create ZIP', 'SHA-256 checksum', 'Hex viewer', 'Base64'].map((action, idx, arr) => (
                                    <span key={action} className="inline-flex items-center gap-2">
                                        <span>{action}</span>
                                        {idx < arr.length - 1 && (
                                            <span className="text-neutral-600 select-none" aria-hidden="true">·</span>
                                        )}
                                    </span>
                                ))}
                            </dd>
                        </div>
                    </dl>
                </dialog>
            )}

            {/* Animated Border */}
            {isDragging && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="absolute inset-0 border-2 border-blue-500 rounded pointer-events-none"
                />
            )}
        </motion.div>
    )
}
